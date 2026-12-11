import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { AdapterRegistry } from '../adapters';
import { AgentRun, StartOpts } from '../adapters/types';
import {
  BranchSummary,
  GhRunner,
  PrInfo,
  branchExists,
  cleanupRun,
  findPr,
  hasUnpushed,
  hasUpstream,
  lastPrUrl,
  mergeIntoBase,
  realGh,
  summarizeBranch,
  viewPr,
} from './finish';
import { addWorktree, defaultBranch, gitCommonDir } from './git';
import { IntentBody, IntentFrontmatter, findPacket, nextPacketId, packetFile, packetSlug, parseFrontmatter, writeIntent } from './packets';
import { HarnessPaths, repoPaths, worktreePath } from './paths';
import { ProjectRegistry } from './registry';
import { AuditLog, StateStore } from './state';
import { TranscriptRecorder, readTranscript } from './transcript';
import { ACTIVE_STATUSES, AgentKind, BETWEEN_TURNS, FinishMode, HarnessEvent, PRIORITY, Project, RunOutcome, RunRecord, RunSource, RunStatus, nowIso } from './types';

export const RESUME_PROMPT =
  'You were interrupted by an editor restart. Check the worktree state (git status, last commit) and continue the task.';

export interface SupervisorSettings {
  maxRunning: number;
  maxPerProject: number;
  maxResumeAttempts: number;
}

export interface SupervisorDeps {
  paths: HarnessPaths;
  registry: ProjectRegistry;
  state: StateStore;
  audit: AuditLog;
  adapters: AdapterRegistry;
  settings: () => SupervisorSettings;
  log?: (msg: string) => void;
  /** GitHub CLI runner for PR finish (§4.9); defaults to the real `gh`. */
  gh?: GhRunner;
  /**
   * Meta-Harness's tools for one run: an MCP config for its own endpoint, which offers the user's
   * Reminders (add_reminder and friends) and, in "ask" projects, the permission-prompt tool that
   * routes prompts here (§4.6). `bridge` is the same server over stdio, for Codex; `scopedBridge`
   * the same again for Cursor, whose config file sits where the agent can edit it (D36).
   */
  runTools?: (runId: string) => { configFile: string; tool: string; bridge?: StartOpts['mcpBridge']; scopedBridge?: StartOpts['scopedBridge'] } | undefined;
}

export type ApprovalDecision = 'once' | 'session' | 'deny';
/** What the CLI's permission-prompt tool answers (Claude Code's contract). */
export type ApprovalAnswer = { behavior: 'allow'; updatedInput: unknown } | { behavior: 'deny'; message: string };

/** What the Finish button found (§4.9); the UI decides what to offer from it. */
export interface FinishCheck {
  mode: FinishMode;
  summary: BranchSummary;
  pr?: PrInfo;
  /** Why the PR lookup failed (gh missing, not logged in, …). */
  prError?: string;
}

export interface CreatePacketInput {
  projectId: string;
  title: string;
  body: IntentBody;
  agent?: AgentKind;
  model?: string;
  dependsOn?: string[];
  source?: RunSource;
  sourceRef?: string;
  createdBy?: 'user' | 'cos';
}

export interface CreateRunInput {
  projectId: string;
  title: string;
  prompt: string;
  agent?: AgentKind;
  model?: string;
  source?: RunSource;
  createdBy?: 'user' | 'cos';
  sourceRef?: string;
}

export class ReadOnlyError extends Error {
  constructor() {
    super('Another VS Code window owns the Meta-Harness supervisor. Use that window to control agents.');
  }
}

/**
 * Owns every agent process (spec §4.4). Events:
 *  - 'event' (runId, HarnessEvent): a transcript event was recorded
 *  - 'change': run state changed (re-emitted from StateStore)
 *  - 'ended' (RunRecord): a run finished, failed or was cancelled, or its terminal session
 *    closed; the summarizer writes its result packet (spec §4.11)
 */
export class Supervisor extends EventEmitter {
  private live = new Map<string, AgentRun>();
  private recorders = new Map<string, TranscriptRecorder>();
  /** Runs killed on purpose, and what status they should land in. */
  private userStopped = new Map<string, 'idle' | 'cancelled'>();
  private shuttingDown = false;
  /** Runs with a finish action (merge, discard, PR check) in progress. */
  private busy = new Set<string>();
  private prTimer: NodeJS.Timeout | undefined;
  /** Permission prompts waiting for the user, by approval id. */
  private approvals = new Map<string, { runId: string; input: unknown; resolve: (a: ApprovalAnswer) => void }>();
  /** Tools the user allowed for the rest of a run ("Allow for session"). */
  private allowedForRun = new Map<string, Set<string>>();

  constructor(private readonly deps: SupervisorDeps, readonly readOnly = false) {
    super();
    deps.state.on('change', () => this.emit('change'));
  }

  private assertOwner(): void {
    if (this.readOnly) throw new ReadOnlyError();
  }

  runs(projectId?: string): RunRecord[] {
    return this.deps.state.runs().filter((r) => !projectId || r.projectId === projectId);
  }

