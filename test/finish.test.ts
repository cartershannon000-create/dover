import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../src/adapters';
import { AgentAdapter, AgentRun, StartOpts } from '../src/adapters/types';
import { GhRunner, MergeConflictError, PrState, parseNameStatus } from '../src/core/finish';
import { HarnessPaths } from '../src/core/paths';
import { ProjectRegistry } from '../src/core/registry';
import { AuditLog, StateStore } from '../src/core/state';
import { Supervisor } from '../src/core/supervisor';
import { FinishMode, HarnessEventBody } from '../src/core/types';
import { makeRepo, tmpDir, waitFor } from './helpers';

/** An agent turn that emits a fixed script of events, then ends. */
class ScriptedAdapter implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Scripted';
  readonly capabilities = { mcp: true, permissionRouting: true, multiTurnStdin: false, resume: true, verified: true };
  /** Runs inside the worktree before the turn's events are emitted (the "agent's work"). */
  work: (cwd: string) => void = () => {};
  reply = 'done';
  async detect() {
    return { installed: true };
  }
  start(opts: StartOpts): AgentRun {
    return this.turn(opts);
  }
  resume(_id: string, opts: StartOpts): AgentRun {
    return this.turn(opts);
  }
  private turn(opts: StartOpts): AgentRun {
    this.work(opts.cwd);
    const evs: HarnessEventBody[] = [
      { t: 'session', sessionId: 'S1' },
      { t: 'text', role: 'assistant', text: this.reply },
      { t: 'turn_end', reason: 'done' },
    ];
    return {
      pid: 1,
      kill() {},
      events: (async function* () {
        for (const e of evs) yield e;
      })(),
    };
  }
  async terminalCommand() {
    return { cmd: 'x', args: [] };
  }
  nativeSessionPath() {
    return undefined;
  }
}

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString().trim();

function commitFile(cwd: string, file: string, text: string, msg = `edit ${file}`) {
  fs.writeFileSync(path.join(cwd, file), text);
  g(cwd, 'add', file);
  g(cwd, 'commit', '-q', '-m', msg);
}

let agent: ScriptedAdapter;
let paths: HarnessPaths;
let registry: ProjectRegistry;
let state: StateStore;
let pr: { state: PrState; calls: string[][] };

const fakeGh: GhRunner = async (args) => {
  pr.calls.push(args);
  const info = { url: 'https://github.com/me/repo/pull/7', number: 7, state: pr.state, title: 't' };
  if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(info);
  if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify([info]);
  throw new Error(`unexpected gh ${args.join(' ')}`);
};

function makeSupervisor() {
  const adapters = { claude: agent, codex: agent, cursor: agent, copilot: agent } as unknown as AdapterRegistry;
  return new Supervisor({ paths, registry, state, audit: new AuditLog(paths), adapters, gh: fakeGh, settings: () => ({ maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3 }) });
}

async function setup(finishMode: FinishMode = 'local') {
  const project = await registry.add({ folder: makeRepo(), defaultAgent: 'claude', finishMode, permissionProfile: 'auto' });
  const sup = makeSupervisor();
  const run = await sup.createRun({ projectId: project.id, title: 'Add feature', prompt: 'go' });
  await waitFor(() => ['idle', 'pr_open'].includes(sup.get(run.runId)!.status));
  await new Promise((r) => setTimeout(r, 50)); // let PR detection settle
  return { sup, run: sup.get(run.runId)!, repo: project.repoPath };
}

beforeEach(() => {
  agent = new ScriptedAdapter();
  agent.work = (cwd) => commitFile(cwd, 'feature.txt', 'feature\n');
  paths = new HarnessPaths(tmpDir('mh-home-'));
  registry = new ProjectRegistry(paths);
  state = new StateStore(paths);
  pr = { state: 'OPEN', calls: [] };
});

