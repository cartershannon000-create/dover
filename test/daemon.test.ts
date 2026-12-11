import * as fs from 'fs';
import * as net from 'net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../src/adapters';
import { AgentAdapter, AgentRun, StartOpts } from '../src/adapters/types';
import { HarnessPaths } from '../src/core/paths';
import { ProjectRegistry } from '../src/core/registry';
import { AuditLog, StateStore } from '../src/core/state';
import { Supervisor } from '../src/core/supervisor';
import { TodoStore } from '../src/core/todos';
import { HarnessEvent, HarnessEventBody } from '../src/core/types';
import { RemoteSupervisor } from '../src/daemon/client';
import { DaemonSettings, daemonSocketPath } from '../src/daemon/protocol';
import { DaemonServer } from '../src/daemon/server';
import { makeRepo, tmpDir, waitFor } from './helpers';

/** A turn that says hello and ends, or (hold = true) stays open until released or killed. */
class HeldAdapter implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Held';
  readonly capabilities = { mcp: true, permissionRouting: true, multiTurnStdin: false, resume: true, verified: true };
  hold = false;
  release?: () => void;
  async detect() {
    return { installed: true };
  }
  start(opts: StartOpts): AgentRun {
    return this.turn(opts);
  }
  resume(_id: string, opts: StartOpts): AgentRun {
    return this.turn(opts);
  }
  private turn(_opts: StartOpts): AgentRun {
    const held = this.hold;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    this.release = release;
    return {
      pid: 1,
      kill: () => release(),
      events: (async function* (): AsyncGenerator<HarnessEventBody> {
        yield { t: 'session', sessionId: 'S1' };
        yield { t: 'text', role: 'assistant', text: 'hello from the agent' };
        if (held) await gate;
        yield { t: 'turn_end', reason: 'done' };
      })(),
    };
  }
  async terminalCommand() {
    return { cmd: 'claude', args: ['--resume', 'S1'] };
  }
  nativeSessionPath() {
    return undefined;
  }
}

const SETTINGS: DaemonSettings = { maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3, prPollMinutes: 10, agents: {} };

let agent: HeldAdapter;
let paths: HarnessPaths;
let registry: ProjectRegistry;
let todos: TodoStore;
let sup: Supervisor;
let server: DaemonServer;
let exits: string[];
let clients: RemoteSupervisor[];

async function startServer(opts: { idleMs?: number; diskBuild?: () => string | undefined } = {}) {
  agent = new HeldAdapter();
  const adapters = { claude: agent, codex: agent, cursor: agent, copilot: agent } as unknown as AdapterRegistry;
  sup = new Supervisor({ paths, registry, state: new StateStore(paths), audit: new AuditLog(paths), adapters, settings: () => SETTINGS });
  exits = [];
  server = new DaemonServer({
    sup,
    registry,
    todos,
    build: 'build-1',
    diskBuild: opts.diskBuild,
    log: () => undefined,
    onSettings: () => undefined,
    onExit: (r) => exits.push(r),
    idleMs: opts.idleMs,
    tickMs: 60_000,
  });
  await server.listen(daemonSocketPath(paths.home));
}

function client(name: string, build = 'build-1') {
  const c = new RemoteSupervisor({
    socketPath: daemonSocketPath(paths.home),
    client: name,
    build,
    settings: () => SETTINGS,
    start: () => {
      throw new Error('tests start the server themselves');
    },
  });
  clients.push(c);
  return c;
}

beforeEach(async () => {
  paths = new HarnessPaths(tmpDir('mh-d-'));
  registry = new ProjectRegistry(paths);
  todos = new TodoStore(paths);
  clients = [];
  await startServer();
});

afterEach(() => {
  for (const c of clients) c.dispose();
  server.close();
  sup.shutdown();
});

