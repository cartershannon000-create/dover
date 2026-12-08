import * as fs from 'fs';
import * as path from 'path';
import { git } from './git';
import { parseFrontmatter } from './packets';
import { repoPaths } from './paths';
import { ACTIVE_STATUSES, Project, RunRecord, RunStatus } from './types';

/** What the Chat area shows when you open a project instead of a task. */
export interface ProjectOverview {
  id: string;
  name: string;
  repoPath: string;
  defaultAgent: Project['defaultAgent'];
  finishMode: Project['finishMode'];
  permissionProfile: Project['permissionProfile'];
  git: { branch?: string; changed: number; lastCommit?: { sha: string; subject: string; when: string }; error?: string };
  /** CONTEXT.md, the project's handoff notes (spec §4.10); '' when there are none yet. */
  context: string;
  counts: { working: number; open: number; finished: number };
  openRuns: { runId: string; packetId: string; title: string; status: RunStatus }[];
  results: { packetId: string; title: string; status: string; when?: string; summary: string }[];
}

const CLOSED: RunStatus[] = ['done', 'cancelled'];

export async function projectOverview(project: Project, runs: RunRecord[]): Promise<ProjectOverview> {
  const repo = project.repoPath;
  const open = runs.filter((r) => !CLOSED.includes(r.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    id: project.id,
    name: project.name,
    repoPath: repo,
    defaultAgent: project.defaultAgent,
    finishMode: project.finishMode,
    permissionProfile: project.permissionProfile,
    git: await gitState(repo),
    context: readContext(repo),
    counts: {
      working: runs.filter((r) => ACTIVE_STATUSES.includes(r.status)).length,
      open: open.length,
      finished: runs.length - open.length,
    },
    openRuns: open.map((r) => ({ runId: r.runId, packetId: r.packetId, title: r.title, status: r.status })),
    results: recentResults(repo, 5),
  };
}

async function gitState(repo: string): Promise<ProjectOverview['git']> {
  try {
    const [branch, status, last] = await Promise.all([
      git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
      git(repo, ['status', '--porcelain']),
      git(repo, ['log', '-1', '--format=%h%x1f%s%x1f%cr']).catch(() => ''),
    ]);
    const [sha, subject, when] = last.split('\x1f');
    return {
      branch,
      changed: status.split('\n').filter((l) => l.trim() && !l.includes('.metaharness/')).length,
      lastCommit: sha ? { sha, subject, when } : undefined,
    };
  } catch (err) {
    return { changed: 0, error: (err as Error).message };
  }
}

function readContext(repo: string): string {
  try {
    const text = fs.readFileSync(repoPaths.context(repo), 'utf8');
    // The untouched template only has headings and a comment: treat it as empty.
    const body = text.replace(/<!--[\s\S]*?-->/g, '').replace(/^#.*$/gm, '').trim();
    return body ? text.trim() : '';
  } catch {
    return '';
  }
}

/** The last few result packets, newest first, as short summaries (spec §4.8). */
export function recentResults(repo: string, n: number): ProjectOverview['results'] {
  const dir = repoPaths.packets(repo);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.result.md'))
    .sort()
    .reverse()
    .slice(0, n)
    .map((f) => {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      const fm = parseFrontmatter(text);
      const body = text.replace(/^---[\s\S]*?---\s*/, '');
      const summary = (body.match(/## Summary\s+([\s\S]*?)(\n## |$)/)?.[1] ?? body).trim().slice(0, 400);
      return {
        packetId: String(fm.id ?? f.slice(0, 4)),
        title: String(fm.title ?? f.replace(/\.result\.md$/, '')),
        status: String(fm.status ?? ''),
        when: fm.finished ? String(fm.finished) : undefined,
        summary,
      };
    });
}
