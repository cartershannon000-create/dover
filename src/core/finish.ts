import { execFile } from 'child_process';
import * as fs from 'fs';
import { GitError, git, isDirty } from './git';

// Finishing a run (spec §4.9, D12): branch summaries for review, the local merge, worktree
// cleanup, and GitHub PR lookups. No `vscode` imports, so it is tested against real repos.

export interface ChangedFile {
  /** git name-status letter: A, M, D, R, C, T. */
  status: string;
  path: string;
  /** Set for renames and copies. */
  oldPath?: string;
}

export interface BranchSummary {
  /** Branch the work is compared with and merged into (the project's default branch). */
  baseBranch: string;
  /** Commit the agent's branch forked from; the left side of the diff review. */
  mergeBase: string;
  ahead: number;
  behind: number;
  commits: { sha: string; subject: string }[];
  files: ChangedFile[];
  /** Uncommitted changes in the worktree. These are never discarded silently. */
  dirty: boolean;
  worktreeExists: boolean;
}

export async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

export async function summarizeBranch(repo: string, worktree: string, branch: string, baseBranch: string): Promise<BranchSummary> {
  if (!(await branchExists(repo, branch))) throw new GitError(`Branch ${branch} no longer exists.`);
  const worktreeExists = fs.existsSync(worktree);
  const mergeBase = await git(repo, ['merge-base', baseBranch, branch]);
  const [counts, log, nameStatus] = await Promise.all([
    git(repo, ['rev-list', '--left-right', '--count', `${baseBranch}...${branch}`]),
    git(repo, ['log', '--format=%H%x09%s', `${baseBranch}..${branch}`]),
    git(repo, ['diff', '--name-status', '-M', mergeBase, branch]),
  ]);
  const [behind, ahead] = counts.split(/\s+/).map(Number);
  return {
    baseBranch,
    mergeBase,
    ahead,
    behind,
    commits: log
      ? log.split(/\r?\n/).map((l) => {
          const [sha, ...rest] = l.split('\t');
          return { sha, subject: rest.join('\t') };
        })
      : [],
    files: parseNameStatus(nameStatus),
    dirty: worktreeExists ? await isDirty(worktree) : false,
    worktreeExists,
  };
}

export function parseNameStatus(out: string): ChangedFile[] {
  if (!out.trim()) return [];
  return out.split(/\r?\n/).map((line) => {
    const [code, a, b] = line.split('\t');
    const status = code[0];
    return status === 'R' || status === 'C' ? { status, oldPath: a, path: b } : { status, path: a };
  });
}

export class MergeConflictError extends GitError {
  constructor(readonly files: string[], baseBranch: string) {
    super(
      `Merging into ${baseBranch} conflicts in ${files.length ? files.join(', ') : 'some files'}. ` +
        'The merge was aborted and nothing changed. Ask the agent to rebase its branch, then try again.',
    );
  }
}

/**
 * Merge the agent's branch into the base branch in the main checkout (§4.9 local finish). This is
 * the one place the harness touches the main checkout, and only on the user's explicit request.
 * Refuses when the main checkout is on another branch or has tracked changes; on conflict it
 * aborts so the main checkout is left exactly as it was.
 */
export async function mergeIntoBase(repo: string, branch: string, baseBranch: string, message: string): Promise<string> {
  const current = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (current !== baseBranch) {
    throw new GitError(`The main checkout at ${repo} is on "${current}". Switch it to "${baseBranch}" before merging.`);
  }
  if (await git(repo, ['status', '--porcelain', '--untracked-files=no'])) {
    throw new GitError(`The main checkout at ${repo} has uncommitted changes. Commit or stash them before merging.`);
  }
  try {
    await git(repo, ['merge', '--no-ff', '-m', message, branch], 120_000);
  } catch (err) {
    let conflicted: string[] = [];
    try {
      conflicted = (await git(repo, ['diff', '--name-only', '--diff-filter=U'])).split(/\r?\n/).filter(Boolean);
    } catch {
      /* ignore */
    }
    try {
      await git(repo, ['merge', '--abort']);
    } catch {
      /* nothing to abort: the merge failed before starting */
    }
    if (conflicted.length) throw new MergeConflictError(conflicted, baseBranch);
    throw err;
  }
  return git(repo, ['rev-parse', 'HEAD']);
}