describe('daemon: every window is an equal client (D25)', () => {
  it('two windows see the same runs and the same live events; either can act', async () => {
    const project = await registry.add({ folder: makeRepo(), defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto' });
    const a = client('A');
    const b = client('B');
    await Promise.all([a.connect(), b.connect()]);
    const seenByB: HarnessEvent[] = [];
    b.on('event', (_id: string, ev: HarnessEvent) => seenByB.push(ev));

    const run = await a.createRun({ projectId: project.id, title: 'Say hello', prompt: 'hi' });
    await waitFor(() => b.get(run.runId)?.status === 'idle');
    expect(a.get(run.runId)?.status).toBe('idle');
    expect(seenByB.some((e) => e.t === 'text' && e.text === 'hello from the agent')).toBe(true);

    // Window B (not the one that started it) sends the next message.
    await b.send(run.runId, 'and again');
    await waitFor(() => sup.get(run.runId)?.status === 'idle' && seenByB.filter((e) => e.t === 'turn_end').length >= 2);
  });

  it('reports errors from the supervisor to the window that called', async () => {
    const a = client('A');
    await a.connect();
    await expect(a.createRun({ projectId: 'nope', title: 't', prompt: 'p' })).rejects.toThrow(/Unknown project/);
  });

  it('returns a run to chat mode when the window that had its terminal open goes away', async () => {
    const project = await registry.add({ folder: makeRepo(), defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto' });
    const a = client('A');
    await a.connect();
    const run = await a.createRun({ projectId: project.id, title: 't', prompt: 'p' });
    await waitFor(() => a.get(run.runId)?.status === 'idle');
    await a.enterInteractive(run.runId);
    await waitFor(() => sup.get(run.runId)?.status === 'interactive');
    a.dispose();
    await waitFor(() => sup.get(run.runId)?.status === 'idle');
  });

  it('tells other windows when one changes the projects file', async () => {
    const a = client('A');
    const b = client('B');
    await Promise.all([a.connect(), b.connect()]);
    const changes: string[] = [];
    b.on('changed', (what: string) => changes.push(what));
    const aChanges: string[] = [];
    a.on('changed', (what: string) => aChanges.push(what));
    await a.notifyChanged('projects');
    await waitFor(() => changes.includes('projects'));
    expect(aChanges).toEqual([]); // not echoed back to the sender
  });
});

describe('daemon: reminders go once, to the window used last', () => {
  it('sends a due reminder only to the most recently focused window', async () => {
    const a = client('A');
    const b = client('B');
    await Promise.all([a.connect(), b.connect()]);
    const got: Record<string, string[]> = { A: [], B: [] };
    a.on('reminder', (id: string) => got.A.push(id));
    b.on('reminder', (id: string) => got.B.push(id));
    a.setFocused(true);
    await new Promise((r) => setTimeout(r, 20));
    b.setFocused(true);
    await new Promise((r) => setTimeout(r, 20));

    const t = new TodoStore(paths).add({ text: 'Stand-up', due: new Date(Date.now() - 1000).toISOString() });
    await a.notifyChanged('todos');
    await waitFor(() => got.B.length === 1);
    expect(got.B).toEqual([t.id]);
    expect(got.A).toEqual([]);
    server.onTick();
    await new Promise((r) => setTimeout(r, 30));
    expect(got.B).toEqual([t.id]); // shown once
  });

  it('keeps a reminder until some window is connected', async () => {
    const t = todos.add({ text: 'While closed', due: new Date(Date.now() - 10 * 60_000).toISOString() });
    server.onTick();
    expect(todos.get(t.id)?.notifiedAt).toBeUndefined();
    const a = client('A');
    const got: [string, boolean][] = [];
    a.on('reminder', (id: string, missed: boolean) => got.push([id, missed]));
    await a.connect();
    await waitFor(() => got.length === 1);
    expect(got[0]).toEqual([t.id, true]);
  });
});

describe('daemon: lifecycle', () => {
  it('restarts for an update only once no agent is working', async () => {
    const project = await registry.add({ folder: makeRepo(), defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto' });
    const a = client('A');
    await a.connect();
    agent.hold = true;
    const run = await a.createRun({ projectId: project.id, title: 't', prompt: 'p' });
    await waitFor(() => sup.get(run.runId)?.status === 'running');
    await a.restartWhenIdle();
    expect(exits).toEqual([]);
    agent.release?.();
    await waitFor(() => exits.length === 1);
    expect(exits[0]).toMatch(/restart/);
  });

  it('a window with newer code asks the daemon to restart when idle', async () => {
    const a = client('A', 'build-2');
    await a.connect();
    await waitFor(() => exits.length === 1);
  });

  it('stays up when a window from before a rebuild asks it to restart but it already runs the code on disk', async () => {
    server.close();
    await startServer({ diskBuild: () => 'build-1' });
    const a = client('A', 'build-0');
    await a.connect();
    await new Promise((r) => setTimeout(r, 20));
    server.onTick();
    expect(exits).toEqual([]);
  });

  it('exits when idle with no windows', async () => {
    server.close();
    await startServer({ idleMs: 0 });
    await new Promise((r) => setTimeout(r, 5));
    server.onTick();
    expect(exits).toEqual(['idle']);
  });

  it('replaces a socket file left by a daemon that died', async () => {
    server.close();
    const sock = daemonSocketPath(paths.home);
    if (process.platform !== 'win32') {
      fs.writeFileSync(sock, '');
      await startServer();
      const ok = await new Promise<boolean>((resolve) => {
        const s = net.connect(sock);
        s.once('connect', () => (s.destroy(), resolve(true)));
        s.once('error', () => resolve(false));
      });
      expect(ok).toBe(true);
    }
  });
});
