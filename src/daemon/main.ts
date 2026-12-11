import * as path from 'path';
import { createAdapters } from '../adapters';
import { recoverCursorMcp } from '../adapters/cursorMcp';
import type { ScopedBridge } from '../adapters/types';
import { BridgeScope, issueGrant, scopeText } from '../core/bridgeGrant';
import { ensureDir, watchFile } from '../core/fsutil';
import { SupervisorLock } from '../core/lock';
import { HarnessPaths } from '../core/paths';
import { ProjectRegistry } from '../core/registry';
import { AuditLog, StateStore } from '../core/state';
import { Supervisor } from '../core/supervisor';
import { ChiefOfStaff } from '../core/cos';
import { CosRelay } from '../core/cosRelay';
import { ScheduleStore } from '../core/schedules';
import { IssuePoller, apiFetcher, ghFetcher } from '../core/issues';
import { Summarizer, askToolless } from '../core/summarizer';
import { DailySummaries } from '../core/daily';
import { TodoStore } from '../core/todos';
import { AgentKind, HarnessEvent } from '../core/types';
import { DaemonSettings, daemonSocketPath, fileHash } from './protocol';
import { McpServer } from './mcp';
import { DaemonServer } from './server';

/**
 * The Meta-Harness background process (D25). Started by the first VS Code window that needs it
 * (`<VS Code's own runtime> dist/daemon.js --home <dir>` with ELECTRON_RUN_AS_NODE=1); owns the
 * agents, so they keep working across window reloads; exits when idle with no windows.
 */