export interface CleanupResult {
  worktreeRemoved: boolean;
  branchDeleted: boolean;
  /** Why the branch was kept, e.g. unmerged work under a safe delete. */
  note?: string;
}

/**
 * Remove a run's worktree and branch. Never forces the worktree: uncommitted changes throw
 * (spec §4.9). `branchDelete: 'safe'` uses `git branch -d`, which keeps unmerged branches.
 */
export async function cleanupRun(repo: string, worktree: string, branch: string, branchDelete: 'force' | 'safe' | 'keep'): Promise<CleanupResult> {
  if (fs.existsSync(worktree)) {
    if (await isDirty(worktree)) throw new GitError(`The worktree has uncommitted changes, so it was kept: ${worktree}`);
    await git(repo, ['worktree', 'remove', worktree]);
  } else {
    await git(repo, ['worktree', 'prune']);
  }
  if (branchDelete === 'keep' || !(await branchExists(repo, branch))) return { worktreeRemoved: true, branchDeleted: false };
  try {
    await git(repo, ['branch', branchDelete === 'force' ? '-D' : '-d', branch]);
    return { worktreeRemoved: true, branchDeleted: true };
  } catch (err) {
    return { worktreeRemoved: true, branchDeleted: false, note: `Branch ${branch} kept: ${(err as Error).message}` };
  }
}

// ------------------------------------------------------------------ GitHub PRs

export type PrState = 'OPEN' | 'CLOSED' | 'MERGED';

export interface PrInfo {
  url: string;
  number: number;
  state: PrState;
  title?: string;
}

/** Runs `gh` and returns stdout. Injected so tests don't need GitHub. */
export type GhRunner = (args: string[], cwd: string) => Promise<string>;

export const realGh: GhRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile('gh', args, { cwd, timeout: 60_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? 'GitHub CLI (gh) not found. Install it and run `gh auth login`.' : `gh ${args.join(' ')} failed: ${(stderr || err.message).trim()}`));
      } else resolve(stdout);
    });
  });

export const PR_URL_RE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;

/** The last GitHub PR URL mentioned in some text (the agent is told to end with it). */
export function lastPrUrl(text: string): string | undefined {
  return text.match(PR_URL_RE)?.at(-1);
}

const PR_FIELDS = 'url,number,state,title';

/** The newest PR (any state) whose head is `branch`, or undefined. */
export async function findPr(gh: GhRunner, cwd: string, branch: string): Promise<PrInfo | undefined> {
  const out = await gh(['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', PR_FIELDS], cwd);
  const list = JSON.parse(out || '[]') as PrInfo[];
  return list[0];
}

export async function viewPr(gh: GhRunner, cwd: string, urlOrNumber: string): Promise<PrInfo> {
  return JSON.parse(await gh(['pr', 'view', urlOrNumber, '--json', PR_FIELDS], cwd)) as PrInfo;
}

/** True when the branch has been pushed (has an upstream), so a PR lookup is worth a `gh` call. */
export async function hasUpstream(repo: string, branch: string): Promise<boolean> {
  try {
    await git(repo, ['rev-parse', '--abbrev-ref', `${branch}@{upstream}`]);
    return true;
  } catch {
    return false;
  }
}

/** True when `branch` has commits its upstream lacks (or has no upstream at all). */
export async function hasUnpushed(repo: string, branch: string): Promise<boolean> {
  try {
    return Number(await git(repo, ['rev-list', '--count', `${branch}@{upstream}..${branch}`])) > 0;
  } catch {
    return true;
  }
}
