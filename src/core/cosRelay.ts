import { BETWEEN_TURNS, HarnessEventBody, RunRecord, RunStatus, TERMINAL_STATUSES } from './types';
import { stepWords } from './stepWords';

// The Chief of Staff's line to its tasks (D34). Each task works in its own agent session; the
// Chief of Staff never loads their transcripts. Instead this relay watches its tasks and:
// - posts an update into its thread when a task moves on (finished a turn, needs approval, ready
//   for review, failed, merged), carrying the task's last reply in its own words;
// - keeps a one-line note of each for the Chief of Staff's next prompt (compact context);
// - lets the Chief of Staff ask a task something and wait for the reply (`ask_task`).

export type TaskUpdate = Extract<HarnessEventBody, { t: 'update' }>;

/** Statuses worth telling the user and the Chief of Staff about. */
const WORTH: RunStatus[] = ['idle', 'awaiting_approval', 'review', 'pr_open', 'failed', 'stalled', 'done'];

const STATUS_WORDS: Partial<Record<RunStatus, string>> = {
  idle: 'finished its turn',
  awaiting_approval: 'needs your approval',
  review: 'is ready for review',
  pr_open: 'opened a pull request',
  failed: 'failed',
  stalled: 'stalled',
  done: 'is done',
};
export const updateWords = (s: RunStatus) => STATUS_WORDS[s] ?? s;

export interface RelayDeps {
  runs(): RunRecord[];
  projectName(projectId: string): string;
  /** Post an update to the Chief of Staff; `forCos: false` = the user sees it, but it's already in the Chief of Staff's context. */
  note(u: TaskUpdate, forCos: boolean): void;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** One line for the Chief of Staff's next prompt. */
export function updateLine(u: TaskUpdate): string {
  const head = `${u.project}/${u.packetId} "${u.title}" (run ${u.runId}) ${updateWords(u.status)}`;
  return u.text ? `${head}: ${clip(u.text.replace(/\s+/g, ' ').trim(), 400)}` : head;
}

/** A question passed to a task: answered when its next turn ends. */
interface Asked {
  sawTurn: boolean;
  /** Set while the Chief of Staff's ask_task call is still waiting for the reply. */
  resolve?: (answer: string | undefined) => void;
  timer?: NodeJS.Timeout;
}

export class CosRelay {
  private status = new Map<string, RunStatus>();
  /** Assistant text since the turn's last tool call: what the task said to finish the turn. */
  private reply = new Map<string, string>();
  private step = new Map<string, string>();
  private asked = new Map<string, Asked>();

  constructor(private readonly deps: RelayDeps) {
    // What is true now isn't news: only later changes are told.
    for (const r of this.mine()) this.status.set(r.runId, r.status);
  }

  private mine(): RunRecord[] {
    return this.deps.runs().filter((r) => r.createdBy === 'cos' || r.source === 'chat');
  }

  /** The task's latest reply and current step. */
  peek(runId: string): { reply?: string; step?: string } {
    return { reply: this.reply.get(runId), step: this.step.get(runId) };
  }

  onEvent(runId: string, ev: HarnessEventBody): void {
    if (ev.t === 'text' && ev.role === 'user') {
      this.reply.delete(runId);
      this.step.delete(runId);
    } else if (ev.t === 'tool_call') {
      this.reply.delete(runId);
      this.step.set(runId, stepWords(ev.name, ev.input).text);
    } else if (ev.t === 'text' && ev.role === 'assistant' && ev.text.trim()) {
      const prev = this.reply.get(runId);
      this.reply.set(runId, prev ? `${prev}\n\n${ev.text}` : ev.text);
    }
  }

  onChange(): void {
    for (const r of this.mine()) {
      const prev = this.status.get(r.runId);
      if (prev === r.status) continue;
      this.status.set(r.runId, r.status);
      const q = this.asked.get(r.runId);
      const between = BETWEEN_TURNS.includes(r.status) || TERMINAL_STATUSES.includes(r.status);
      if (q && !between) q.sawTurn = true;
      const answered = !!q && q.sawTurn && between;
      // The reply goes back as ask_task's result if the call is still waiting: then the Chief of
      // Staff has it already, and the update is only for the user.
      const returned = answered && !!q.resolve;
      if (answered) {
        if (q.timer) clearTimeout(q.timer);
        this.asked.delete(r.runId);
        q.resolve?.(this.reply.get(r.runId));
      }
      if (prev === undefined && !answered) continue; // a new task: dispatch already said so
      if (!WORTH.includes(r.status)) continue;
      const text = r.status === 'failed' || r.status === 'stalled' ? (r.lastError ?? this.reply.get(r.runId)) : this.reply.get(r.runId);
      this.deps.note(
        {
          t: 'update',
          runId: r.runId,
          project: this.deps.projectName(r.projectId),
          packetId: r.packetId,
          title: r.title,
          status: r.status,
          ...(text ? { text: clip(text.trim(), 6000) } : {}),
          ...(answered ? { answer: true } : {}),
        },
        !returned,
      );
    }
  }

  /**
   * Wait for the task's next turn to end. Resolves with what it said, or undefined when it takes
   * longer than `ms` (its answer then arrives as an update instead).
   */
  waitForTurn(runId: string, ms: number): Promise<string | undefined> {
    const old = this.asked.get(runId);
    if (old?.timer) clearTimeout(old.timer);
    old?.resolve?.(undefined);
    return new Promise((resolve) => {
      const q: Asked = { sawTurn: false, resolve };
      q.timer = setTimeout(() => {
        // Too slow: stop waiting, but still mark the reply as an answer when it comes.
        q.resolve = undefined;
        q.timer = undefined;
        resolve(undefined);
      }, ms);
      this.asked.set(runId, q);
    });
  }
}
