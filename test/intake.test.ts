import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { intakeSource } from '../src/daemon/mcp';
import { resultDone, todoIntake, todoUpdates } from '../src/core/intake';
import { repoPaths } from '../src/core/paths';
import type { Todo } from '../src/core/todos';
import type { RunRecord } from '../src/core/types';
import { tmpDir } from './helpers';

const todo = (id: string, extra: Partial<Todo> = {}): Todo => ({ id, text: `do ${id}`, done: false, createdAt: '2026-12-08T09:00:00Z', projectId: 'api', ...extra });
const run = (runId: string, extra: Partial<RunRecord> = {}): RunRecord =>
  ({ runId, projectId: 'api', packetId: '0003', title: 't', agent: 'claude', worktree: '/w', branch: 'b', status: 'running', source: 'chat', priority: 30, gitDir: '/g', resumeAttempts: 0, createdAt: '', updatedAt: '', ...extra }) as RunRecord;

describe('to-do intake (WP-13)', () => {
  it('writes an intake message the CoS can pass back, and parses the tag', () => {
    const msg = todoIntake({ id: 't1', text: 'Add rate limiting' }, { id: 'api', name: 'api-core' });
    expect(msg).toMatch(/^Intent for api-core \(project id "api"\): Add rate limiting/);
    expect(msg).toContain('intake "todo:t1"');
    expect(intakeSource('todo:t1')).toEqual({ source: 'todo', sourceRef: 't1' });
    expect(intakeSource('issue:acme/api#12')).toEqual({ source: 'issue', sourceRef: 'acme/api#12' });
    expect(intakeSource(undefined)).toEqual({ source: 'chat' });
    expect(intakeSource('nonsense')).toEqual({ source: 'chat' });
  });

  it('links the dispatched run, then ticks the to-do off when its result is done', () => {
    const t = todo('t1', { sentAt: '2026-12-08T09:01:00Z' });
    const r = run('r1', { source: 'todo', sourceRef: 't1' });
    let landed = false;
    expect(todoUpdates([t], [r], () => landed)).toEqual([{ id: 't1', patch: { runId: 'r1', sentAt: undefined } }]);

    const linked = { ...t, runId: 'r1', sentAt: undefined };
    expect(todoUpdates([linked], [r], () => landed)).toEqual([]);
    landed = true;
    expect(todoUpdates([linked], [r], () => landed)).toEqual([{ id: 't1', patch: { done: true, closedBy: 'r1' } }]);
    // Unticked by hand after that: it stays unticked.
    expect(todoUpdates([{ ...linked, closedBy: 'r1' }], [r], () => landed)).toEqual([]);
    // Runs for other to-dos, and focus blocks, are left alone.
    expect(todoUpdates([todo('t2'), todo('f', { kind: 'focus' })], [r], () => true)).toEqual([]);
  });

  it('reads "done" from the result packet, falling back to the run outcome', () => {
    const repo = tmpDir('mh-intake-');
    const r = run('r1', { status: 'done', outcome: 'merged' });
    expect(resultDone(repo, r)).toBe(true); // no result packet yet: merged counts
    expect(resultDone(repo, { ...r, outcome: 'discarded' })).toBe(false);
    expect(resultDone(repo, { ...r, status: 'review', outcome: undefined })).toBe(false);
    const dir = repoPaths.packets(repo);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '0003-task.intent.md'), '---\nid: "0003"\n---\n');
    fs.writeFileSync(path.join(dir, '0003-task.result.md'), '---\nstatus: failed\n---\n');
    expect(resultDone(repo, r)).toBe(false);
    fs.writeFileSync(path.join(dir, '0003-task.result.md'), '---\nstatus: done\n---\n');
    expect(resultDone(repo, { ...r, outcome: 'kept' })).toBe(true);
  });
});
