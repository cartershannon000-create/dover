import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import { parseCron, nextRun } from './cron';
import { fileStamp, readJsonEdited, writeJsonAtomic } from './fsutil';
import { HarnessPaths } from './paths';
import { AgentKind, nowIso } from './types';

// Schedules (spec §4.12, US-15): `schedules.json` entries that start a run on a cron while
// Meta-Harness is running. A schedule that came due while it wasn't fires once, not once per
// missed slot. Until the Chief of Staff lands (WP-08), a schedule starts its run directly.

export interface Schedule {
  id: string;
  projectId: string;
  /** Title of the runs it starts. */
  title: string;
  /** What the agent is asked to do each time. */
  intent: string;
  cron: string;
  agent?: AgentKind;
  model?: string;
  enabled: boolean;
  createdAt: string;
  /** When it last fired (or was started by hand). */
  lastRun?: string;
  /** Run started the last time. */
  lastRunId?: string;
}

export type ScheduleInput = Pick<Schedule, 'projectId' | 'title' | 'intent' | 'cron'> & Partial<Pick<Schedule, 'agent' | 'model' | 'enabled'>>;
export type SchedulePatch = Partial<Pick<Schedule, 'title' | 'intent' | 'cron' | 'agent' | 'model' | 'enabled' | 'projectId'>>;

interface SchedulesFile {
  version: 1;
  schedules: Schedule[];
}

export class ScheduleStore extends EventEmitter {
  private items: Schedule[] = [];
  private stamp = '';

  constructor(private readonly paths: HarnessPaths) {
    super();
    this.reload();
  }

  get file(): string {
    return this.paths.schedulesFile;
  }

  reload(): void {
    const stamp = fileStamp(this.file);
    const data = readJsonEdited<SchedulesFile>(this.file, { version: 1, schedules: [] });
    if (!data || !Array.isArray(data.schedules)) return;
    this.items = data.schedules;
    this.stamp = stamp;
    this.emit('change');
  }

  reloadIfChanged(): boolean {
    if (fileStamp(this.file) === this.stamp) return false;
    const before = this.stamp;
    this.reload();
    return this.stamp !== before;
  }

  list(): Schedule[] {
    return [...this.items];
  }

  get(id: string): Schedule | undefined {
    return this.items.find((s) => s.id === id);
  }

  add(input: ScheduleInput): Schedule {
    const s: Schedule = {
      id: randomUUID(),
      projectId: input.projectId,
      title: input.title.trim(),
      intent: input.intent.trim(),
      cron: parseCron(input.cron).source,
      enabled: input.enabled ?? true,
      createdAt: nowIso(),
    };
    if (input.agent) s.agent = input.agent;
    if (input.model) s.model = input.model;
    validate(s);
    this.items.push(s);
    this.save();
    return s;
  }

  update(id: string, patch: SchedulePatch): Schedule {
    const s = this.get(id);
    if (!s) throw new Error('That schedule no longer exists.');
    const next = { ...s, ...patch };
    if (patch.cron !== undefined) next.cron = parseCron(patch.cron).source;
    if (patch.title !== undefined) next.title = patch.title.trim();
    if (patch.intent !== undefined) next.intent = patch.intent.trim();
    if (patch.agent === undefined && 'agent' in patch) delete next.agent;
    if (!patch.model && 'model' in patch) delete next.model;
    validate(next);
    // Turning a schedule back on doesn't fire for the time it was off.
    if (patch.enabled && !s.enabled) next.lastRun = nowIso();
    Object.assign(s, next);
    this.save();
    return s;
  }

  remove(id: string): void {
    this.items = this.items.filter((s) => s.id !== id);
    this.save();
  }

  /** When this schedule fires next (after its last run, or its creation). */
  next(s: Schedule): Date | undefined {
    try {
      return nextRun(parseCron(s.cron), Date.parse(s.lastRun ?? s.createdAt));
    } catch {
      return undefined;
    }
  }

  /** Enabled schedules whose next time has come. Each fires once even if several slots were missed. */
  due(now = Date.now()): Schedule[] {
    return this.items.filter((s) => {
      if (!s.enabled) return false;
      const n = this.next(s);
      return !!n && n.getTime() <= now;
    });
  }

  markRun(id: string, runId?: string, at = nowIso()): void {
    const s = this.get(id);
    if (!s) return;
    s.lastRun = at;
    if (runId) s.lastRunId = runId;
    this.save();
  }

  private save(): void {
    writeJsonAtomic(this.file, { version: 1, schedules: this.items } satisfies SchedulesFile);
    this.stamp = fileStamp(this.file);
    this.emit('saved');
    this.emit('change');
  }
}

function validate(s: Schedule): void {
  if (!s.projectId) throw new Error('Pick the project this schedule works on.');
  if (!s.title) throw new Error('Give the schedule a title.');
  if (!s.intent) throw new Error('Say what the agent should do each time.');
}
