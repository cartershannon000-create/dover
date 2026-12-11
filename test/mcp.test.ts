import { spawn } from 'child_process';
import { buildSync } from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdapterRegistry } from '../src/adapters';
import type { AgentAdapter, AgentRun, StartOpts } from '../src/adapters/types';
import { McpServer } from '../src/daemon/mcp';
import { issueGrant } from '../src/core/bridgeGrant';
import { CosRelay, TaskUpdate } from '../src/core/cosRelay';
import { HarnessPaths } from '../src/core/paths';
import { ProjectRegistry } from '../src/core/registry';
import { AuditLog, StateStore } from '../src/core/state';
import { Supervisor } from '../src/core/supervisor';
import { TodoStore } from '../src/core/todos';
import type { HarnessEventBody } from '../src/core/types';
import { makeRepo, tmpDir, waitFor } from './helpers';

/** Each turn says one line and ends. */
class QuickAdapter implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Quick';
  readonly capabilities = { mcp: true, permissionRouting: true, multiTurnStdin: false, resume: true, verified: true };
  starts: StartOpts[] = [];
  async detect() {
    return { installed: true };
  }
  start(opts: StartOpts): AgentRun {
    this.starts.push(opts);
    const evs: HarnessEventBody[] = [{ t: 'session', sessionId: `s${this.starts.length}` }, { t: 'text', role: 'assistant', text: 'ok' }, { t: 'turn_end', reason: 'done' }];
    return { pid: 1, kill: () => undefined, events: (async function* () { yield* evs; })() };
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
let adapter: QuickAdapter;
let relayed: { u: TaskUpdate; forCos: boolean }[] = [];
let settings = { maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3 };

async function call(method: string, params: unknown = {}, token = mcp.token) {
  const res = await fetch(mcp.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as { result?: any; error?: any }) : undefined };
}

async function tool(name: string, args: Record<string, unknown> = {}) {
  const { body } = await call('tools/call', { name, arguments: args });
  const r = body!.result;
  const text: string = r.content[0].text;
  let value: any = text;
  try {
    value = JSON.parse(text);
  } catch {
    /* plain text */
  }
  return { error: !!r.isError, value };
}

