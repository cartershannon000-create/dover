import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdapterRegistry } from '../src/adapters';
import type { AgentAdapter, AgentRun, StartOpts } from '../src/adapters/types';
import { McpServer } from '../src/daemon/mcp';
import { HarnessPaths } from '../src/core/paths';
import { ProjectRegistry } from '../src/core/registry';
import { AuditLog, StateStore } from '../src/core/state';
import { Supervisor } from '../src/core/supervisor';
import { readTranscript } from '../src/core/transcript';
import type { HarnessEventBody } from '../src/core/types';
import { makeRepo, tmpDir, waitFor } from './helpers';

/** A turn that stays open until the test ends it. */
class OpenRun implements AgentRun {
  pid = 1;
  private items: HarnessEventBody[] = [];
  private waiter?: () => void;
  private ended = false;
  constructor(readonly opts: StartOpts) {}
  emit(...evs: HarnessEventBody[]) {
    this.items.push(...evs);
    this.waiter?.();
  }
  end(reason: 'done' | 'error' | 'interrupted' = 'done') {
    this.emit({ t: 'turn_end', reason });
    this.ended = true;
    this.waiter?.();
  }
  kill() {
    if (!this.ended) this.end('interrupted');
  }
  events: AsyncIterable<HarnessEventBody> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<HarnessEventBody>> => {
        while (!this.items.length) {
          if (this.ended) return { value: undefined, done: true };
          await new Promise<void>((r) => (this.waiter = r));
        }
        return { value: this.items.shift()!, done: false };
      },
    }),
  };
}

class OpenAdapter implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Open';
  readonly capabilities = { mcp: true, permissionRouting: true, multiTurnStdin: false, resume: true, verified: true };
  runs: OpenRun[] = [];
  async detect() {
    return { installed: true };
  }
  start(opts: StartOpts) {
    const r = new OpenRun(opts);
    this.runs.push(r);
    return r;
  }
  resume(_s: string, opts: StartOpts) {
    return this.start(opts);
  }
  async terminalCommand() {
    return { cmd: 'x', args: [] };
  }
  nativeSessionPath() {
    return undefined;
  }
}

let paths: HarnessPaths;
let registry: ProjectRegistry;
let sup: Supervisor;
let mcp: McpServer;
let adapter: OpenAdapter;

beforeEach(async () => {
  paths = new HarnessPaths(tmpDir('mh-approve-'));
  registry = new ProjectRegistry(paths);
  adapter = new OpenAdapter();
  const adapters = { claude: adapter, codex: adapter, cursor: adapter, copilot: adapter } as unknown as AdapterRegistry;
  let server: McpServer | undefined;
  sup = new Supervisor({
    paths,
    registry,
    state: new StateStore(paths),
    audit: new AuditLog(paths),
    adapters,
    settings: () => ({ maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3 }),
    runTools: (runId) => server?.writeRunConfig(runId),
  });
  mcp = server = new McpServer({ sup, registry, paths });
  await mcp.listen();
});

afterEach(() => {
  sup.shutdown();
  mcp.close();
});

async function startAsk(profile: 'ask' | 'auto' = 'ask') {
  const p = await registry.add({ folder: makeRepo('web'), defaultAgent: 'claude', finishMode: 'local', permissionProfile: profile });
  const run = await sup.createRun({ projectId: p.id, title: 'Tidy the readme', prompt: 'go' });
  await waitFor(() => adapter.runs.length === 1);
  return { p, run, turn: adapter.runs[0] };
}

async function rpc(url: string, method: string, params: unknown = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcp.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return (await res.json()) as { result?: any; error?: any };
}