describe('local finish (US-18)', () => {
  it('summarizes, reviews, merges into the main checkout, then removes worktree and branch', async () => {
    const { sup, run, repo } = await setup();
    expect(run.baseBranch).toBe('main');

    const check = await sup.prepareFinish(run.runId);
    expect(check.mode).toBe('local');
    expect(check.summary).toMatchObject({ ahead: 1, behind: 0, dirty: false, baseBranch: 'main' });
    expect(check.summary.files).toEqual([{ status: 'A', path: 'feature.txt' }]);
    expect(check.summary.commits[0].subject).toBe('edit feature.txt');

    await sup.markReview(run.runId);
    expect(sup.get(run.runId)?.status).toBe('review');

    const { sha, note } = await sup.merge(run.runId);
    expect(note).toBeUndefined();
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(sha);
    expect(fs.readFileSync(path.join(repo, 'feature.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('feature\n'); // git may check out CRLF on Windows
    expect(fs.existsSync(run.worktree)).toBe(false);
    expect(g(repo, 'branch', '--list', run.branch)).toBe('');
    expect(sup.get(run.runId)).toMatchObject({ status: 'done', outcome: 'merged', worktreeRemoved: true });
  });

  it('never discards or reviews uncommitted changes', async () => {
    const { sup, run } = await setup();
    fs.writeFileSync(path.join(run.worktree, 'scratch.txt'), 'wip');
    expect((await sup.prepareFinish(run.runId)).summary.dirty).toBe(true);
    await expect(sup.markReview(run.runId)).rejects.toThrow(/uncommitted/);
    await expect(sup.merge(run.runId)).rejects.toThrow(/uncommitted/);
    await expect(sup.discard(run.runId)).rejects.toThrow(/uncommitted/);
    expect(fs.existsSync(path.join(run.worktree, 'scratch.txt'))).toBe(true);
    expect(sup.get(run.runId)?.status).toBe('idle');
  });

  it('aborts a conflicting merge and leaves the main checkout untouched', async () => {
    agent.work = (cwd) => commitFile(cwd, 'README.md', 'agent version\n');
    const { sup, run, repo } = await setup();
    commitFile(repo, 'README.md', 'main version\n');
    const head = g(repo, 'rev-parse', 'HEAD');
    await sup.markReview(run.runId);

    await expect(sup.merge(run.runId)).rejects.toBeInstanceOf(MergeConflictError);
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(g(repo, 'status', '--porcelain')).toBe('');
    expect(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(sup.get(run.runId)?.status).toBe('review');
    expect(fs.existsSync(run.worktree)).toBe(true);
  });

  it('refuses to merge when the main checkout is on another branch', async () => {
    const { sup, run, repo } = await setup();
    g(repo, 'checkout', '-q', '-b', 'elsewhere');
    await expect(sup.merge(run.runId)).rejects.toThrow(/is on "elsewhere"/);
  });

  it('discard removes the worktree and force-deletes the branch', async () => {
    const { sup, run, repo } = await setup();
    await sup.discard(run.runId);
    expect(fs.existsSync(run.worktree)).toBe(false);
    expect(g(repo, 'branch', '--list', run.branch)).toBe('');
    expect(sup.get(run.runId)).toMatchObject({ status: 'cancelled', outcome: 'discarded' });
    expect(() => sup.send(run.runId, 'more')).toThrow();
  });

  it('mark done keeps the branch; cleanup then removes the worktree but keeps the unmerged branch', async () => {
    const { sup, run, repo } = await setup();
    sup.markDone(run.runId);
    expect(sup.get(run.runId)).toMatchObject({ status: 'done', outcome: 'kept' });
    const note = await sup.cleanup(run.runId);
    expect(fs.existsSync(run.worktree)).toBe(false);
    expect(note).toMatch(/kept/);
    expect(g(repo, 'branch', '--list', run.branch)).toContain(run.branch);
  });
});

describe('PR finish (US-17)', () => {
  it('detects the PR from the agent message, then cleans up when it merges', async () => {
    agent.reply = 'Opened https://github.com/me/repo/pull/7';
    const { sup, run, repo } = await setup('pr');
    await waitFor(() => sup.get(run.runId)?.status === 'pr_open');
    expect(sup.get(run.runId)?.prUrl).toBe('https://github.com/me/repo/pull/7');

    await sup.pollPrs();
    expect(sup.get(run.runId)?.status).toBe('pr_open');

    pr.state = 'MERGED';
    await sup.pollPrs();
    expect(sup.get(run.runId)).toMatchObject({ status: 'done', outcome: 'pr_merged', worktreeRemoved: true });
    expect(fs.existsSync(run.worktree)).toBe(false);
    expect(g(repo, 'branch', '--list', run.branch)).toBe('');
  });

  it('a closed PR keeps a local branch that has unpushed commits', async () => {
    agent.reply = 'PR: https://github.com/me/repo/pull/7';
    const { sup, run, repo } = await setup('pr');
    await waitFor(() => sup.get(run.runId)?.status === 'pr_open');
    pr.state = 'CLOSED';
    await sup.checkPr(run.runId);
    expect(sup.get(run.runId)).toMatchObject({ status: 'cancelled', outcome: 'pr_closed' });
    expect(fs.existsSync(run.worktree)).toBe(false);
    expect(g(repo, 'branch', '--list', run.branch)).toContain(run.branch);
  });

  it('prepareFinish finds the PR with gh when the agent did not report one', async () => {
    const { sup, run } = await setup('pr');
    expect(sup.get(run.runId)?.status).toBe('idle'); // no URL, no upstream → no gh call
    expect(pr.calls).toEqual([]);
    const check = await sup.prepareFinish(run.runId);
    expect(check.pr?.number).toBe(7);
    expect(pr.calls[0].slice(0, 4)).toEqual(['pr', 'list', '--head', run.branch]);
    await sup.markPrOpen(run.runId, check.pr!);
    expect(sup.get(run.runId)?.status).toBe('pr_open');
  });

  it('messaging a pr_open run goes back to pr_open after the turn', async () => {
    agent.reply = 'https://github.com/me/repo/pull/7';
    const { sup, run } = await setup('pr');
    await waitFor(() => sup.get(run.runId)?.status === 'pr_open');
    agent.reply = 'Addressed the review comments.';
    agent.work = (cwd) => commitFile(cwd, 'fix.txt', 'fix\n');
    sup.send(run.runId, 'address review comments');
    await waitFor(() => sup.get(run.runId)?.status === 'pr_open');
  });
});

describe('parseNameStatus', () => {
  it('parses adds, modifies, deletes and renames', () => {
    expect(parseNameStatus('A\ta.txt\nM\tb.txt\nD\tc.txt\nR087\told.txt\tnew.txt')).toEqual([
      { status: 'A', path: 'a.txt' },
      { status: 'M', path: 'b.txt' },
      { status: 'D', path: 'c.txt' },
      { status: 'R', oldPath: 'old.txt', path: 'new.txt' },
    ]);
  });
});
