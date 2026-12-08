import * as fs from 'fs';
import * as path from 'path';
import { appendJsonl, ensureDir, readJson, readJsonl, writeJsonAtomic } from './fsutil';
import { repoPaths } from './paths';
import { HarnessEvent, HarnessEventBody, RunRecord, nowIso } from './types';

export interface SessionMeta {
  runId: string;
  projectId: string;
  packetId: string;
  agent: string;
  model?: string;
  sessionId?: string;
  worktree: string;
  branch: string;
  status: string;
  startedAt: string;
  endedAt?: string;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}

/**
 * The harness's own copy of every session (spec §4.10): HarnessEvents appended live to
 * <repo>/.metaharness/sessions/<runId>/transcript.jsonl, so a crash loses at most one line.
 */
export class TranscriptRecorder {
  private seq: number;
  private readonly file: string;
  private readonly metaFile: string;

  constructor(private readonly repo: string, private readonly run: RunRecord) {
    this.file = repoPaths.transcript(repo, run.runId);
    this.metaFile = repoPaths.sessionMeta(repo, run.runId);
    ensureDir(path.dirname(this.file));
    const existing = readJsonl<HarnessEvent>(this.file);
    this.seq = existing.length ? existing[existing.length - 1].seq + 1 : 0;
    if (!fs.existsSync(this.metaFile)) {
      writeJsonAtomic(this.metaFile, {
        runId: run.runId,
        projectId: run.projectId,
        packetId: run.packetId,
        agent: run.agent,
        model: run.model,
        sessionId: run.sessionId,
        worktree: run.worktree,
        branch: run.branch,
        status: run.status,
        startedAt: nowIso(),
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      } satisfies SessionMeta);
    }
  }

  append(body: HarnessEventBody): HarnessEvent {
    const ev = { ...body, ts: nowIso(), seq: this.seq++ } as HarnessEvent;
    appendJsonl(this.file, ev);
    if (body.t === 'usage') {
      const meta = this.meta();
      meta.usage.inputTokens += body.inputTokens ?? 0;
      meta.usage.outputTokens += body.outputTokens ?? 0;
      meta.usage.costUsd += body.costUsd ?? 0;
      writeJsonAtomic(this.metaFile, meta);
    }
    return ev;
  }

  updateMeta(patch: Partial<SessionMeta>): void {
    writeJsonAtomic(this.metaFile, { ...this.meta(), ...patch });
  }

  /** Copy the CLI's own session file into native/ (kept alongside for audits, US-21). */
  copyNative(nativeFile: string | undefined): string | undefined {
    if (!nativeFile || !fs.existsSync(nativeFile)) return undefined;
    const dest = path.join(repoPaths.session(this.repo, this.run.runId), 'native', path.basename(nativeFile));
    ensureDir(path.dirname(dest));
    fs.copyFileSync(nativeFile, dest);
    return dest;
  }

  private meta(): SessionMeta {
    return readJson<SessionMeta>(this.metaFile, {} as SessionMeta);
  }
}

export function readTranscript(repo: string, runId: string): HarnessEvent[] {
  return readJsonl<HarnessEvent>(repoPaths.transcript(repo, runId));
}
