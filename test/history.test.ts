import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { ensureDir, writeJsonAtomic } from '../src/core/fsutil';
import { historyRun, listHistory, resultPacketOf } from '../src/core/history';
import { repoPaths } from '../src/core/paths';
import { readTranscript, TranscriptRecorder } from '../src/core/transcript';
import type { RunRecord } from '../src/core/types';
import { makeRepo } from './helpers';

const now = new Date().toISOString();
const run = (repo: string, runId: string, packetId: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  runId, projectId: 'api', packetId, title: `Task ${packetId}`, agent: 'claude', sessionId: `s-${runId}`, worktree: path.join(`${repo}.wt`, packetId),
  branch: `mh/${packetId}`, baseBranch: 'main', status: 'done', source: 'user', priority: 40, gitDir: path.join(repo, '.git'), firstTurn: false,
  resumeAttempts: 0, createdAt: now, updatedAt: now, ...extra,
});

describe('history (WP-11)', () => {
  it('a merged, cleaned-up run the state has forgotten can still be listed and read in full', () => {
    const repo = makeRepo('api');
    // A run that happened, was merged and had its worktree removed…
    const gone = run(repo, 'old', '0001', { title: 'Add tracing', outcome: 'merged', worktreeRemoved: true });
    const rec = new TranscriptRecorder(repo, gone);
    rec.append({ t: 'text', role: 'user', text: 'Add tracing to the client.' });
    rec.append({ t: 'tool_call', id: 't', name: 'Edit', input: { file_path: 'client.ts' } });
    rec.append({ t: 'tool_result', id: 't', ok: true });
    rec.append({ t: 'text', role: 'assistant', text: 'Done: spans on every request.' });
    rec.append({ t: 'usage', costUsd: 0.12 });
    rec.updateMeta({ status: 'done', endedAt: '2026-12-01T10:00:00.000Z' });
    ensureDir(repoPaths.packets(repo));
    fs.writeFileSync(path.join(repoPaths.packets(repo), '0001-add-tracing.intent.md'), '---\nid: "0001"\n---\n\n# Add tracing\n\n## Goal\nx\n');
    fs.writeFileSync(
      path.join(repoPaths.packets(repo), '0001-add-tracing.result.md'),
      '---\nid: "0001"\nstatus: "partial"\nrun_id: "old"\n---\n\n# Add tracing\n\n## Summary\nSpans on the HTTP client; DB spans still to do.\n\n## Changes\n- client.ts\n',
    );

    // …and a run the state still knows, still open (not history yet), plus one cancelled.
    const open = run(repo, 'now', '0002', { status: 'idle' });
    const cancelled = run(repo, 'nope', '0003', { status: 'cancelled', outcome: 'discarded', updatedAt: '2026-12-02T10:00:00.000Z' });

    const history = listHistory(repo, 'api', [open, cancelled]);
    expect(history.map((h) => h.runId)).toEqual(['nope', 'old']); // newest first, open run left out
    const old = history[1];
    expect(old.title).toBe('Add tracing');
    expect(old.resultStatus).toBe('partial');
    expect(old.summary).toBe('Spans on the HTTP client; DB spans still to do.');
    expect(old.costUsd).toBeCloseTo(0.12);

    const rebuilt = historyRun(repo, 'api', 'old')!;
    expect(rebuilt).toMatchObject({ runId: 'old', packetId: '0001', title: 'Add tracing', status: 'done', worktreeRemoved: true, sessionId: 's-old' });
    expect(readTranscript(repo, 'old').map((e) => e.t)).toEqual(['text', 'tool_call', 'tool_result', 'text', 'usage']);
    expect(resultPacketOf(repo, rebuilt)).toMatch(/0001-add-tracing\.result\.md$/);
    expect(historyRun(repo, 'api', 'missing')).toBeUndefined();
  });

  it('ignores session folders without metadata', () => {
    const repo = makeRepo('api');
    ensureDir(repoPaths.session(repo, 'junk'));
    writeJsonAtomic(path.join(repoPaths.session(repo, 'junk'), 'other.json'), {});
    expect(listHistory(repo, 'api', [])).toEqual([]);
  });
});
