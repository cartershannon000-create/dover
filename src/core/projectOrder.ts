import { ACTIVE_STATUSES, RunRecord, RunStatus } from './types';

// Workspace order: the projects being worked on first, then the ones waiting on you, then the
// rest, each by most recent activity. Projects nobody has touched keep the order they were added.

const NEEDS_YOU: RunStatus[] = ['awaiting_approval', 'idle', 'review', 'failed', 'stalled', 'interrupted'];

/** 0 = an agent or the Chief of Staff is working on it, 1 = something waits on you, 2 = quiet. */
export function projectTier(runs: RunRecord[], cosHere = false): 0 | 1 | 2 {
  if (cosHere || runs.some((r) => r.status !== 'awaiting_approval' && (ACTIVE_STATUSES.includes(r.status) || r.status === 'queued'))) return 0;
  if (runs.some((r) => NEEDS_YOU.includes(r.status))) return 1;
  return 2;
}

export function orderProjects<P extends { id: string; addedAt: string; runs: RunRecord[] }>(projects: P[], cosProjectId?: string): P[] {
  const last = (p: P) => p.runs.reduce((m, r) => (r.updatedAt > m ? r.updatedAt : m), '');
  return projects
    .map((p, i) => ({ p, i, tier: projectTier(p.runs, p.id === cosProjectId), last: last(p) }))
    .sort((a, b) => a.tier - b.tier || b.last.localeCompare(a.last) || a.i - b.i)
    .map((x) => x.p);
}