describe('Approval Drawer (WP-12)', () => {
  it('routes permission prompts only for "ask" projects, through a run-only MCP config', async () => {
    const { run, turn } = await startAsk('ask');
    expect(turn.opts.approvals?.tool).toBe('mcp__metaharness__approve');
    const config = JSON.parse(fs.readFileSync(turn.opts.approvals!.configFile, 'utf8'));
    expect(config.mcpServers.metaharness.url).toBe(`${mcp.url}/run/${run.runId}`);
    if (process.platform !== 'win32') expect(fs.statSync(turn.opts.approvals!.configFile).mode & 0o777).toBe(0o600);

    // The run endpoint offers approve and the Reminders tools: no CoS tools leak to a project agent.
    const tools = (await rpc(config.mcpServers.metaharness.url, 'tools/list')).result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(['approve', 'list_reminders', 'add_reminder', 'add_focus_block', 'update_reminder', 'complete_reminder', 'remove_reminder']);
    // Its own Reminders tools need no OK.
    const ok = await rpc(config.mcpServers.metaharness.url, 'tools/call', { name: 'approve', arguments: { tool_name: 'mcp__metaharness__add_reminder', input: { text: 'x' } } });
    expect(JSON.parse(ok.result.content[0].text)).toMatchObject({ behavior: 'allow' });
  });

  it('leaves "auto" projects without the prompt tool, but with Reminders', async () => {
    const { run, turn } = await startAsk('auto');
    expect(turn.opts.approvals).toBeUndefined();
    const config = JSON.parse(fs.readFileSync(turn.opts.mcpConfigFile!, 'utf8'));
    const tools = (await rpc(config.mcpServers.metaharness.url, 'tools/list')).result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(['list_reminders', 'add_reminder', 'add_focus_block', 'update_reminder', 'complete_reminder', 'remove_reminder']);
    expect(turn.opts.systemAppend).toContain('add_reminder');
    void run;
  });

  it('waits for the answer: allow once, then deny with a message', async () => {
    const { run, turn } = await startAsk();
    turn.emit({ t: 'session', sessionId: 'S1' }, { t: 'text', role: 'assistant', text: 'on it' });
    await waitFor(() => sup.get(run.runId)?.status === 'running');

    const url = `${mcp.url}/run/${run.runId}`;
    const call = rpc(url, 'tools/call', { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'npm test' } } });
    await waitFor(() => !!sup.get(run.runId)?.pendingApproval);
    const pending = sup.get(run.runId)!.pendingApproval!;
    expect(sup.get(run.runId)!.status).toBe('awaiting_approval');
    expect(pending).toMatchObject({ tool: 'Bash', input: { command: 'npm test' } });

    sup.answerApproval(run.runId, pending.id, 'once');
    const allowed = JSON.parse((await call).result.content[0].text);
    expect(allowed).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' } });
    expect(sup.get(run.runId)!.status).toBe('running');
    expect(sup.get(run.runId)!.pendingApproval).toBeUndefined();

    const second = sup.requestApproval(run.runId, 'Bash', { command: 'rm -rf build' });
    await waitFor(() => !!sup.get(run.runId)?.pendingApproval);
    sup.answerApproval(run.runId, sup.get(run.runId)!.pendingApproval!.id, 'deny', 'Keep the build folder');
    expect(await second).toEqual({ behavior: 'deny', message: 'Keep the build folder' });
    expect(() => sup.answerApproval(run.runId, 'gone', 'once')).toThrow(/no longer waiting/);

    const events = readTranscript(registry.get(run.projectId)!.repoPath, run.runId);
    expect(events.filter((e) => e.t === 'approval_request')).toHaveLength(2);
    expect(events.some((e) => e.t === 'text' && /Denied Bash: Keep the build folder/.test(e.text))).toBe(true);
  });

  it('"Allow for this task" lets the same tool through without asking again', async () => {
    const { run } = await startAsk();
    const first = sup.requestApproval(run.runId, 'Edit', { file_path: 'a.md' });
    await waitFor(() => !!sup.get(run.runId)?.pendingApproval);
    sup.answerApproval(run.runId, sup.get(run.runId)!.pendingApproval!.id, 'session');
    expect((await first).behavior).toBe('allow');
    expect(await sup.requestApproval(run.runId, 'Edit', { file_path: 'b.md' })).toEqual({ behavior: 'allow', updatedInput: { file_path: 'b.md' } });
    expect(sup.get(run.runId)!.pendingApproval).toBeUndefined();

    // A different tool still asks.
    void sup.requestApproval(run.runId, 'Bash', { command: 'ls' });
    await waitFor(() => sup.get(run.runId)?.pendingApproval?.tool === 'Bash');
  });

  it('denies a waiting request when the run stops, and refuses runs that are not live', async () => {
    const { run, turn } = await startAsk();
    const waiting = sup.requestApproval(run.runId, 'Bash', { command: 'make' });
    await waitFor(() => !!sup.get(run.runId)?.pendingApproval);
    turn.end('interrupted');
    expect((await waiting).behavior).toBe('deny');
    await waitFor(() => !sup.get(run.runId)?.pendingApproval);
    expect((await sup.requestApproval(run.runId, 'Bash', {})).behavior).toBe('deny');
    expect((await sup.requestApproval('nope', 'Bash', {})).behavior).toBe('deny');
  });
});
