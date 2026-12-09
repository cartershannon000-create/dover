import * as fs from 'fs';
import * as path from 'path';
import { readJson } from './fsutil';
import { parseFrontmatter } from './packets';
import { repoPaths } from './paths';
import type { SessionMeta } from './transcript';
import { AgentKind, RunRecord, RunStatus } from './types';

// History (spec §3.2, US-21): every finished task of a project, readable in full long after its
// worktree and branch are gone. The run state lists what it knows; the session folders in
// <repo>/.metaharness/sessions/ are the durable record, so a run that the state has lost (a new
// machine, a reset) still shows up.

export interface HistoryEntry {
  runId: string;
  packetId: string;
  title: string;
  agent: AgentKind;
  status: RunStatus;
  outcome?: RunRecord['outcome'];
  /** When it ended (or was last touched). */
  when: string;
  /** From the result packet's Summary section, when there is one. */
  summary?: string;
  /** The result packet says partial/failed/… rather than the run status. */
  resultStatus?: string;
  costUsd?: number;
}

const FINISHED: RunStatus[] = ['done', 'cancelled'];

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function list(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** Result packets by run id (and by packet id for packets written before run_id existed). */
function results(repo: string): Map<string, { status?: string; summary: string; title?: string }> {
  const out = new Map<string, { status?: string; summary: string; title?: string }>();
  const dir = repoPaths.packets(repo);
  for (const f of list(dir)) {
    if (!f.endsWith('.result.md')) continue;
    const text = readText(path.join(dir, f));
    const fm = parseFrontmatter(text);
    const body = text.replace(/^---[\s\S]*?---\s*/, '');
    const summary = (body.match(/## Summary\s+([\s\S]*?)(\n## |$)/)?.[1] ?? '').trim();
    const entry = { status: fm.status ? String(fm.status) : undefined, summary, title: fm.title ? String(fm.title) : undefined };
    if (typeof fm.run_id === 'string') out.set(fm.run_id, entry);
    out.set(`#${String(fm.id ?? f.slice(0, 4))}`, entry);
  }
  return out;
}

/** The intent packet's title for a packet id ("# Title" line, or the file name). */
function intentTitle(repo: string, packetId: string): string | undefined {
  const dir = repoPaths.packets(repo);
  const f = list(dir).find((n) => n.startsWith(`${packetId}-`) && n.endsWith('.intent.md'));
  if (!f) return undefined;
  const text = readText(path.join(dir, f));
  return /^# (.+)$/m.exec(text)?.[1]?.trim() ?? f.replace(/^\d+-|\.intent\.md$/g, '');
}

/**
 * A run rebuilt from its session folder, for runs the state no longer has. Read-only use: it
 * can be shown and replayed, not resumed.
 */
export function historyRun(repo: string, projectId: string, runId: string): RunRecord | undefined {
  const meta = readJson<SessionMeta | null>(repoPaths.sessionMeta(repo, runId), null);
  if (!meta?.runId) return undefined;
  const status = (FINISHED.includes(meta.status as RunStatus) ? meta.status : 'done') as RunStatus;
  return {
    runId,
    projectId,
    packetId: meta.packetId,
    title: intentTitle(repo, meta.packetId) ?? `Task ${meta.packetId}`,
    agent: meta.agent as AgentKind,
    model: meta.model,
    sessionId: meta.sessionId,
    worktree: meta.worktree,
    branch: meta.branch,
    status,
    source: 'user',
    priority: 0,
    gitDir: path.join(repo, '.git'),
    firstTurn: false,
    resumeAttempts: 0,
    worktreeRemoved: !fs.existsSync(meta.worktree),
    createdAt: meta.startedAt,
    updatedAt: meta.endedAt ?? meta.startedAt,
  };
}

/** Finished tasks of a project, newest first: the state's runs plus any only found on disk. */
export function listHistory(repo: string, projectId: string, runs: RunRecord[], limit = 50): HistoryEntry[] {
  const packets = results(repo);
  const known = new Map(runs.filter((r) => r.projectId === projectId).map((r) => [r.runId, r]));
  const finished: RunRecord[] = [...known.values()].filter((r) => FINISHED.includes(r.status));
  for (const runId of list(repoPaths.sessions(repo))) {
    if (known.has(runId)) continue;
    const r = historyRun(repo, projectId, runId);
    if (r) finished.push(r);
  }
  return finished
    .map((r): HistoryEntry => {
      const res = packets.get(r.runId) ?? packets.get(`#${r.packetId}`);
      const meta = readJson<Partial<SessionMeta>>(repoPaths.sessionMeta(repo, r.runId), {});
      return {
        runId: r.runId,
        packetId: r.packetId,
        title: r.title,
        agent: r.agent,
        status: r.status,
        outcome: r.outcome,
        when: meta.endedAt ?? r.updatedAt,
        summary: res?.summary ? res.summary.slice(0, 400) : undefined,
        resultStatus: res?.status,
        costUsd: meta.usage?.costUsd || undefined,
      };
    })
    .sort((a, b) => b.when.localeCompare(a.when))
    .slice(0, limit);
}

/** The result packet file of a run, if one has been written. */
export function resultPacketOf(repo: string, run: RunRecord): string | undefined {
  const dir = repoPaths.packets(repo);
  const f = list(dir).find((n) => n.startsWith(`${run.packetId}-`) && n.endsWith('.result.md'));
  return f ? path.join(dir, f) : undefined;
}