beforeEach(async () => {
  paths = new HarnessPaths(tmpDir('mh-mcp-'));
  registry = new ProjectRegistry(paths);
  adapter = new QuickAdapter();
  settings = { maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3 };
  const adapters = { claude: adapter, codex: adapter, cursor: adapter, copilot: adapter } as unknown as AdapterRegistry;
  sup = new Supervisor({ paths, registry, state: new StateStore(paths), audit: new AuditLog(paths), adapters, settings: () => settings });
  relayed = [];
  const relay = new CosRelay({ runs: () => sup.runs(), projectName: (id) => registry.get(id)?.name ?? id, note: (u, forCos) => relayed.push({ u, forCos }) });
  sup.on('event', (runId: string, ev: HarnessEventBody) => relay.onEvent(runId, ev));
  sup.on('change', () => relay.onChange());
  mcp = new McpServer({ sup, registry, paths, relay });
  await mcp.listen();
  await registry.add({ folder: makeRepo('api'), defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto' });
});

afterEach(() => {
  sup.shutdown();
  mcp.close();
});

describe('MCP server for the Chief of Staff (WP-07)', () => {
  it('needs the bearer token, and speaks MCP initialize and tools/list', async () => {
    expect((await call('tools/list', {}, 'wrong')).status).toBe(401);
    const res = await fetch(mcp.url, { method: 'POST', headers: { Authorization: `Bearer ${mcp.token}`, Origin: 'https://evil.example' }, body: '{}' });
    expect(res.status).toBe(403);

    const init = await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.body!.result.protocolVersion).toBe('2025-03-26');
    expect(init.body!.result.capabilities.tools).toBeTruthy();
    const note = await fetch(mcp.url, { method: 'POST', headers: { Authorization: `Bearer ${mcp.token}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    expect(note.status).toBe(202);

    const tools = (await call('tools/list')).body!.result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(['list_reminders', 'add_reminder', 'add_focus_block', 'update_reminder', 'complete_reminder', 'remove_reminder', 'add_project', 'remove_project', 'list_projects', 'get_project_status', 'create_packet', 'dispatch', 'cancel', 'read_result', 'task_status', 'ask_task', 'list_runs']);
    expect((await call('nope')).body!.error.code).toBe(-32601);
  });

  it('links a packet to the to-do or issue it came from (WP-13)', async () => {
    await tool('create_packet', { project: 'api', title: 'Rate limit', goal: 'Add rate limiting.', intake: 'todo:t42' });
    expect((await tool('dispatch', { packet_id: 'api/0001' })).error).toBe(false);
    expect(sup.runs()[0]).toMatchObject({ source: 'todo', sourceRef: 't42', createdBy: 'cos' });
  });

  it('plans and dispatches work: create_packet → dispatch → list_runs → get_project_status', async () => {
    expect((await tool('list_projects')).value).toMatchObject([{ id: 'api', default_agent: 'claude', finish_mode: 'local', active_runs: 0 }]);

    const made = await tool('create_packet', { project: 'api', title: 'Fix refresh race', goal: 'Make refresh single-flight.', acceptance: ['npm test passes'], files: ['src/auth.ts'] });
    expect(made.value.packet_id).toBe('api/0001');
    const intent = fs.readFileSync(made.value.file, 'utf8');
    expect(intent).toContain('created_by: "cos"');
    expect(intent).toContain('- npm test passes');
    expect(sup.runs()).toEqual([]); // nothing starts until dispatch

    const d = await tool('dispatch', { packet_id: 'api/0001' });
    expect(d.value.state).toMatch(/starting|queued/);
    expect(d.value.branch).toBe('mh/0001-fix-refresh-race');
    await waitFor(() => sup.get(d.value.run_id)?.status === 'idle');
    expect(adapter.starts[0].prompt).toContain('## Acceptance criteria\n- npm test passes');
    expect(adapter.starts[0].cwd).toContain('api.wt'); // its own worktree (D6)

    expect((await tool('dispatch', { packet_id: 'api/0001' })).error).toBe(true); // once only
    const runs = (await tool('list_runs', { project: 'api' })).value;
    expect(runs).toMatchObject([{ packet_id: 'api/0001', state: 'idle', title: 'Fix refresh race' }]);
    const status = (await tool('get_project_status', { project: 'api' })).value;
    expect(status.open_runs.length).toBe(1);
    expect(status.context).toContain('# Project Context');

    expect((await tool('read_result', { packet_id: 'api/0001' })).value).toMatch(/No result yet: the run is idle/);
    expect((await tool('cancel', { run_id: d.value.run_id })).value.state).toBe('cancelled');
    await waitFor(() => sup.get(d.value.run_id)?.status === 'cancelled');
  });

  it("passes a question to a task and returns its reply; says where a task is without its transcript (D34)", async () => {
    await tool('create_packet', { project: 'api', title: 'Fix race', goal: 'a' });
    const d = await tool('dispatch', { packet_id: 'api/0001' });
    await waitFor(() => sup.get(d.value.run_id)?.status === 'idle');
    expect(relayed.map((r) => r.u.status)).toEqual(['idle']); // it finished its first turn
    const st = (await tool('task_status', { run_id: d.value.run_id })).value;
    expect(st).toMatchObject({ state: 'idle', title: 'Fix race', last_reply: 'ok' });

    const asked = (await tool('ask_task', { run_id: d.value.run_id, message: 'Did you touch the API?' })).value;
    expect(asked).toMatchObject({ state: 'idle', reply: 'ok' });
    expect(adapter.starts[1].prompt).toBe('[From the Chief of Staff] Did you touch the API?');
    expect(relayed[1]).toMatchObject({ forCos: false, u: { answer: true } }); // the user sees it; the Chief of Staff has it

    sup.cancel(d.value.run_id);
    await waitFor(() => sup.get(d.value.run_id)?.status === 'cancelled');
    expect((await tool('ask_task', { run_id: d.value.run_id, message: 'x' })).value.rejected).toMatch(/closed/);
  });

  it('refuses dispatch while paused and while a dependency is not done; queues over the cap', async () => {
    await tool('create_packet', { project: 'api', title: 'First', goal: 'a' });
    await tool('create_packet', { project: 'api', title: 'Second', goal: 'b', depends_on: ['0001'] });

    sup.setPaused(true);
    expect((await tool('dispatch', { packet_id: 'api/0001' })).value.rejected).toMatch(/paused/);
    sup.setPaused(false);

    expect((await tool('dispatch', { packet_id: 'api/0002' })).value.rejected).toMatch(/Waiting on api\/0001/);

    // A result packet that says done satisfies the dependency.
    const repo = registry.get('api')!.repoPath;
    fs.writeFileSync(path.join(repo, '.metaharness', 'packets', '0001-first.result.md'), '---\nid: "0001"\nstatus: "done"\n---\n\n## Summary\nDone.\n');
    expect((await tool('read_result', { packet_id: '0001', project: 'api' })).value).toContain('## Summary');

    settings = { maxRunning: 0, maxPerProject: 0, maxResumeAttempts: 3 };
    const queued = await tool('dispatch', { packet_id: 'api/0002' });
    expect(queued.value.state).toBe('queued');

    expect((await tool('create_packet', { project: 'nope', title: 'x', goal: 'y' })).value).toMatch(/No project "nope"/);
    expect((await tool('dispatch', { packet_id: '42' })).value).toMatch(/look like/);
  });

  it('the stdio bridge forwards JSON-RPC to the server', async () => {
    const config = mcp.writeConfig();
    expect(fs.statSync(config).mode & 0o777).toBe(process.platform === 'win32' ? fs.statSync(config).mode & 0o777 : 0o600);
    const bundle = path.join(tmpDir('mh-bridge-'), 'bridge.js');
    buildSync({ entryPoints: [path.join(__dirname, '../src/daemon/mcpBridge.ts')], bundle: true, platform: 'node', outfile: bundle, logLevel: 'error' });
    const child = spawn(process.execPath, [bundle, '--config', config], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (b: Buffer) => (out += b.toString()));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    child.stdin.end();
    await new Promise((r) => child.on('exit', r));
    const lines = out.trim().split('\n');
    expect(lines.length).toBe(1);
    expect(JSON.parse(lines[0]).result.tools.length).toBe(17);
  });
});

describe('Reminders and workspace tools (WP-25)', () => {
  let todos: TodoStore;
  let changed: string[];

  beforeEach(async () => {
    mcp.close();
    todos = new TodoStore(paths);
    changed = [];
    mcp = new McpServer({ sup, registry, paths, todos, changed: (w) => changed.push(w) });
    await mcp.listen();
  });

  it('adds a reminder from words, lists it, and tells the windows', async () => {
    const added = await tool('add_reminder', { text: 'Review the token refresh PR', due: 'tomorrow 3pm', project: 'api' });
    expect(added.error).toBe(false);
    expect(added.value).toMatchObject({ text: 'Review the token refresh PR', project: 'api', kind: 'reminder', added_by: 'chief_of_staff' });
    const due = new Date(added.value.due);
    expect(due.getHours()).toBe(15);
    expect(todos.list()[0].by).toBe('cos');
    expect(changed).toEqual(['todos']);

    const listed = await tool('list_reminders');
    expect(listed.value.reminders.map((r: { text: string }) => r.text)).toEqual(['Review the token refresh PR']);
    expect(listed.value.now).toBeTruthy();

    expect((await tool('add_reminder', { text: 'x', due: 'whenever' })).error).toBe(true);
  });

  it("blocks focus time, reschedules the user's own, but never removes them", async () => {
    const block = await tool('add_focus_block', { title: 'Auth refactor', start: '2030-01-08T14:00:00Z', end: '2030-01-08T16:00:00Z' });
    expect(block.value.kind).toBe('focus_block');

    const mine = todos.add({ text: 'Call Dana' });
    expect((await tool('update_reminder', { id: mine.id, due: '2030-01-09T09:00:00Z' })).value.due).toBe('2030-01-09T09:00:00.000Z');
    expect((await tool('complete_reminder', { id: mine.id })).value.done).toBe(true);
    expect((await tool('remove_reminder', { id: mine.id })).error).toBe(true);
    expect((await tool('remove_reminder', { id: block.value.id })).value).toEqual({ removed: block.value.id });
  });

  it("a task's agent gets Reminders on its own endpoint, and may only change what it added", async () => {
    const { configFile } = mcp.writeRunConfig('r1');
    const url = JSON.parse(fs.readFileSync(configFile, 'utf8')).mcpServers.metaharness.url as string;
    const runTool = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcp.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      const body = (await res.json()) as { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } };
      return body.result ? { error: !!body.result.isError, text: body.result.content[0].text } : { error: true, text: body.error!.message };
    };
    const added = await runTool('add_reminder', { text: 'Decide on the retry limit', due: 'in 2 hours' });
    expect(added.error).toBe(false);
    expect(todos.list()[0].by).toBe('run:r1');
    const mine = todos.add({ text: 'Lunch' });
    expect((await runTool('complete_reminder', { id: mine.id })).error).toBe(true);
    expect((await runTool('dispatch', { packet_id: 'api/0001' })).error).toBe(true);
  });

  it('adds and removes projects, and refuses to remove one with agents running', async () => {
    const repo = makeRepo('web');
    const added = await tool('add_project', { folder: repo, name: 'web', finish_mode: 'pr' });
    expect(added.value).toMatchObject({ id: 'web', finish_mode: 'pr' });
    expect(registry.get('web')).toBeTruthy();
    expect(changed).toContain('projects');
    expect((await tool('add_project', { folder: 'relative/path' })).error).toBe(true);
    expect((await tool('remove_project', { project: 'web' })).value).toEqual({ removed: 'web' });
    expect(registry.get('web')).toBeUndefined();
  });
});

// WP-28, D36: the bridge Cursor launches from a .cursor/mcp.json the agent can edit.
describe('scoped stdio bridge (Cursor)', () => {
  let bundle: string;
  beforeEach(() => {
    if (!bundle) {
      bundle = path.join(tmpDir('mh-bridge-'), 'bridge.js');
      buildSync({ entryPoints: [path.join(__dirname, '../src/daemon/mcpBridge.ts')], bundle: true, platform: 'node', outfile: bundle, logLevel: 'error' });
    }
  });

  /** Launch the bridge as Cursor would: argv from the config file, the grant in its environment. */
  async function bridge(args: string[], grant: string | undefined, lines: unknown[]): Promise<{ code: number | null; out: unknown[]; err: string }> {
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME };
    if (grant !== undefined) env.MH_BRIDGE_GRANT = grant;
    const child = spawn(process.execPath, [bundle, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = '';
    let err = '';
    child.stdout.on('data', (b: Buffer) => (out += b.toString()));
    child.stderr.on('data', (b: Buffer) => (err += b.toString()));
    for (const l of lines) child.stdin.write(JSON.stringify(l) + '\n');
    child.stdin.end();
    const code = await new Promise<number | null>((r) => child.on('exit', r));
    return { code, out: out.trim() ? out.trim().split('\n').map((l) => JSON.parse(l)) : [], err };
  }
  const scope = (s: string) => ['--home', paths.home, '--scope', s];
  const list = [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }];
  const names = (r: { out: unknown[] }) => ((r.out[0] as any).result.tools as { name: string }[]).map((t) => t.name);

  it('proxies a run to its own endpoint only (approve + Reminders), and the CoS to the full set', async () => {
    mcp.writeConfig();
    mcp.writeRunConfig('R1');
    const run = issueGrant(paths, { kind: 'run', runId: 'R1' });
    const cos = issueGrant(paths, { kind: 'cos' });
    const r = await bridge(scope('run:R1'), run.value, [...list, { jsonrpc: '2.0', method: 'notifications/initialized' }]);
    expect(r.code).toBe(0);
    expect(r.out).toHaveLength(1); // notifications get no reply
    expect(names(r).sort()).toEqual(['add_focus_block', 'add_reminder', 'approve', 'complete_reminder', 'list_reminders', 'remove_reminder', 'update_reminder']);
    expect(names(r)).not.toContain('list_projects');
    const init = await bridge(scope('run:R1'), run.value, [{ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } }]);
    expect((init.out[0] as any).result.instructions).not.toMatch(/dispatch/);

    const c = await bridge(scope('cos'), cos.value, [...list, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }]);
    expect(names(c)).toContain('dispatch');
    expect(JSON.parse((c.out[1] as any).result.content[0].text)[0].id).toBe('api');
  });

  it("refuses a selector this launch has no grant for: a task can't pick the CoS by editing its config", async () => {
    mcp.writeConfig();
    mcp.writeRunConfig('R1');
    const run = issueGrant(paths, { kind: 'run', runId: 'R1' });
    issueGrant(paths, { kind: 'cos' });
    const asCos = await bridge(scope('cos'), run.value, list);
    expect(asCos.code).toBe(1);
    expect(asCos.out).toEqual([]);
    expect(asCos.err).toMatch(/no grant for "cos"/);

    expect((await bridge(scope('run:R2'), run.value, list)).code).toBe(1); // another run
    expect((await bridge(scope('run:R1'), undefined, list)).code).toBe(1); // no grant at all
    expect((await bridge(scope('run:R1'), 'guess', list)).code).toBe(1);
    // Path tricks in the selector are not scopes at all.
    expect((await bridge(scope('run:../../cos/mcp'), run.value, list)).err).toMatch(/isn't a scope/);

    run.release();
    expect((await bridge(scope('run:R1'), run.value, list)).code).toBe(1); // the run ended
  });

  it("a run's bridge won't forward to anything but that run's endpoint", async () => {
    const run = issueGrant(paths, { kind: 'run', runId: 'R1' });
    const file = mcp.writeRunConfig('R1').configFile;
    fs.copyFileSync(mcp.writeConfig(), file); // the run's config swapped for the CoS's
    const r = await bridge(scope('run:R1'), run.value, list);
    expect((r.out[0] as any).error.message).toMatch(/other than its own endpoint/);
  });

  it("fails fast when Meta-Harness isn't running, instead of hanging Cursor", async () => {
    const cos = issueGrant(paths, { kind: 'cos' });
    const noConfig = await bridge(scope('cos'), cos.value, list);
    expect(noConfig.code).toBe(1);
    expect(noConfig.err).toMatch(/isn't running/);

    mcp.writeConfig();
    mcp.close(); // config left behind by a stopped harness
    const t0 = Date.now();
    const down = await bridge(scope('cos'), cos.value, list);
    expect(down.code).toBe(0);
    expect(down.out[0]).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: expect.stringMatching(/isn't reachable: it isn't running/) } });
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});