  get(runId: string): RunRecord | undefined {
    return this.deps.state.get(runId);
  }

  project(run: RunRecord): Project {
    const p = this.deps.registry.get(run.projectId);
    if (!p) throw new Error(`Project ${run.projectId} is no longer registered`);
    return p;
  }

  activeCount(projectId?: string): number {
    return this.runs(projectId).filter((r) => ACTIVE_STATUSES.includes(r.status)).length;
  }

  get paused(): boolean {
    return this.deps.state.paused;
  }

  isLive(runId: string): boolean {
    return this.live.has(runId);
  }

  // ---------------------------------------------------------------- commands

  /** Create packet + worktree, queue the first turn (US-3). Worktree-only is enforced here (D6). */
  async createRun(input: CreateRunInput): Promise<RunRecord> {
    this.assertOwner();
    const { project, fm, slug } = this.preparePacket(input.projectId, input.title, input.agent, input.model, input.source, input.sourceRef, input.createdBy);
    writeIntent(project.repoPath, slug, fm, { goal: input.prompt });
    return this.startPacket(project, fm, input.prompt, input.source ?? 'user', input.createdBy ?? 'user');
  }

  /**
   * Write an intent packet without starting anything (the Chief of Staff's create_packet,
   * spec §4.7). `dispatchPacket` starts it later.
   */
  createPacket(input: CreatePacketInput): { projectId: string; packetId: string; file: string } {
    this.assertOwner();
    const { project, fm, slug } = this.preparePacket(input.projectId, input.title, input.agent, input.model, input.source ?? 'chat', input.sourceRef, input.createdBy ?? 'cos');
    fm.depends_on = input.dependsOn ?? [];
    const file = writeIntent(project.repoPath, slug, fm, input.body);
    this.deps.audit.write('packet', { project: project.id, packetId: fm.id, title: fm.title, by: fm.created_by });
    return { projectId: project.id, packetId: fm.id, file };
  }

  /** Start the run for an intent packet that was written earlier. The packet body is the first prompt. */
  async dispatchPacket(projectId: string, packetId: string): Promise<RunRecord> {
    this.assertOwner();
    const project = this.deps.registry.get(projectId);
    if (!project) throw new Error(`Unknown project ${projectId}`);
    const existing = this.runs(projectId).find((r) => r.packetId === packetId);
    if (existing) throw new Error(`Packet ${packetId} was already dispatched as run ${existing.runId} (${existing.status}).`);
    const file = findPacket(project.repoPath, packetId, 'intent');
    if (!file) throw new Error(`No intent packet ${packetId} in ${project.name}.`);
    const text = fs.readFileSync(file, 'utf8');
    const fm = parseFrontmatter(text) as unknown as IntentFrontmatter;
    const prompt = text.replace(/^---[\s\S]*?---\s*/, '').trim();
    return this.startPacket(project, { ...fm, id: packetId }, prompt, fm.source ?? 'chat', fm.created_by ?? 'cos');
  }

  private preparePacket(projectId: string, title: string, agentIn?: AgentKind, model?: string, source?: RunSource, sourceRef?: string, createdBy?: 'user' | 'cos') {
    const project = this.deps.registry.get(projectId);
    if (!project) throw new Error(`Unknown project ${projectId}`);
    const agent = agentIn ?? project.defaultAgent;
    const adapter = this.deps.adapters[agent];
    if (!adapter?.capabilities.verified) throw new Error(`${adapter?.label ?? agent} adapter isn't verified yet (milestone M2).`);
    const repo = project.repoPath;
    const packetId = nextPacketId(repo);
    const slug = packetSlug(title);
    const fm: IntentFrontmatter = {
      id: packetId,
      project: project.id,
      title,
      agent,
      model: model ?? null,
      source: source ?? 'user',
      source_ref: sourceRef ?? null,
      branch: `mh/${packetId}-${slug}`,
      worktree: worktreePath(repo, packetId, slug),
      finish_mode: project.finishMode,
      depends_on: [],
      created: nowIso(),
      created_by: createdBy ?? 'user',
    };
    return { project, fm, slug };
  }

