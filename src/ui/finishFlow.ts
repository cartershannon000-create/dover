import * as vscode from 'vscode';
import { MergeConflictError } from '../core/finish';
import { ProjectRegistry } from '../core/registry';
import type { RemoteSupervisor } from '../daemon/client';
import { RunRecord } from '../core/types';
import { openDiffReview } from './diffReview';

// The user-facing side of §4.9: what the Finish, Merge, Discard and PR commands ask and show.
// The git work itself lives in Supervisor/core/finish.ts.

export const COMMIT_PROMPT = 'Commit all of your remaining changes in this worktree with clear commit messages. Do not start new work.';
export const PR_PROMPT = 'Push your branch and open a pull request with `gh pr create` (clear title and body). Reply with the PR URL.';
export const rebasePrompt = (base: string) =>
  `Your branch conflicts with ${base}. Rebase it onto ${base} (\`git rebase ${base}\`), resolve the conflicts, check that everything still works, and finish the rebase. Do not push.`;

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export interface FinishDeps {
  sup: RemoteSupervisor;
  registry: ProjectRegistry;
  /** Show the run's chat (after sending the agent a message on the user's behalf). */
  openChat: (runId: string) => void;
}

export function finishCommands({ sup, registry, openChat }: FinishDeps) {
  const repoOf = (r: RunRecord) => {
    const p = registry.get(r.projectId);
    if (!p) throw new Error(`Project ${r.projectId} is no longer registered.`);
    return p.repoPath;
  };
  const tell = async (r: RunRecord, prompt: string) => {
    await sup.send(r.runId, prompt);
    openChat(r.runId);
  };
  const progress = <T>(title: string, fn: () => Promise<T>) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, fn);

  const merge = async (r: RunRecord) => {
    const s = await sup.branchSummary(r.runId);
    const ok = await vscode.window.showWarningMessage(
      `Merge ${plural(s.ahead, 'commit')} from ${r.branch} into ${s.baseBranch}?`,
      {
        modal: true,
        detail: `The merge runs in the main checkout (${repoOf(r)}), which must be on ${s.baseBranch} with no uncommitted changes. The worktree and branch are removed afterwards. Nothing is pushed.`,
      },
      'Merge',
    );
    if (ok !== 'Merge') return;
    try {
      const { sha, note } = await progress(`Merging ${r.branch}…`, () => sup.merge(r.runId));
      void vscode.window.showInformationMessage(`Merged "${r.title}" into ${s.baseBranch} (${sha.slice(0, 8)}).${note ? ` ${note}` : ''}`);
    } catch (err) {
      if (!(err instanceof MergeConflictError)) throw err;
      const a = await vscode.window.showErrorMessage(err.message, 'Ask Agent to Rebase');
      if (a) await tell(r, rebasePrompt(s.baseBranch));
    }
  };

  const discard = async (r: RunRecord) => {
    let unmerged = '';
    try {
      const s = await sup.branchSummary(r.runId);
      if (s.ahead) unmerged = ` and its ${plural(s.ahead, 'unmerged commit')}`;
    } catch {
      /* branch already gone */
    }
    const ok = await vscode.window.showWarningMessage(
      `Discard "${r.title}"?`,
      {
        modal: true,
        detail: `Deletes the worktree and branch ${r.branch}${unmerged}. This can't be undone.${r.status === 'pr_open' ? ' The pull request stays open on GitHub.' : ''}`,
      },
      'Discard',
    );
    if (ok === 'Discard') await sup.discard(r.runId);
  };

  const finish = async (r: RunRecord) => {
    const check = await progress('Checking the branch…', () => sup.prepareFinish(r.runId));
    const s = check.summary;
    if (s.dirty) {
      const a = await vscode.window.showWarningMessage(
        `"${r.title}" has uncommitted changes in its worktree.`,
        { modal: true, detail: 'They must be committed before the run can finish. Uncommitted work is never discarded.' },
        'Ask Agent to Commit',
        'Reveal Worktree',
      );
      if (a === 'Ask Agent to Commit') await tell(r, COMMIT_PROMPT);
      else if (a) await vscode.commands.executeCommand('metaharness.revealWorktree', r.runId);
      return;
    }

    if (check.mode === 'local') {
      if (!s.ahead) {
        const a = await vscode.window.showInformationMessage(
          `${r.branch} has no commits, so there's nothing to merge.`,
          { modal: true },
          'Discard Run',
          'Mark Done',
        );
        if (a === 'Discard Run') await sup.discard(r.runId);
        else if (a === 'Mark Done') await sup.markDone(r.runId);
        return;
      }
      await sup.markReview(r.runId);
      await openDiffReview(repoOf(r), r, s);
      const a = await vscode.window.showInformationMessage(
        `"${r.title}": ${plural(s.ahead, 'commit')}, ${plural(s.files.length, 'file')} changed. Merge into ${s.baseBranch}?`,
        'Merge…',
        'Discard…',
      );
      const now = sup.get(r.runId);
      if (a === 'Merge…' && now) await merge(now);
      else if (a === 'Discard…' && now) await discard(now);
      return;
    }

    if (check.pr) {
      await sup.markPrOpen(r.runId, check.pr);
      const settled = check.pr.state !== 'OPEN';
      const a = await vscode.window.showInformationMessage(
        settled
          ? `PR #${check.pr.number} is already ${check.pr.state === 'MERGED' ? 'merged' : 'closed'}. The run is finished.`
          : `Watching PR #${check.pr.number}. The worktree is removed when it merges or closes.`,
        'Open PR',
      );
      if (a) await vscode.env.openExternal(vscode.Uri.parse(check.pr.url));
      return;
    }
    const a = await vscode.window.showWarningMessage(
      `No pull request found for ${r.branch}.`,
      { modal: true, detail: check.prError ?? 'The agent may not have pushed or opened one yet.' },
      'Ask Agent to Open PR',
      'Mark Done Without PR',
    );
    if (a === 'Ask Agent to Open PR') await tell(r, PR_PROMPT);
    else if (a === 'Mark Done Without PR') await sup.markDone(r.runId);
  };

  return {
    finish,
    merge,
    discard,
    reviewDiff: async (r: RunRecord) => openDiffReview(repoOf(r), r, await sup.branchSummary(r.runId)),
    cleanup: async (r: RunRecord) => {
      const note = await sup.cleanup(r.runId);
      void vscode.window.showInformationMessage(note ?? `Removed the worktree and branch of "${r.title}".`);
    },
    openPr: async (r: RunRecord) => {
      if (!r.prUrl) throw new Error('No pull request recorded for this run.');
      await vscode.env.openExternal(vscode.Uri.parse(r.prUrl));
    },
    checkPr: async (r: RunRecord) => {
      const pr = await progress('Checking the pull request…', () => sup.checkPr(r.runId));
      void vscode.window.showInformationMessage(pr ? `PR #${pr.number} is ${pr.state.toLowerCase()}.` : `No pull request found for ${r.branch}.`);
    },
  };
}
