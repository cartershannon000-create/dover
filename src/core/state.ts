import { EventEmitter } from 'events';
import { appendJsonl, readJson, writeJsonAtomic } from './fsutil';
import { HarnessPaths } from './paths';
import { RunRecord, nowIso } from './types';

interface StateFile {
  version: 1;
  paused: boolean;
  runs: RunRecord[];
  /** GitHub issues already sent to the Chief of Staff, per project (`owner/repo#12`; spec §4.12). */
  issuesSeen?: Record<string, string[]>;
}

/** Supervisor state in ~/MetaHarness/state.json, written atomically on every change (spec §4.4). */
export class StateStore extends EventEmitter {
  private data: StateFile;

  constructor(private readonly paths: HarnessPaths) {
    super();
    this.data = this.read();
  }

  private read(): StateFile {
    const d = readJson<StateFile>(this.paths.stateFile, { version: 1, paused: false, runs: [] });
    d.runs ??= [];
    d.paused ??= false;
    return d;
  }

  /** Re-read from disk (used by read-only windows that don't own the supervisor). */
  reload(): void {
    this.data = this.read();
    this.emit('change');
  }

  get paused(): boolean {
    return this.data.paused;
  }

  set paused(v: boolean) {
    this.data.paused = v;
    this.save();
  }

  runs(): RunRecord[] {
    return this.data.runs;
  }

  get(runId: string): RunRecord | undefined {
    return this.data.runs.find((r) => r.runId === runId);
  }

  upsert(run: RunRecord): void {
    run.updatedAt = nowIso();
    const i = this.data.runs.findIndex((r) => r.runId === run.runId);
    if (i >= 0) this.data.runs[i] = run;
    else this.data.runs.push(run);
    this.save();
  }

  patch(runId: string, patch: Partial<RunRecord>): RunRecord {
    const run = this.get(runId);
    if (!run) throw new Error(`Unknown run ${runId}`);
    Object.assign(run, patch);
    this.upsert(run);
    return run;
  }

  issuesSeen(projectId: string): string[] {
    return this.data.issuesSeen?.[projectId] ?? [];
  }

  markIssuesSeen(projectId: string, refs: string[]): void {
    const all = (this.data.issuesSeen ??= {});
    all[projectId] = [...new Set([...(all[projectId] ?? []), ...refs])];
    this.save();
  }

  private save(): void {
    writeJsonAtomic(this.paths.stateFile, this.data);
    this.emit('change');
  }
}

/** Append-only audit trail of every dispatch decision (D2). */
export class AuditLog {
  constructor(private readonly paths: HarnessPaths) {}
  write(kind: string, data: Record<string, unknown>): void {
    appendJsonl(this.paths.auditFile, { ts: nowIso(), kind, ...data });
  }
}
