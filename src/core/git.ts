import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureDir } from './fsutil';

export class GitError extends Error {}

export function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new GitError(`git ${args.join(' ')} failed: ${(stderr || err.message).trim()}`));
      else resolve(stdout.trim());
    });
  });
}

/** Absolute top-level path of the repo containing `dir`, or undefined if not a git repo. */
export async function repoTopLevel(dir: string): Promise<string | undefined> {
  try {
    return path.resolve(await git(dir, ['rev-parse', '--show-toplevel']));
  } catch {
    return undefined;
  }
}

/** The shared .git dir (same for the main checkout and all its worktrees). */
export async function gitCommonDir(repo: string): Promise<string> {
  const out = await git(repo, ['rev-parse', '--git-common-dir']);
  return path.resolve(repo, out);
}

export async function hasCommits(repo: string): Promise<boolean> {
  try {
    await git(repo, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

export async function hasRemote(repo: string, name = 'origin'): Promise<boolean> {
  try {
    const remotes = (await git(repo, ['remote'])).split(/\r?\n/);
    return remotes.includes(name);
  } catch {
    return false;
  }
}

/** origin/HEAD's branch if known, else the main checkout's current branch. */
export async function defaultBranch(repo: string): Promise<string> {
  try {
    const ref = await git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    return ref.replace(/^origin\//, '');
  } catch {
    return git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  }
}

/** Keep .metaharness/ out of git without touching the tracked .gitignore (D17). */
export async function ensureExcluded(repo: string, entry: string, comment = 'Meta-Harness history (local only)'): Promise<void> {
  const excludeFile = path.join(await gitCommonDir(repo), 'info', 'exclude');
  ensureDir(path.dirname(excludeFile));
  const current = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
  const lines = current.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes(entry) || lines.includes(entry.replace(/\/$/, ''))) return;
  const sep = current.length && !current.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(excludeFile, `${sep}# ${comment}\n${entry}\n`);
}

export interface WorktreeSpec {
  repo: string;
  worktree: string;
  branch: string;
}

/**
 * Create the agent's worktree on a fresh branch (D6, D19). Bases it on origin/<default> when a
 * remote exists (after fetching), otherwise on the local default branch.
 */
export async function addWorktree(spec: WorktreeSpec): Promise<{ base: string; baseBranch: string }> {
  const { repo, worktree, branch } = spec;
  if (!(await hasCommits(repo))) {
    throw new GitError('This repo has no commits yet. Make an initial commit before dispatching agents.');
  }
  const def = await defaultBranch(repo);
  let base = def;
  if (await hasRemote(repo)) {
    try {
      await git(repo, ['fetch', 'origin', def], 120_000);
      base = `origin/${def}`;
    } catch {
      base = def; // offline: fall back to the local branch
    }
  }
  ensureDir(path.dirname(worktree));
  await git(repo, ['worktree', 'add', '-b', branch, worktree, base], 120_000);
  return { base, baseBranch: def };
}

export async function isDirty(dir: string): Promise<boolean> {
  return (await git(dir, ['status', '--porcelain'])).length > 0;
}

export async function getLongPaths(repo: string): Promise<boolean> {
  try {
    return (await git(repo, ['config', '--get', 'core.longpaths'])) === 'true';
  } catch {
    return false;
  }
}

export async function setLongPaths(repo: string): Promise<void> {
  await git(repo, ['config', 'core.longpaths', 'true']);
}

/** Starter .gitignore for a folder that's being turned into a repo, so the first commit skips the usual junk and secrets. */
export const STARTER_GITIGNORE = `node_modules/
.env
.env.*
!.env.example
.DS_Store
Thumbs.db
*.log
`;

/**
 * Turn a plain folder into a git repo that Meta-Harness can branch from: `git init -b main`,
 * a starter .gitignore if there is none, and a first commit of what's there (an empty one if
 * the folder is empty). Only called after the user confirms.
 */
export async function initRepo(dir: string): Promise<{ wroteGitignore: boolean; files: number }> {
  if (await repoTopLevel(dir)) throw new GitError(`${dir} is already inside a git repository`);
  const abs = path.resolve(dir);
  if (abs === path.resolve(os.homedir()) || abs === path.parse(abs).root) throw new GitError(`Won't turn ${abs} into a repository; choose a project folder inside it`);
  if (!fs.statSync(abs).isDirectory()) throw new GitError(`${abs} is not a folder`);
  await git(dir, ['init', '-q', '-b', 'main']);
  const ignore = path.join(dir, '.gitignore');
  const wroteGitignore = !fs.existsSync(ignore);
  if (wroteGitignore) fs.writeFileSync(ignore, STARTER_GITIGNORE);
  await git(dir, ['add', '-A']);
  const files = (await git(dir, ['diff', '--cached', '--name-only'])).split('\n').filter(Boolean).length;
  const ident = await hasIdentity(dir);
  // Without a configured identity git refuses to commit; use a neutral one rather than fail.
  const who = ident ? [] : ['-c', 'user.name=Meta-Harness', '-c', 'user.email=metaharness@localhost'];
  await git(dir, [...who, 'commit', '-q', '--allow-empty', '-m', 'Initial commit']);
  return { wroteGitignore, files };
}

async function hasIdentity(dir: string): Promise<boolean> {
  try {
    return !!(await git(dir, ['config', 'user.email'])).trim();
  } catch {
    return false;
  }
}

/** The URL of a remote, or undefined when there is none. */
export async function remoteUrl(repo: string, name = 'origin'): Promise<string | undefined> {
  try {
    return (await git(repo, ['remote', 'get-url', name])) || undefined;
  } catch {
    return undefined;
  }
}