async function main(): Promise<void> {
  const home = argValue('--home') ?? path.join(process.env.HOME ?? process.env.USERPROFILE ?? '.', 'MetaHarness');
  const paths = new HarnessPaths(home);
  ensureDir(paths.home);
  ensureDir(paths.cosDir);
  const log = (m: string) => process.stdout.write(`${new Date().toISOString()} ${m}\n`);

  // One daemon per home. A window still on an older Meta-Harness may hold the lock: wait for it.
  const lock = new SupervisorLock(paths.lockFile, `daemon:${process.pid}`);
  for (let i = 0; !lock.tryAcquire(); i++) {
    if (i >= 30) {
      log('another process owns the supervisor lock; giving up');
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  let settings: DaemonSettings = { maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3, prPollMinutes: 10, agents: {} };
  const registry = new ProjectRegistry(paths);
  const state = new StateStore(paths);
  const todos = new TodoStore(paths);
  const schedules = new ScheduleStore(paths);
  const adapters = createAdapters((kind) => settings.agents[kind] ?? {});
  // Set once the MCP server is up; "ask" projects route permission prompts through it (§4.6).
  let mcpForApprovals: McpServer | undefined;
  const bridgeFor = (configFile: string) => ({ command: process.execPath, args: [path.join(__dirname, 'mcp-bridge.js'), '--config', configFile], env: { ELECTRON_RUN_AS_NODE: '1' } });
  // Cursor (D36): the launch line goes in the run's own .cursor/mcp.json, so it names only a scope;
  // the bridge checks the scope against the grant this launch was given.
  const cursorStateDir = path.join(paths.tmpDir, 'cursor-mcp');
  recoverCursorMcp(cursorStateDir); // put back any .cursor files a crashed daemon left
  const scopedBridgeFor = (scope: BridgeScope): ScopedBridge => ({
    command: process.execPath,
    args: [path.join(__dirname, 'mcp-bridge.js'), '--home', paths.home, '--scope', scopeText(scope)],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    grant: () => issueGrant(paths, scope),
    stateDir: cursorStateDir,
  });
  const sup = new Supervisor({
    paths,
    registry,
    state,
    audit: new AuditLog(paths),
    adapters,
    settings: () => settings,
    log,
    runTools: (runId) => {
      const c = mcpForApprovals?.writeRunConfig(runId);
      return c && { ...c, bridge: bridgeFor(c.configFile), scopedBridge: scopedBridgeFor({ kind: 'run', runId }) };
    },
  });

  // Session summaries (spec §4.11): one at a time, outside the agent cap.
  const SMALL_MODEL: Partial<Record<AgentKind, string>> = { claude: 'haiku' };
  const summarizer = new Summarizer({
    adapters,
    project: (run) => registry.get(run.projectId),
    choose: (run) => {
      const agent = settings.summarizer?.agent || run.agent;
      return { agent, model: settings.summarizer?.model || SMALL_MODEL[agent] };
    },
    log,
  });
  sup.on('ended', (run) => {
    if (settings.summarizer?.enabled !== false) summarizer.enqueue(run);
  });

  // The Chief of Staff (spec §4.7): its own CLI session with the CLI's full tool set (D28), plus the MCP server below.
  let mcpConfig: string | undefined;
  const cos = new ChiefOfStaff({
    paths,
    adapters,
    settings: () => ({ agent: settings.cos?.agent ?? 'claude', model: settings.cos?.model || undefined, name: settings.cos?.name, actOnUpdates: settings.cos?.actOnUpdates }),
    mcpConfigFile: () => mcpConfig,
    mcpBridge: () => (mcpConfig ? bridgeFor(mcpConfig) : undefined),
    scopedBridge: () => (mcpConfig ? scopedBridgeFor({ kind: 'cos' }) : undefined),
    projectDirs: () => registry.list().map((p) => p.repoPath),
    log,
  });

  // Its line to its tasks (D34): updates into its thread, compact notes for its next turn, ask_task.
  const relay = new CosRelay({
    runs: () => sup.runs(),
    projectName: (id) => registry.get(id)?.name ?? id,
    note: (u, forCos) => cos.note(u, forCos),
  });
  sup.on('event', (runId: string, ev: HarnessEvent) => relay.onEvent(runId, ev));
  sup.on('change', () => relay.onChange());

  const build = fileHash(__filename);
  let pollMinutes = 0;
  const server = new DaemonServer({
    cos,
    sup,
    registry,
    todos,
    schedules,
    build,
    diskBuild: () => fileHash(__filename),
    log,
    onSettings: (s) => {
      settings = s;
      if (s.prPollMinutes !== pollMinutes) {
        pollMinutes = s.prPollMinutes;
        sup.startPrPolling(Math.max(1, pollMinutes) * 60_000);
      }
    },
    onExit: () => {
      cos.shutdown();
      sup.shutdown();
      lock.release();
      setTimeout(() => process.exit(0), 100);
    },
  });

  try {
    await server.listen(daemonSocketPath(home));
  } catch (err) {
    log(`can't listen: ${(err as Error).message}`);
    lock.release();
    process.exit((err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 0 : 1);
  }
  log(`Meta-Harness daemon ${process.pid} for ${paths.home} (build ${build?.slice(0, 8)})`);

  await server.ready;
  sup.recoverOnActivation();

  // The Chief of Staff's tools (spec §4.7): local only, new token every start.
  const mcp = new McpServer({ sup, registry, paths, todos, relay, changed: (what) => (server.notifyChanged(what), what === 'todos' && server.onTick()), log });
  try {
    await mcp.listen();
    mcpConfig = mcp.writeConfig();
    mcpForApprovals = mcp;
    log(`MCP server for the Chief of Staff on ${mcp.url}`);
  } catch (err) {
    log(`MCP server didn't start: ${(err as Error).message}`);
  }

  // Retry summaries that fell back to metadata last time (needs_summary in the result packet).
  if (settings.summarizer?.enabled !== false) {
    for (const project of registry.list()) {
      const ended = sup.runs(project.id).filter((r) => r.status === 'done' || r.status === 'cancelled' || r.status === 'failed');
      for (const id of Summarizer.needsSummary(project.repoPath, ended.map((r) => r.runId))) summarizer.enqueue(sup.get(id)!);
    }
  }

  // projects.json and todos.json can change behind everyone's back (edited by hand, synced, a
  // window that lost its connection): reload and tell every window. Our own and the windows'
  // announced writes leave the stamp unchanged, so they don't echo.
  const unwatch = [
    watchFile(registry.file, () => {
      if (registry.reloadIfChanged()) (log('projects.json changed on disk'), server.notifyChanged('projects'));
    }),
    watchFile(todos.file, () => {
      if (todos.reloadIfChanged()) (log('todos.json changed on disk'), server.notifyChanged('todos'), server.onTick());
    }),
    watchFile(schedules.file, () => {
      if (schedules.reloadIfChanged()) (log('schedules.json changed on disk'), server.notifyChanged('schedules'), fireSchedules());
    }),
  ];

  // Schedules (spec §4.12): start each due schedule's run, once, then record it. The run starts
  // directly (not through the Chief of Staff, WP-08), through the same caps and queue as any run.
  function fireSchedules(): void {
    const due = schedules.due();
    for (const s of due) {
      const project = registry.get(s.projectId);
      if (!project) {
        schedules.markRun(s.id);
        log(`schedule ${s.id}: project ${s.projectId} is gone; skipped`);
        continue;
      }
      schedules.markRun(s.id); // first, so a failing start can't fire again every tick
      sup
        .createRun({ projectId: s.projectId, title: s.title, prompt: s.intent, agent: s.agent, model: s.model, source: 'schedule', sourceRef: s.id })
        .then((run) => {
          schedules.markRun(s.id, run.runId, schedules.get(s.id)?.lastRun);
          log(`schedule "${s.title}" started ${run.runId}`);
          server.notifyChanged('schedules');
        })
        .catch((err) => log(`schedule "${s.title}" couldn't start: ${(err as Error).message}`));
    }
    if (due.length) server.notifyChanged('schedules');
  }
  fireSchedules();
  const scheduleTimer = setInterval(fireSchedules, 30_000);

  // Daily summaries (spec §4.11, D15): at the configured time, on Close Day, and catching up to 7 missed days.
  const daily = new DailySummaries({
    paths,
    projects: () => registry.list(),
    runs: () => sup.runs(),
    time: () => settings.daily?.time || '18:00',
    ask: async (prompt) => {
      if (settings.summarizer?.enabled === false) throw new Error('summaries are turned off (metaharness.summarizer.enabled)');
      const agent = settings.summarizer?.agent || settings.cos?.agent || 'claude';
      return askToolless(adapters[agent], agent, settings.summarizer?.model || SMALL_MODEL[agent], prompt);
    },
    log,
  });
  server.setDaily(daily);
  let dailyBusy = false;
  const dailyTick = () => {
    if (dailyBusy) return;
    dailyBusy = true;
    void daily
      .catchUp()
      .catch((err) => log(`daily summaries: ${(err as Error).message}`))
      .finally(() => (dailyBusy = false));
  };
  const dailyFirst = setTimeout(dailyTick, 90_000);
  const dailyTimer = setInterval(dailyTick, 5 * 60_000);

  // GitHub issues as intake (spec §4.12): labelled issues go to the Chief of Staff, once each.
  const issues = new IssuePoller({
    projects: () => registry.list(),
    seen: (id) => state.issuesSeen(id),
    markSeen: (id, refs) => state.markIssuesSeen(id, refs),
    fetcher: () => (settings.issues?.githubToken ? apiFetcher(settings.issues.githubToken) : ghFetcher),
    intake: (text) => cos.intake(text),
    log,
  });
  let lastIssuePoll = Date.now() - 14 * 60_000; // first pass about a minute after start
  const issueTimer = setInterval(() => {
    const every = settings.issues?.pollMinutes ?? 15;
    if (every <= 0 || Date.now() - lastIssuePoll < every * 60_000) return;
    lastIssuePoll = Date.now();
    void issues.poll().then((n) => n && log(`${n} GitHub issue(s) sent to the Chief of Staff`));
  }, 60_000);

  const stop = (sig: string) => () => {
    log(`${sig}: stopping agents (they resume when the daemon next starts)`);
    sup.shutdown();
    unwatch.forEach((u) => u());
    mcp.close();
    cos.shutdown();
    clearInterval(scheduleTimer);
    clearInterval(issueTimer);
    clearInterval(dailyTimer);
    clearTimeout(dailyFirst);
    server.close();
    lock.release();
    process.exit(0);
  };
  process.on('SIGTERM', stop('SIGTERM'));
  process.on('SIGINT', stop('SIGINT'));
  process.on('uncaughtException', (e) => log(`uncaught: ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => log(`unhandled: ${(e as Error)?.stack ?? String(e)}`));
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}


if (require.main === module) void main();
