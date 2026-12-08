// Real end-to-end run against the installed `claude` CLI. Costs a few tokens, so opt-in:
//   MH_SMOKE=1 npx vitest run test/smoke.claude.test.ts
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { createAdapters } from '../src/adapters';
import { HarnessPaths } from '../src/core/paths';
import { ProjectRegistry } from '../src/core/registry';
import { AuditLog, StateStore } from '../src/core/state';
import { Supervisor } from '../src/core/supervisor';
import { readTranscript } from '../src/core/transcript';
import { makeRepo, tmpDir, waitFor } from './helpers';

describe.skipIf(!process.env.MH_SMOKE)('smoke: real Claude Code through the Supervisor', () => {
  it('runs two turns in a worktree, commits, copies the native transcript, then merges', async () => {
    const paths = new HarnessPaths(tmpDir('mh-smoke-home-'));
    const registry = new ProjectRegistry(paths);
    const state = new StateStore(paths);
    const sup = new Supervisor({
      paths,
      registry,
      state,
      audit: new AuditLog(paths),
      adapters: createAdapters(() => ({})),
      settings: () => ({ maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3 }),
    });
    const repo = makeRepo('smoke');
    const p = await registry.add({ folder: repo, defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto' });

    const run = await sup.createRun({
      projectId: p.id,
      title: 'Add hello file',
      model: 'haiku',
      prompt: 'Create hello.txt containing exactly "hi", then commit it with message "add hello". Reply DONE.',
    });
    await waitFor(() => ['idle', 'failed'].includes(sup.get(run.runId)!.status), 170_000);
    expect(sup.get(run.runId)!.lastError).toBeUndefined();
    expect(sup.get(run.runId)!.status).toBe('idle');

    const log = execFileSync('git', ['log', '--oneline', '-1'], { cwd: run.worktree, encoding: 'utf8' });
    expect(log).toMatch(/add hello/);
    expect(fs.existsSync(path.join(repo, 'hello.txt'))).toBe(false); // main checkout untouched (D6)

    sup.send(run.runId, 'What file did you create? Answer with the filename only.');
    await waitFor(() => ['idle', 'failed'].includes(sup.get(run.runId)!.status), 170_000);
    const evs = readTranscript(repo, run.runId);
    const lastText = evs.filter((e) => e.t === 'text' && e.role === 'assistant').at(-1) as { text: string };
    expect(lastText.text).toMatch(/hello\.txt/);
    expect(evs.filter((e) => e.t === 'session').every((e) => (e as { sessionId: string }).sessionId === sup.get(run.runId)!.sessionId)).toBe(true);

    const nativeDir = path.join(repo, '.metaharness', 'sessions', run.runId, 'native');
    expect(fs.readdirSync(nativeDir).length).toBe(1);

    // Local finish (US-18): review → merge into main → worktree and branch removed.
    const check = await sup.prepareFinish(run.runId);
    expect(check.summary).toMatchObject({ dirty: false, ahead: 1 });
    await sup.markReview(run.runId);
    await sup.merge(run.runId);
    expect(fs.readFileSync(path.join(repo, 'hello.txt'), 'utf8').trim()).toBe('hi');
    expect(fs.existsSync(run.worktree)).toBe(false);
    expect(sup.get(run.runId)).toMatchObject({ status: 'done', outcome: 'merged' });
  }, 400_000);
});