  /** Create the packet's worktree and queue its run (D6: every run gets a harness-made worktree). */
  private async startPacket(project: Project, fm: IntentFrontmatter, prompt: string, source: RunSource, createdBy: 'user' | 'cos'): Promise<RunRecord> {
    const repo = project.repoPath;
    const { baseBranch } = await addWorktree({ repo, worktree: fm.worktree, branch: fm.branch });
    const gitDir = await gitCommonDir(repo);
    const run: RunRecord = {
      runId: randomUUID(),
      projectId: project.id,
      packetId: fm.id,
      title: fm.title,
      agent: fm.agent,
      model: fm.model ?? undefined,
      worktree: fm.worktree,
      branch: fm.branch,
      baseBranch,
      gitDir,
      status: 'queued',
      source,
      sourceRef: fm.source_ref ?? undefined,
      createdBy,
      priority: PRIORITY[source] ?? PRIORITY.user,
      pendingPrompt: prompt,
      firstTurn: true,
      resumeAttempts: 0,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.deps.state.upsert(run);
    this.record(run.runId, { t: 'text', role: 'user', text: prompt });
    this.deps.audit.write('dispatch', { runId: run.runId, project: project.id, packetId: fm.id, agent: fm.agent, branch: fm.branch, source, by: createdBy });
    this.pump();
    return run;
  }

  /** Queue the next user message for an agent that is between turns; `model` switches its model from this turn on ('' = the CLI's default). */
  send(runId: string, text: string, model?: string): void {
    this.assertOwner();
    const run = this.mustGet(runId);
    if (!BETWEEN_TURNS.includes(run.status)) {
      throw new Error(`Agent is ${run.status}; wait for the current turn to finish or stop it first.`);
    }
    if (run.worktreeRemoved) throw new Error('This run’s worktree has been removed, so the agent can’t continue it.');
    this.record(runId, { t: 'text', role: 'user', text });
    this.deps.state.patch(runId, { status: 'queued', pendingPrompt: text, lastError: undefined, ...(model !== undefined ? { model: model || undefined } : {}) });
    this.pump();
  }

  resume(runId: string): void {
    this.send(runId, RESUME_PROMPT);
  }

  /** Stop the current turn; the agent goes back to idle and can be messaged again. */
  interrupt(runId: string): void {
    this.assertOwner();
    const live = this.live.get(runId);
    if (live) {
      this.userStopped.set(runId, 'idle');
      live.kill();
    } else if (this.get(runId)?.status === 'queued') {
      this.deps.state.patch(runId, { status: 'idle', pendingPrompt: undefined });
    }
  }

  cancel(runId: string): void {
    this.assertOwner();
    const live = this.live.get(runId);
    this.deps.audit.write('cancel', { runId });
    if (live) {
      this.userStopped.set(runId, 'cancelled');
      live.kill();
    } else {
      this.emit('ended', this.deps.state.patch(runId, { status: 'cancelled', pendingPrompt: undefined }));
    }
  }

  // ---------------------------------------------------------------- finishing (§4.9, D12)

  /** Commits, changed files and worktree state of the run's branch against its base. */
  async branchSummary(runId: string): Promise<BranchSummary> {
    const run = this.mustGet(runId);
    const repo = this.project(run).repoPath;
    return summarizeBranch(repo, run.worktree, run.branch, run.baseBranch ?? (await defaultBranch(repo)));
  }

  /**
   * First step of the Finish button: gather what the UI needs to decide (dirty worktree, commits,
   * the PR for PR-mode projects). Changes nothing.
   */
  async prepareFinish(runId: string): Promise<FinishCheck> {
    this.assertOwner();
    const run = this.mustGet(runId);
    this.assertBetweenTurns(run);
    const project = this.project(run);
    const summary = await this.branchSummary(runId);
    if (project.finishMode === 'local') return { mode: 'local', summary };
    try {
      return { mode: 'pr', summary, pr: await this.lookupPr(run) };
    } catch (err) {
      return { mode: 'pr', summary, prError: (err as Error).message };
    }
  }

  /** Local finish: the branch is committed and waits for Diff Review → Merge or Discard. */
  async markReview(runId: string): Promise<BranchSummary> {
    this.assertOwner();
    const run = this.mustGet(runId);
    this.assertBetweenTurns(run);
    const s = await this.branchSummary(runId);
    if (s.dirty) throw new Error('The worktree has uncommitted changes. Ask the agent to commit them first.');
    if (!s.ahead) throw new Error(`No commits on ${run.branch} yet, so there is nothing to review.`);
    this.deps.state.patch(runId, { status: 'review' });
    this.record(runId, {
      t: 'text',
      role: 'system',
      text: `Ready for review: ${plural(s.ahead, 'commit')}, ${plural(s.files.length, 'file')} changed against ${s.baseBranch}.`,
    });
    this.deps.audit.write('review', { runId, ahead: s.ahead, files: s.files.length });
    return s;
  }

  /** PR finish: record the PR and watch it until it merges or closes. */
  async markPrOpen(runId: string, pr: PrInfo): Promise<void> {
    this.assertOwner();
    const run = this.mustGet(runId);
    this.assertBetweenTurns(run);
    if (pr.state !== 'OPEN') {
      await this.exclusive(runId, () => this.settlePr(run, pr));
      return;
    }
    this.deps.state.patch(runId, { status: 'pr_open', prUrl: pr.url });
    this.record(runId, { t: 'text', role: 'system', text: `Watching PR #${pr.number}: ${pr.url}. The worktree is removed when it merges or closes.` });
    this.deps.audit.write('pr_open', { runId, pr: pr.url });
  }

  /** Done without merging (e.g. the work landed some other way). The worktree and branch stay. */
  markDone(runId: string): void {
    this.assertOwner();
    const run = this.mustGet(runId);
    this.assertBetweenTurns(run);
    this.end(runId, 'done', 'kept');
    this.record(runId, { t: 'text', role: 'system', text: `Marked done. Branch ${run.branch} and its worktree were kept.` });
  }

  /**
   * Merge into the base branch in the main checkout, then remove the worktree and branch.
   * Runs only on the user's explicit request (D6). A conflict aborts and leaves the run in review.
   */
  async merge(runId: string): Promise<{ sha: string; note?: string }> {
    this.assertOwner();
    return this.exclusive(runId, async () => {
      const run = this.mustGet(runId);
      this.assertBetweenTurns(run);
      const repo = this.project(run).repoPath;
      const s = await this.branchSummary(runId);
      if (s.dirty) throw new Error('The worktree has uncommitted changes. Ask the agent to commit them first.');
      if (!s.ahead) throw new Error(`No commits on ${run.branch}, so there is nothing to merge.`);
      const sha = await mergeIntoBase(repo, run.branch, s.baseBranch, `Merge ${run.branch}: ${run.title}\n\nMeta-Harness packet ${run.packetId}, run ${run.runId}.`);
      const note = await this.removeWorktree(run, 'safe');
      this.end(runId, 'done', 'merged', note);
      this.record(runId, {
        t: 'text',
        role: 'system',
        text: `Merged ${plural(s.ahead, 'commit')} into ${s.baseBranch} (${sha.slice(0, 8)}) in the main checkout. Not pushed.${note ? ` ${note}` : ' Worktree and branch removed.'}`,
      });
      this.deps.audit.write('merge', { runId, sha, base: s.baseBranch, branch: run.branch });
      return { sha, note };
    });
  }

  /**
   * Throw the work away: remove the worktree and force-delete the branch. Refuses while a turn is
   * running, and when the worktree has uncommitted changes (never discarded silently, §4.9).
   */
  async discard(runId: string): Promise<void> {
    this.assertOwner();
    return this.exclusive(runId, async () => {
      const run = this.mustGet(runId);
      if (this.live.has(runId) || ACTIVE_STATUSES.includes(run.status) || run.status === 'interactive' || run.status === 'queued') {
        throw new Error('Stop or cancel the agent before discarding its work.');
      }
      const note = await this.removeWorktree(run, 'force', true);
      this.end(runId, run.status === 'done' ? 'done' : 'cancelled', run.status === 'done' ? run.outcome ?? 'kept' : 'discarded', note);
      this.record(runId, { t: 'text', role: 'system', text: `Discarded: worktree and branch ${run.branch} removed.${note ? ` ${note}` : ''}` });
      this.deps.audit.write('discard', { runId, branch: run.branch });
    });
  }

  /** For finished runs whose worktree is still on disk: remove it, keeping unmerged branches. */
  async cleanup(runId: string): Promise<string | undefined> {
    this.assertOwner();
    return this.exclusive(runId, async () => {
      const run = this.mustGet(runId);
      if (run.status !== 'done' && run.status !== 'cancelled') throw new Error('Finish or cancel the run before removing its worktree.');
      const note = await this.removeWorktree(run, 'safe', true);
      this.deps.state.patch(runId, { worktreeRemoved: true, cleanupNote: note });
      this.deps.audit.write('cleanup', { runId, note });
      return note;
    });
  }

  /** Check one run's PR now; settles the run if it merged or closed. */
  async checkPr(runId: string): Promise<PrInfo | undefined> {
    this.assertOwner();
    return this.exclusive(runId, async () => {
      const run = this.mustGet(runId);
      const pr = await this.lookupPr(run);
      if (!pr) return undefined;
      if (pr.url !== run.prUrl) this.deps.state.patch(runId, { prUrl: pr.url });
      if (pr.state !== 'OPEN' && run.status === 'pr_open') await this.settlePr(this.mustGet(runId), pr);
      return pr;
    });
  }

  /** Poll every open PR (§4.9: every 10 minutes from the owner window). */
  async pollPrs(): Promise<void> {
    if (this.readOnly || this.shuttingDown) return;
    for (const run of this.runs().filter((r) => r.status === 'pr_open')) {
      try {
        await this.checkPr(run.runId);
      } catch (err) {
        this.deps.log?.(`PR check failed for ${run.runId}: ${(err as Error).message}`);
      }
    }
  }

  startPrPolling(intervalMs: number): void {
    if (this.readOnly) return;
    if (this.prTimer) clearInterval(this.prTimer);
    this.prTimer = setInterval(() => void this.pollPrs(), intervalMs);
    void this.pollPrs();
  }

  /**
   * After a PR-mode turn ends: if the agent opened (or already had) a PR, move to pr_open so
   * polling starts. Uses the URL from the agent's message first, then `gh pr list` once the
   * branch has been pushed. Failures are silent; the Finish button reports them.
   */
  private async detectPr(runId: string, turnText: string): Promise<void> {
    const run = this.get(runId);
    if (!run || this.readOnly) return;
    let project: Project;
    try {
      project = this.project(run);
    } catch {
      return;
    }
    if (project.finishMode !== 'pr') return;
    try {
      let pr: PrInfo | undefined;
      if (run.prUrl) pr = { url: run.prUrl, number: prNumber(run.prUrl), state: 'OPEN' };
      else {
        const url = lastPrUrl(turnText);
        // gh unavailable: trust the URL the agent reported; polling will report gh errors later.
        if (url) pr = await viewPr(this.ghRunner, project.repoPath, url).catch((): PrInfo => ({ url, number: prNumber(url), state: 'OPEN' }));
        else if (await hasUpstream(project.repoPath, run.branch)) pr = await findPr(this.ghRunner, project.repoPath, run.branch);
      }
      if (!pr || pr.state !== 'OPEN' || this.get(runId)?.status !== 'idle') return;
      await this.markPrOpen(runId, pr);
    } catch (err) {
      this.deps.log?.(`PR detection skipped for ${runId}: ${(err as Error).message}`);
    }
  }

  private get ghRunner(): GhRunner {
    return this.deps.gh ?? realGh;
  }

  /** The run's PR: the recorded URL, else a URL in the agent's messages, else `gh pr list --head`. */
  private async lookupPr(run: RunRecord): Promise<PrInfo | undefined> {
    const repo = this.project(run).repoPath;
    const url = run.prUrl ?? this.prUrlFromTranscript(run);
    if (url) return viewPr(this.ghRunner, repo, url);
    return findPr(this.ghRunner, repo, run.branch);
  }

  private prUrlFromTranscript(run: RunRecord): string | undefined {
    try {
      const texts = readTranscriptTexts(this.project(run).repoPath, run.runId);
      return lastPrUrl(texts);
    } catch {
      return undefined;
    }
  }

  /** A watched PR merged or closed: clean up and end the run. */
  private async settlePr(run: RunRecord, pr: PrInfo): Promise<void> {
    const merged = pr.state === 'MERGED';
    const repo = this.project(run).repoPath;
    // A squash-merged branch is never an ancestor locally, so merged PRs force-delete the branch.
    // A closed PR keeps the local branch if it has commits that never reached the remote.
    const mode = merged || !(await branchExists(repo, run.branch)) || !(await hasUnpushed(repo, run.branch)) ? 'force' : 'safe';
    const note = await this.removeWorktree(run, mode);
    this.end(run.runId, merged ? 'done' : 'cancelled', merged ? 'pr_merged' : 'pr_closed', note, pr.url);
    this.record(run.runId, {
      t: 'text',
      role: 'system',
      text: `PR #${pr.number} was ${merged ? 'merged' : 'closed without merging'}.${note ? ` ${note}` : ' Worktree and local branch removed.'}`,
    });
    this.deps.audit.write(merged ? 'pr_merged' : 'pr_closed', { runId: run.runId, pr: pr.url });
  }

  /**
   * Remove the worktree (and branch). `strict` (discard, manual cleanup) throws when the worktree
   * is dirty so nothing changes; otherwise (after a merge) the problem comes back as a note.
   */
  private async removeWorktree(run: RunRecord, branchDelete: 'force' | 'safe', strict = false): Promise<string | undefined> {
    if (run.worktreeRemoved && !(await branchExists(this.project(run).repoPath, run.branch))) return undefined;
    try {
      const res = await cleanupRun(this.project(run).repoPath, run.worktree, run.branch, branchDelete);
      this.deps.state.patch(run.runId, { worktreeRemoved: true });
      return res.note;
    } catch (err) {
      if (strict) throw err;
      return `${(err as Error).message}. Remove it yourself when ready.`;
    }
  }

  private end(runId: string, status: 'done' | 'cancelled', outcome: RunOutcome, cleanupNote?: string, prUrl?: string): void {
    const patch: Partial<RunRecord> = { status, outcome, cleanupNote, pendingPrompt: undefined };
    if (prUrl) patch.prUrl = prUrl;
    const run = this.deps.state.patch(runId, patch);
    this.recorder(runId).updateMeta({ status, endedAt: nowIso() });
    this.deps.audit.write('finish', { runId, status, outcome });
    this.emit('ended', run);
  }

  private assertBetweenTurns(run: RunRecord): void {
    if (this.live.has(run.runId) || !BETWEEN_TURNS.includes(run.status)) {
      throw new Error(run.status === 'done' || run.status === 'cancelled' ? `This run is already ${run.status}.` : 'Stop the agent before finishing it.');
    }
  }

  private async exclusive<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(runId)) throw new Error('Another finish action is already running for this run.');
    this.busy.add(runId);
    try {
      return await fn();
    } finally {
      this.busy.delete(runId);
    }
  }

  /** Kill switch (D2): kill every agent and pause dispatch. */
  stopAll(): void {
    this.assertOwner();
    this.deps.state.paused = true;
    this.deps.audit.write('stop_all', { killed: [...this.live.keys()] });
    for (const [runId, run] of this.live) {
      this.userStopped.set(runId, 'idle');
      run.kill();
    }
  }

  setPaused(paused: boolean): void {
    this.assertOwner();
    this.deps.state.paused = paused;
    this.deps.audit.write(paused ? 'pause' : 'unpause', {});
    if (!paused) this.pump();
  }

  // ---------------------------------------------------------------- approvals (§4.6)

  /**
   * A permission prompt from a running agent (profile "ask"). Resolves when the user answers in
   * the Approval Drawer, or with a denial if the run stops first.
   */
  requestApproval(runId: string, tool: string, input: unknown): Promise<ApprovalAnswer> {
    const run = this.get(runId);
    if (!run || !this.live.has(runId)) return Promise.resolve({ behavior: 'deny', message: 'This run is not active in Meta-Harness.' });
    if (this.allowedForRun.get(runId)?.has(tool)) return Promise.resolve({ behavior: 'allow', updatedInput: input });
    const id = randomUUID();
    return new Promise((resolve) => {
      this.approvals.set(id, { runId, input, resolve });
      this.deps.state.patch(runId, { status: 'awaiting_approval', pendingApproval: { id, tool, input, at: nowIso() } });
      this.record(runId, { t: 'approval_request', id, tool, detail: approvalDetail(tool, input) });
      this.deps.audit.write('approval_request', { runId, tool });
    });
  }

  /** The user's answer in the Approval Drawer. */
  answerApproval(runId: string, id: string, decision: ApprovalDecision, message?: string): void {
    const pending = this.approvals.get(id);
    if (!pending || pending.runId !== runId) throw new Error('That request is no longer waiting for an answer.');
    this.approvals.delete(id);
    const run = this.get(runId);
    const tool = run?.pendingApproval?.tool ?? 'the tool';
    if (decision === 'session') {
      const set = this.allowedForRun.get(runId) ?? new Set<string>();
      set.add(tool);
      this.allowedForRun.set(runId, set);
    }
    const why = message?.trim() || 'The user declined this. Ask what they want instead, or try another way.';
    pending.resolve(decision === 'deny' ? { behavior: 'deny', message: why } : { behavior: 'allow', updatedInput: pending.input });
    this.deps.state.patch(runId, { status: 'running', pendingApproval: undefined });
    const said = decision === 'once' ? `Allowed ${tool} once.` : decision === 'session' ? `Allowed ${tool} for the rest of this task.` : `Denied ${tool}${message?.trim() ? `: ${message.trim()}` : '.'}`;
    this.record(runId, { t: 'text', role: 'system', text: said });
    this.deps.audit.write('approval', { runId, tool, decision });
  }

  private dropApprovals(runId: string, reason: string): void {
    for (const [id, p] of this.approvals) {
      if (p.runId !== runId) continue;
      this.approvals.delete(id);
      p.resolve({ behavior: 'deny', message: reason });
    }
    if (this.get(runId)?.pendingApproval) this.deps.state.patch(runId, { pendingApproval: undefined });
  }

  /** Switch to raw terminal mode (D18). Only between turns, and only once a session exists. */
  async enterInteractive(runId: string): Promise<{ cmd: string; args: string[]; cwd: string }> {
    this.assertOwner();
    const run = this.mustGet(runId);
    if (!BETWEEN_TURNS.includes(run.status) || run.worktreeRemoved) {
      throw new Error('Terminal mode is only available between turns, while the worktree exists.');
    }
    if (!run.sessionId) throw new Error('This run has no session yet.');
    const cmd = await this.deps.adapters[run.agent].terminalCommand(run.sessionId);
    this.deps.state.patch(runId, { status: 'interactive' });
    this.record(runId, { t: 'text', role: 'system', text: 'Switched to terminal mode.' });
    return { ...cmd, cwd: run.worktree };
  }

  exitInteractive(runId: string): void {
    const run = this.get(runId);
    if (!run || run.status !== 'interactive') return;
    const saved = this.saveNative(run);
    this.record(runId, {
      t: 'text',
      role: 'system',
      text: `Terminal session closed.${saved ? ` Native transcript saved to ${saved}.` : ''} Turns from the terminal are in the native transcript.`,
    });
    if (!this.readOnly) this.emit('ended', this.deps.state.patch(runId, { status: 'idle' }));
  }

  // ---------------------------------------------------------------- lifecycle

  /**
   * On activation (D9): runs that were mid-turn when the window died are resumed automatically.
   * The Nth consecutive interrupt (N = maxResumeAttempts) marks the run stalled instead.
   */
  recoverOnActivation(): void {
    this.assertOwner();
    const max = this.deps.settings().maxResumeAttempts;
    for (const run of this.runs()) {
      if (run.status === 'interactive') {
        this.deps.state.patch(run.runId, { status: 'idle' });
        continue;
      }
      if (!ACTIVE_STATUSES.includes(run.status)) continue;
      const attempts = run.resumeAttempts + 1;
      if (attempts >= max) {
        this.deps.state.patch(run.runId, { status: 'stalled', resumeAttempts: attempts, lastError: `Interrupted ${attempts} times in a row` });
        this.record(run.runId, { t: 'text', role: 'system', text: `Interrupted ${attempts} times in a row — marked stalled. Resume manually when ready.` });
        this.deps.audit.write('stalled', { runId: run.runId, attempts });
        continue;
      }
      // No session id yet (died before the CLI reported one): replay the original prompt as a fresh start.
      const patch: Partial<RunRecord> = run.sessionId
        ? { status: 'queued', pendingPrompt: RESUME_PROMPT, resumeAttempts: attempts }
        : { status: 'queued', pendingPrompt: run.inFlightPrompt ?? RESUME_PROMPT, firstTurn: true, resumeAttempts: attempts };
      this.deps.state.patch(run.runId, patch);
      this.record(run.runId, { t: 'text', role: 'system', text: `Interrupted by editor restart — auto-resuming (attempt ${attempts}).` });
      this.deps.audit.write('auto_resume', { runId: run.runId, attempts });
    }
    this.pump();
  }

  /** Called on deactivate: kill processes but leave their state as-is so recovery can resume them. */
  shutdown(): void {
    this.shuttingDown = true;
    if (this.prTimer) clearInterval(this.prTimer);
    for (const run of this.live.values()) run.kill();
  }

  /** Start queued runs while under the caps (D6). Synchronous so it never races itself. */
  pump(): void {
    if (this.readOnly || this.shuttingDown || this.deps.state.paused) return;
    const { maxRunning, maxPerProject } = this.deps.settings();
    const queued = this.runs()
      .filter((r) => r.status === 'queued')
      .sort((a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt));
    for (const run of queued) {
      if (this.activeCount() >= maxRunning) break;
      if (this.activeCount(run.projectId) >= maxPerProject) continue;
      this.launch(run);
    }
  }

  private launch(run: RunRecord): void {
    let project: Project;
    try {
      project = this.project(run);
    } catch (err) {
      this.fail(run.runId, (err as Error).message);
      return;
    }
    if (!fs.existsSync(run.worktree)) {
      this.fail(run.runId, `Worktree missing: ${run.worktree}`);
      return;
    }
    const prompt = run.pendingPrompt ?? RESUME_PROMPT;
    const opts: StartOpts = {
      cwd: run.worktree,
      prompt,
      model: run.model,
      permissionProfile: project.permissionProfile,
      writableDirs: [run.gitDir],
      tmpDir: this.deps.paths.tmpDir,
      systemAppend: run.firstTurn ? this.buildHandoff(project, run) : undefined,
    };
    const adapter = this.deps.adapters[run.agent];
    const tools = this.deps.runTools?.(run.runId);
    if (tools) {
      if (project.permissionProfile === 'ask' && adapter.capabilities.permissionRouting) opts.approvals = tools;
      else opts.mcpConfigFile = tools.configFile;
      if (tools.bridge) opts.mcpBridge = tools.bridge;
      if (tools.scopedBridge) opts.scopedBridge = tools.scopedBridge;
    }
    this.deps.state.patch(run.runId, { status: 'starting', pendingPrompt: undefined, inFlightPrompt: prompt, firstTurn: false });
    let agentRun: AgentRun;
    try {
      agentRun = run.sessionId ? adapter.resume(run.sessionId, opts) : adapter.start(opts);
    } catch (err) {
      this.fail(run.runId, (err as Error).message);
      return;
    }
    this.live.set(run.runId, agentRun);
    this.deps.log?.(`started ${run.agent} for ${run.runId} (pid ${agentRun.pid})`);
    void this.consume(run.runId, agentRun);
  }

  private async consume(runId: string, agentRun: AgentRun): Promise<void> {
    let endReason: 'done' | 'error' | 'interrupted' | undefined;
    let turnText = '';
    try {
      for await (const ev of agentRun.events) {
        this.record(runId, ev);
        if (ev.t === 'text' && ev.role === 'assistant') turnText += `${ev.text}\n`;
        if (this.shuttingDown) continue;
        const run = this.get(runId);
        if (!run) continue;
        switch (ev.t) {
          case 'session':
            if (run.sessionId !== ev.sessionId) {
              this.deps.state.patch(runId, { sessionId: ev.sessionId, model: run.model ?? ev.model });
              this.recorder(runId).updateMeta({ sessionId: ev.sessionId, model: ev.model });
            }
            break;
          case 'approval_request':
            this.deps.state.patch(runId, { status: 'awaiting_approval' });
            break;
          case 'turn_end':
            endReason = ev.reason;
            break;
          case 'error':
            this.deps.state.patch(runId, { lastError: ev.message });
            break;
          case 'stderr':
          case 'raw':
            break;
          default:
            if (run.status === 'starting' || (run.status === 'awaiting_approval' && !run.pendingApproval)) this.deps.state.patch(runId, { status: 'running' });
        }
      }
    } catch (err) {
      this.record(runId, { t: 'error', message: `Event stream failed: ${(err as Error).message}` });
      endReason = 'error';
    }
    this.live.delete(runId);
    this.dropApprovals(runId, 'The run stopped.');
    if (this.shuttingDown) return; // leave status as-is so recoverOnActivation resumes it

    const stopMode = this.userStopped.get(runId);
    this.userStopped.delete(runId);
    let status: RunStatus;
    const patch: Partial<RunRecord> = {};
    if (stopMode === 'cancelled') status = 'cancelled';
    else if (endReason === 'done') {
      status = 'idle';
      Object.assign(patch, { resumeAttempts: 0, lastError: undefined, inFlightPrompt: undefined });
    } else if (endReason === 'interrupted') status = stopMode === 'idle' ? 'idle' : 'interrupted';
    else status = 'failed';

    const run = this.deps.state.patch(runId, { ...patch, status });
    this.saveNative(run);
    this.recorder(runId).updateMeta({ status, endedAt: nowIso() });
    if (status === 'failed') this.deps.audit.write('failed', { runId, error: run.lastError });
    if (status === 'failed' || status === 'cancelled') this.emit('ended', run);
    if (status === 'idle') void this.detectPr(runId, turnText);
    this.pump();
  }

  // ---------------------------------------------------------------- helpers

  /**
   * Handoff preamble for the first turn (spec §4.8): CONTEXT.md + last 3 results + standard rules.
   * Delivered as an appended system prompt (Claude) or prepended to the prompt (Codex).
   */
  buildHandoff(project: Project, run: RunRecord): string {
    const repo = project.repoPath;
    const parts: string[] = [];
    parts.push(
      [
        '# Meta-Harness run',
        `- Project: ${project.name}. Packet ${run.packetId}: ${run.title}.`,
        `- Intent packet (read-only): ${packetFile(repo, run.packetId, packetSlug(run.title), 'intent')}`,
        `- You are working in a dedicated git worktree: ${run.worktree} on branch ${run.branch}.`,
        `- Only modify files inside this worktree. Never switch branches, and never modify the main checkout at ${repo}.`,
        '- Commit your work with clear messages whenever you reach a stable point.',
        project.finishMode === 'pr'
          ? '- When the task is complete: push the branch and open a pull request with `gh pr create` (clear title and body). Put the PR URL in your final message.'
          : '- When the task is complete: commit locally. Do not push; the owner reviews and merges locally.',
        ...(this.deps.runTools
          ? [
              "- If you leave something for the owner to do or check (a decision, a follow-up, a date), add it to their Reminders with the metaharness `add_reminder` tool (a due time in words is fine: \"tomorrow 9am\"). Don't use it for your own steps.",
            ]
          : []),
      ].join('\n'),
    );
    const ctx = repoPaths.context(repo);
    if (fs.existsSync(ctx)) parts.push(`# Project context (CONTEXT.md)\n\n${fs.readFileSync(ctx, 'utf8').trim()}`);
    const results = recentResults(repo, 3);
    if (results.length) parts.push(`# Recent results\n\n${results.join('\n\n---\n\n')}`);
    return parts.join('\n\n');
  }

  private saveNative(run: RunRecord): string | undefined {
    if (!run.sessionId) return undefined;
    try {
      return this.recorder(run.runId).copyNative(this.deps.adapters[run.agent].nativeSessionPath(run.sessionId, run.worktree));
    } catch {
      return undefined;
    }
  }

  private fail(runId: string, message: string): void {
    this.record(runId, { t: 'error', message });
    this.deps.state.patch(runId, { status: 'failed', lastError: message });
    this.deps.audit.write('failed', { runId, error: message });
  }

  private mustGet(runId: string): RunRecord {
    const run = this.get(runId);
    if (!run) throw new Error(`Unknown run ${runId}`);
    return run;
  }

  private recorder(runId: string): TranscriptRecorder {
    let rec = this.recorders.get(runId);
    if (!rec) {
      const run = this.mustGet(runId);
      rec = new TranscriptRecorder(this.project(run).repoPath, run);
      this.recorders.set(runId, rec);
    }
    return rec;
  }

  private record(runId: string, body: Parameters<TranscriptRecorder['append']>[0]): HarnessEvent | undefined {
    try {
      const ev = this.recorder(runId).append(body);
      this.emit('event', runId, ev);
      return ev;
    } catch (err) {
      this.deps.log?.(`transcript write failed for ${runId}: ${(err as Error).message}`);
      return undefined;
    }
  }
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function prNumber(url: string): number {
  return Number(url.match(/\/pull\/(\d+)/)?.[1] ?? 0);
}

/** All assistant text of a run, for finding a PR URL the agent reported. */
function readTranscriptTexts(repo: string, runId: string): string {
  return readTranscript(repo, runId)
    .filter((e) => e.t === 'text' && e.role === 'assistant')
    .map((e) => (e as { text: string }).text)
    .join('\n');
}

function recentResults(repo: string, n: number): string[] {
  const dir = repoPaths.packets(repo);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.result.md'))
    .sort()
    .reverse()
    .slice(0, n)
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().slice(0, 1500));
}

/** One line saying what a tool wants to do, for the transcript. */
export function approvalDetail(tool: string, input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>;
  const v = o.command ?? o.file_path ?? o.notebook_path ?? o.path ?? o.url ?? o.pattern;
  return typeof v === 'string' ? `${tool}: ${v.slice(0, 200)}` : tool;
}
