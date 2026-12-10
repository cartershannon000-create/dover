import * as fs from 'fs';
import * as path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../src/adapters';
import { AgentAdapter, AgentRun, StartOpts } from '../src/adapters/types';
import { HarnessPaths } from '../src/core/paths';
import { ProjectRegistry } from '../src/core/registry';
import { AuditLog, StateStore } from '../src/core/state';
import { RESUME_PROMPT, Supervisor } from '../src/core/supervisor';
import { readTranscript } from '../src/core/transcript';
import { HarnessEventBody } from '../src/core/types';
import { makeRepo, tmpDir, waitFor } from './helpers';

/** A controllable agent turn. */
class FakeRun implements AgentRun {
  pid = 1;
  private items: HarnessEventBody[] = [];
  private waiter?: () => void;
  private ended = false;
  constructor(readonly opts: StartOpts, readonly resumedFrom?: string) {}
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

class FakeAdapter implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Fake';
  readonly capabilities = { mcp: true, permissionRouting: true, multiTurnStdin: false, resume: true, verified: true };
  runs: FakeRun[] = [];
  async detect() {
    return { installed: true };
  }
  start(opts: StartOpts) {
    const r = new FakeRun(opts);
    this.runs.push(r);
    return r;
  }
  resume(sessionId: string, opts: StartOpts) {
    const r = new FakeRun(opts, sessionId);
    this.runs.push(r);
    return r;
  }
  async terminalCommand(sessionId: string) {
    return { cmd: 'fake', args: ['--resume', sessionId] };
  }
  nativeSessionPath() {
    return undefined;
  }
}

let fake: FakeAdapter;
let paths: HarnessPaths;
let registry: ProjectRegistry;
let state: StateStore;
let settings = { maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3 };

function makeSupervisor() {
  const adapters = { claude: fake, codex: fake, cursor: fake, copilot: fake } as unknown as AdapterRegistry;
  return new Supervisor({ paths, registry, state, audit: new AuditLog(paths), adapters, settings: () => settings });
}

