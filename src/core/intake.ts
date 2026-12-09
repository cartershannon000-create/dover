import * as fs from 'fs';
import { parseFrontmatter } from './packets';
import { resultFile } from './summarizer';
import type { Todo, TodoPatch } from './todos';
import type { Project, RunRecord } from './types';

/**
 * Intake (spec §4.12): work that reaches the Chief of Staff from somewhere other than its chat.
 * Each message carries a tag (`todo:<id>`, `issue:<owner/repo#n>`) that the CoS passes back to
 * `create_packet`, so the run it dispatches is linked to where the work came from.
 */
export function todoIntake(todo: Pick<Todo, 'id' | 'text'>, project: Pick<Project, 'id' | 'name'>): string {
  return [
    `Intent for ${project.name} (project id "${project.id}"): ${todo.text}`,
    '',
    `This is from the user's to-do list. Plan it and dispatch it; ask only if it can't be done as written. Pass intake "todo:${todo.id}" to create_packet.`,
  ].join('\n');
}

/** Has this finished run's work landed? Its result packet says so; without one, the run's outcome does. */
export function resultDone(repo: string, run: RunRecord): boolean {
  if (run.status !== 'done' || run.outcome === 'discarded' || run.outcome === 'pr_closed') return false;
  try {
    const fm = parseFrontmatter(fs.readFileSync(resultFile(repo, run), 'utf8'));
    return fm.status === 'done';
  } catch {
    return run.outcome === 'merged' || run.outcome === 'pr_merged';
  }
}

/**
 * Keep to-dos in step with their runs: link the run the CoS dispatched for a to-do, and tick the
 * to-do off once that run's result is `done` (US-13). Unticking by hand afterwards sticks.
 */
export function todoUpdates(todos: Todo[], runs: RunRecord[], done: (run: RunRecord) => boolean): { id: string; patch: TodoPatch }[] {
  const out: { id: string; patch: TodoPatch }[] = [];
  for (const t of todos) {
    if (t.kind === 'focus') continue;
    const run = t.runId ? runs.find((r) => r.runId === t.runId) : runs.find((r) => r.source === 'todo' && r.sourceRef === t.id);
    if (!run) continue;
    const patch: TodoPatch = {};
    if (!t.runId) Object.assign(patch, { runId: run.runId, sentAt: undefined });
    if (!t.done && t.closedBy !== run.runId && done(run)) Object.assign(patch, { done: true, closedBy: run.runId });
    if (Object.keys(patch).length) out.push({ id: t.id, patch });
  }
  return out;
}
