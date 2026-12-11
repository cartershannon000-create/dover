// Shared domain types. Nothing in src/core imports `vscode`, so it can be unit-tested in plain Node.

export type AgentKind = 'claude' | 'codex' | 'cursor' | 'copilot';
export const AGENT_KINDS: AgentKind[] = ['claude', 'codex', 'cursor', 'copilot'];

export type FinishMode = 'pr' | 'local';
export type PermissionProfile = 'auto' | 'ask';

export interface Project {
  id: string;
  name: string;
  repoPath: string;
  defaultAgent: AgentKind;
  finishMode: FinishMode;
  permissionProfile: PermissionProfile;
  issueLabel: string;
  addedAt: string;
}

/**
 * Run lifecycle (spec §4.4). `idle` = the last turn finished and the agent is waiting for the
 * next message; no process is alive and it does not count toward the concurrency cap.
 * `review` (local finish) and `pr_open` (PR finish) are the finish states of §4.9: the work is
 * committed and waiting on the user (merge/discard) or on GitHub (merge/close).
 */
export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'awaiting_approval'
  | 'idle'
  | 'review'
  | 'pr_open'
  | 'interactive'
  | 'interrupted'
  | 'stalled'
  | 'done'
  | 'failed'
  | 'cancelled';

export const ACTIVE_STATUSES: RunStatus[] = ['starting', 'running', 'awaiting_approval'];
export const TERMINAL_STATUSES: RunStatus[] = ['done', 'cancelled'];
/** No turn in flight: the agent can be messaged, finished, or opened in its terminal. */
export const BETWEEN_TURNS: RunStatus[] = ['idle', 'interrupted', 'stalled', 'failed', 'review', 'pr_open'];

/** How a run ended (§4.9). */
export type RunOutcome = 'merged' | 'pr_merged' | 'pr_closed' | 'discarded' | 'kept';

export type RunSource = 'user' | 'chat' | 'todo' | 'issue' | 'schedule';

export interface RunRecord {
  runId: string;
  projectId: string;
  packetId: string;
  title: string;
  agent: AgentKind;
  model?: string;
  sessionId?: string;
  worktree: string;
  branch: string;
  /** Branch the worktree was created from, and that a local finish merges into. */
  baseBranch?: string;
  status: RunStatus;
  source: RunSource;
  /** What it came from: a to-do id, an issue (`owner/repo#12`), a schedule id. */
  sourceRef?: string;
  /** Who wrote its intent packet: the user directly, or the Chief of Staff. */
  createdBy?: 'user' | 'cos';
  /** Higher runs first when several runs are queued (user > chat > issue > schedule). */
  priority: number;
  /** Shared .git dir; must stay writable for commits from the worktree. */
  gitDir: string;
  /** Prompt to send on the next launch; cleared once the turn starts. */
  pendingPrompt?: string;
  /** Prompt of the turn currently in flight; replayed if it dies before a session id exists. */
  inFlightPrompt?: string;
  /** True until the first turn has been launched (the handoff preamble is only sent then). */
  firstTurn: boolean;
  /** Consecutive interrupts without a completed turn (D9). */
  resumeAttempts: number;
  lastError?: string;
  prUrl?: string;
  outcome?: RunOutcome;
  /** Set once the worktree has been removed; the branch may still exist (see cleanupNote). */
  worktreeRemoved?: boolean;
  /** Why cleanup was skipped or partial, e.g. uncommitted changes kept the worktree. */
  cleanupNote?: string;
  /** A tool use waiting for the user's answer (the Approval Drawer, spec §4.6). */
  pendingApproval?: { id: string; tool: string; input: unknown; at: string };
  createdAt: string;
  updatedAt: string;
}

export type HarnessEventBody =
  | { t: 'session'; sessionId: string; model?: string; /** Slash commands the CLI offers in this session (Claude's init). */ commands?: string[] }
  | { t: 'text'; role: 'user' | 'assistant' | 'system'; text: string; /** Chief of Staff only: a turn it took by itself on task updates, not the user's words (D35). */ by?: 'updates' }
  /** The model's visible reasoning (Claude thinking blocks, Codex reasoning items), shown folded. */
  | { t: 'thinking'; text: string }
  | { t: 'tool_call'; id: string; name: string; input: unknown }
  | { t: 'tool_result'; id: string; ok: boolean; output?: string }
  | { t: 'approval_request'; id: string; tool: string; detail: string }
  | { t: 'usage'; inputTokens?: number; outputTokens?: number; costUsd?: number }
  | { t: 'turn_end'; reason: 'done' | 'error' | 'interrupted' }
  | { t: 'error'; message: string }
  | { t: 'stderr'; text: string }
  /**
   * Chief of Staff transcripts only (D34): one of its tasks moved on (finished a turn, needs
   * approval, is ready for review, failed, merged). `text` is the task's own words: its last reply.
   */
  | { t: 'update'; runId: string; project: string; packetId: string; title: string; status: RunStatus; text?: string; /** It answered a question the Chief of Staff passed on. */ answer?: boolean }
  /** Any line the parser did not understand. Kept so nothing is lost when a CLI changes format (R1). */
  | { t: 'raw'; line: string };

export type HarnessEvent = HarnessEventBody & { ts: string; seq: number };

export const PRIORITY: Record<RunSource, number> = { user: 40, chat: 30, todo: 30, issue: 20, schedule: 10 };

export function nowIso(): string {
  return new Date().toISOString();
}