async function addProject(name = 'repo') {
  const repo = makeRepo(name);
  return registry.add({ folder: repo, defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto' });
}

beforeEach(() => {
  fake = new FakeAdapter();
  paths = new HarnessPaths(tmpDir('mh-home-'));
  registry = new ProjectRegistry(paths);
  state = new StateStore(paths);
  settings = { maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3 };
});

describe('ProjectRegistry', () => {
  it('registers a repo, creates .metaharness and excludes it from git', async () => {
    const p = await addProject();
    expect(fs.existsSync(path.join(p.repoPath, '.metaharness', 'CONTEXT.md'))).toBe(true);
    const exclude = fs.readFileSync(path.join(p.repoPath, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('/.metaharness/');
    await expect(registry.add({ folder: p.repoPath, defaultAgent: 'claude', finishMode: 'pr', permissionProfile: 'auto' })).rejects.toThrow(/Already registered/);
  });

  it('rejects non-git folders', async () => {
    await expect(registry.add({ folder: tmpDir(), defaultAgent: 'claude', finishMode: 'pr', permissionProfile: 'auto' })).rejects.toThrow(/Not a git repository/);
  });
});

describe('Supervisor', () => {
  it('creates worktree + intent packet, runs a turn, lands idle with the session id', async () => {
    const p = await addProject();
    const sup = makeSupervisor();
    const run = await sup.createRun({ projectId: p.id, title: 'Fix the login bug', prompt: 'do it' });

    expect(run.branch).toBe('mh/0001-fix-the-login-bug');
    expect(fs.existsSync(run.worktree)).toBe(true);
    expect(path.basename(path.dirname(run.worktree))).toBe('repo.wt');
    expect(fs.existsSync(path.join(p.repoPath, '.metaharness', 'packets', '0001-fix-the-login-bug.intent.md'))).toBe(true);

    const turn = fake.runs[0];
    expect(turn.opts.cwd).toBe(run.worktree);
    expect(turn.opts.prompt).toBe('do it');
    expect(turn.opts.systemAppend).toContain('dedicated git worktree');
    expect(turn.opts.writableDirs?.[0]).toBe(path.join(p.repoPath, '.git'));

    turn.emit({ t: 'session', sessionId: 'S1' }, { t: 'text', role: 'assistant', text: 'ok' });
    await waitFor(() => sup.get(run.runId)?.status === 'running');
    turn.end('done');
    await waitFor(() => sup.get(run.runId)?.status === 'idle');
    expect(sup.get(run.runId)?.sessionId).toBe('S1');

    // Next message resumes the same session, without the handoff preamble.
    sup.send(run.runId, 'next');
    expect(fake.runs[1].resumedFrom).toBe('S1');
    expect(fake.runs[1].opts.systemAppend).toBeUndefined();

    const types = readTranscript(p.repoPath, run.runId).map((e) => e.t);
    expect(types).toEqual(['text', 'session', 'text', 'turn_end', 'text']);
  });

  it('a message can switch the model from that turn on', async () => {
    const p = await addProject();
    const sup = makeSupervisor();
    const run = await sup.createRun({ projectId: p.id, title: 'A', prompt: 'a', model: 'opus' });
    fake.runs[0].emit({ t: 'session', sessionId: 'S1' });
    fake.runs[0].end('done');
    await waitFor(() => sup.get(run.runId)?.status === 'idle');
    sup.send(run.runId, 'quicker now', 'haiku');
    expect(fake.runs[1].opts.model).toBe('haiku');
    expect(fake.runs[1].resumedFrom).toBe('S1');
    fake.runs[1].end('done');
    await waitFor(() => sup.get(run.runId)?.status === 'idle');
    sup.send(run.runId, 'back to default', '');
    expect(fake.runs[2].opts.model).toBeUndefined();
  });

  it('enforces the concurrency cap and starts queued runs when a slot frees (D6)', async () => {
    settings.maxRunning = 1;
    const p = await addProject();
    const sup = makeSupervisor();
    const a = await sup.createRun({ projectId: p.id, title: 'A', prompt: 'a' });
    const b = await sup.createRun({ projectId: p.id, title: 'B', prompt: 'b' });
    expect(fake.runs).toHaveLength(1);
    expect(sup.get(b.runId)?.status).toBe('queued');
    fake.runs[0].end('done');
    await waitFor(() => fake.runs.length === 2);
    expect(sup.get(a.runId)?.status).toBe('idle');
    expect(fake.runs[1].opts.prompt).toBe('b');
  });

  it('auto-resumes interrupted runs on activation, then marks stalled on the 3rd interrupt (D9)', async () => {
    const p = await addProject();
    let sup = makeSupervisor();
    const run = await sup.createRun({ projectId: p.id, title: 'A', prompt: 'a' });
    fake.runs[0].emit({ t: 'session', sessionId: 'S1' }, { t: 'text', role: 'assistant', text: 'working' });
    await waitFor(() => sup.get(run.runId)?.status === 'running');

    for (const attempt of [1, 2]) {
      sup.shutdown(); // window reload: process dies, state stays "running"
      await waitFor(() => !sup.isLive(run.runId));
      expect(sup.get(run.runId)?.status).not.toBe('idle');
      state.patch(run.runId, { status: 'running' });
      sup = makeSupervisor();
      sup.recoverOnActivation();
      const turn = fake.runs.at(-1)!;
      expect(turn.resumedFrom).toBe('S1');
      expect(turn.opts.prompt).toBe(RESUME_PROMPT);
      expect(sup.get(run.runId)?.resumeAttempts).toBe(attempt);
    }

    sup.shutdown();
    await waitFor(() => !sup.isLive(run.runId));
    state.patch(run.runId, { status: 'running' });
    sup = makeSupervisor();
    sup.recoverOnActivation();
    expect(sup.get(run.runId)?.status).toBe('stalled');
  });

  it('interrupt returns to idle; cancel is terminal', async () => {
    const p = await addProject();
    const sup = makeSupervisor();
    const a = await sup.createRun({ projectId: p.id, title: 'A', prompt: 'a' });
    sup.interrupt(a.runId);
    await waitFor(() => sup.get(a.runId)?.status === 'idle');
    const b = await sup.createRun({ projectId: p.id, title: 'B', prompt: 'b' });
    sup.cancel(b.runId);
    await waitFor(() => sup.get(b.runId)?.status === 'cancelled');
  });

  it('stopAll kills everything and pauses dispatch', async () => {
    settings.maxRunning = 1;
    const p = await addProject();
    const sup = makeSupervisor();
    const a = await sup.createRun({ projectId: p.id, title: 'A', prompt: 'a' });
    const b = await sup.createRun({ projectId: p.id, title: 'B', prompt: 'b' });
    sup.stopAll();
    await waitFor(() => sup.get(a.runId)?.status === 'idle');
    expect(sup.paused).toBe(true);
    expect(sup.get(b.runId)?.status).toBe('queued');
    expect(fake.runs).toHaveLength(1);
    sup.setPaused(false);
    expect(fake.runs).toHaveLength(2);
  });

  it('read-only supervisors refuse commands', async () => {
    const p = await addProject();
    const adapters = { claude: fake } as unknown as AdapterRegistry;
    const ro = new Supervisor({ paths, registry, state, audit: new AuditLog(paths), adapters, settings: () => settings }, true);
    await expect(ro.createRun({ projectId: p.id, title: 'A', prompt: 'a' })).rejects.toThrow(/Another VS Code window/);
  });
});
