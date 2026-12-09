import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AgentAdapter } from '../adapters/types';
import { ensureDir, readJsonl, writeFileAtomic } from './fsutil';
import { git } from './git';
import { parseFrontmatter, toFrontmatter } from './packets';
import { repoPaths } from './paths';
import { CONTEXT_TEMPLATE } from './registry';
import { AgentKind, HarnessEvent, Project, RunRecord, nowIso } from './types';

// Session summaries (spec §4.11, D14). When a run ends, a separate agent reads the condensed
// transcript, the intent packet and CONTEXT.md, and answers with the result packet body and a
// new CONTEXT.md. It runs with no tools at all, in a scratch folder: the harness writes both
// files. If it fails, a minimal result packet is written from metadata and flagged so the next
// start of the background process tries again.

export const TOOL_OUTPUT_LIMIT = 2048;
const TRANSCRIPT_LIMIT = 60_000;

export type ResultStatus = 'done' | 'partial' | 'failed' | 'cancelled';

const SECTIONS = ['Summary', 'Changes', 'Tests / verification', 'Open questions', 'Suggested next steps'] as const;

/** Transcript as plain text: messages, tool names and inputs, errors, tool output cut to 2 KB. */
export function condenseTranscript(events: HarnessEvent[], toolLimit = TOOL_OUTPUT_LIMIT): string {
  const out: string[] = [];
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… [${s.length - n} more chars]` : s);
  for (const e of events) {
    switch (e.t) {
      case 'text':
        out.push(`${e.role.toUpperCase()}: ${e.text.trim()}`);
        break;
      case 'tool_call':
        out.push(`TOOL ${e.name}: ${cut(typeof e.input === 'string' ? e.input : JSON.stringify(e.input), 400)}`);
        break;
      case 'tool_result':
        out.push(`RESULT${e.ok ? '' : ' (failed)'}: ${cut(e.output ?? '', toolLimit)}`);
        break;
      case 'error':
        out.push(`ERROR: ${e.message}`);
        break;
      case 'turn_end':
        if (e.reason !== 'done') out.push(`TURN ENDED: ${e.reason}`);
        break;
    }
  }
  let text = out.join('\n');
  // Keep the start (the task) and the end (where it got to) when a long session overflows.
  if (text.length > TRANSCRIPT_LIMIT) {
    const head = Math.floor(TRANSCRIPT_LIMIT * 0.3);
    text = `${text.slice(0, head)}\n\n… [${text.length - TRANSCRIPT_LIMIT} chars of the middle left out] …\n\n${text.slice(text.length - (TRANSCRIPT_LIMIT - head))}`;
  }
  return text;
}

export interface SummarizerInput {
  run: RunRecord;
  project: Project;
  status: ResultStatus;
  intent: string;
  context: string;
  transcript: string;
  commits: { sha: string; subject: string }[];
}

export function summarizerPrompt(i: SummarizerInput): string {
  const commits = i.commits.length ? i.commits.map((c) => `- ${c.sha} ${c.subject}`).join('\n') : '(none found)';
  return `You are the Meta-Harness summarizer. An agent has just finished a session of work on the project "${i.project.name}". Read the material below and write two things. You have no tools, and you are running in an empty scratch folder, not in the project: everything you know about the work is below. Answer with text only.

1. A result packet: what happened in this session, for the user and for the next agent.
2. The project's new CONTEXT.md: the handoff document every future agent on this project reads first. Start from the current one, keep what is still true, fold in what this session changed or decided, and drop what is no longer true. Keep its section headings. Keep it under about 80 lines.

Be concrete: file names, commands, decisions, numbers. Say plainly what was not finished or not verified. Do not invent anything the transcript doesn't show.

Answer in exactly this format, with nothing before or after it:

<<<RESULT>>>
STATUS: done | partial | failed | cancelled
## Summary
## Changes
## Tests / verification
## Open questions
## Suggested next steps
<<<CONTEXT>>>
(the full new CONTEXT.md)
<<<END>>>

The run ended as "${i.status}". Use "partial" instead of "done" if the goal was only partly met.

=== Intent packet ===
${i.intent.trim() || '(missing)'}

=== Current CONTEXT.md (keep these section headings) ===
${i.context.trim()}

=== Commits on ${i.run.branch} ===
${commits}

=== Session transcript (condensed) ===
${i.transcript || '(empty)'}
`;
}

export interface SummarizerOutput {
  status?: ResultStatus;
  /** Markdown body of the result packet (the five sections). */
  result: string;
  context: string;
}

/** Parse the summarizer's answer; throws if the markers or sections are missing. */
export function parseSummarizerOutput(text: string): SummarizerOutput {
  const m = /<<<RESULT>>>\s*([\s\S]*?)<<<CONTEXT>>>\s*([\s\S]*?)(?:<<<END>>>|$)/.exec(text);
  if (!m) throw new Error('The summarizer did not answer in the expected format.');
  let result = m[1].trim();
  const context = m[2].trim();
  let status: ResultStatus | undefined;
  const st = /^STATUS:\s*(done|partial|failed|cancelled)\b.*$/im.exec(result);
  if (st) {
    status = st[1].toLowerCase() as ResultStatus;
    result = result.replace(st[0], '').trim();
  }
  if (!/^## Summary/m.test(result)) throw new Error('The summarizer left out the Summary section.');
  if (context.length < 20) throw new Error('The summarizer returned an empty CONTEXT.md.');
  return { status, result, context: context.endsWith('\n') ? context : `${context}\n` };
}

export interface ResultMeta {
  run: RunRecord;
  status: ResultStatus;
  commits: string[];
  summarized: boolean;
}

export function renderResult(meta: ResultMeta, body: string): string {
  const { run } = meta;
  const fm: Record<string, unknown> = {
    id: run.packetId,
    title: run.title,
    status: meta.status,
    sessions: run.sessionId ? [run.sessionId] : [],
    branch: run.branch,
    commits: meta.commits,
    pr_url: run.prUrl ?? null,
    finished: nowIso(),
    agent: run.agent,
    run_id: run.runId,
  };
  if (!meta.summarized) fm.needs_summary = true;
  return `${toFrontmatter(fm)}\n# ${run.title}\n\n${body.trim()}\n`;
}

/** What gets written when the summarizer can't run: the facts we have, nothing invented. */
export function fallbackBody(run: RunRecord, status: ResultStatus, commits: { sha: string; subject: string }[], reason: string): string {
  const changes = commits.length ? commits.map((c) => `- ${c.sha} ${c.subject}`).join('\n') : '- No commits found on the branch.';
  return [
    '## Summary',
    `The run ended as **${status}**${run.outcome ? ` (${run.outcome.replace(/_/g, ' ')})` : ''}. No written summary yet: ${reason}`,
    '',
    '## Changes',
    changes,
    '',
    '## Tests / verification',
    'Not known.',
    '',
    '## Open questions',
    run.lastError ? `- Last error: ${run.lastError}` : '- None recorded.',
    '',
    '## Suggested next steps',
    '- Read the transcript in History, or summarize this run again.',
  ].join('\n');
}

export function resultStatus(run: RunRecord): ResultStatus {
  if (run.status === 'cancelled') return 'cancelled';
  if (run.status === 'failed' || run.status === 'stalled') return 'failed';
  return 'done';
}

/** The result packet file for a run, named after its intent packet (`0042-auth-fix.result.md`). */
export function resultFile(repo: string, run: RunRecord): string {
  const dir = repoPaths.packets(repo);
  let base = `${run.packetId}-task`;
  try {
    const intent = fs.readdirSync(dir).find((f) => f.startsWith(`${run.packetId}-`) && f.endsWith('.intent.md'));
    if (intent) base = intent.replace(/\.intent\.md$/, '');
  } catch {
    /* no packets dir yet */
  }
  return path.join(dir, `${base}.result.md`);
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

async function branchCommits(repo: string, run: RunRecord): Promise<{ sha: string; subject: string }[]> {
  const parse = (out: string) =>
    out
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        const [sha, ...rest] = l.split('\t');
        return { sha, subject: rest.join('\t') };
      });
  const log = (range: string) => git(repo, ['log', '--no-merges', '--format=%h%x09%s', '-n', '30', range]);
  try {
    return parse(await log(`${run.baseBranch ?? 'HEAD'}..${run.branch}`));
  } catch {
    /* the branch is gone: merged and cleaned up */
  }
  try {
    // A local finish merges with a message naming the branch; its second parent is the work.
    const merge = await git(repo, ['log', '--merges', '--format=%H', '-n', '1', '--fixed-strings', `--grep=${run.branch}`, '--all']);
    if (merge) return parse(await log(`${merge}^1..${merge}^2`));
  } catch {
    /* no merge found */
  }
  return [];
}

export interface SummarizerDeps {
  adapters: Record<AgentKind, AgentAdapter>;
  project: (run: RunRecord) => Project | undefined;
  /** Which agent and model summarize this run (D14: configurable; default the run's agent, small model). */
  choose: (run: RunRecord) => { agent: AgentKind; model?: string };
  log?: (msg: string) => void;
  /** Longest a summary may take before it's given up on. */
  timeoutMs?: number;
  onWritten?: (run: RunRecord, file: string, summarized: boolean) => void;
}

/** One summary at a time, outside the agent cap, so summaries never take a slot from real work. */
export class Summarizer {
  private queue: { run: RunRecord }[] = [];
  private busy = false;
  private queued = new Set<string>();
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly deps: SummarizerDeps) {}

  enqueue(run: RunRecord): void {
    if (this.queued.has(run.runId)) return;
    this.queued.add(run.runId);
    this.queue.push({ run });
    void this.pump();
  }

  get pending(): number {
    return this.queue.length + (this.busy ? 1 : 0);
  }

  /** Resolves once the queue is empty (tests, shutdown). */
  idle(): Promise<void> {
    if (!this.pending) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  /** Runs whose result packet still says needs_summary (the summarizer failed or never ran). */
  static needsSummary(repo: string, runIds: string[]): string[] {
    const dir = repoPaths.packets(repo);
    if (!fs.existsSync(dir)) return [];
    const flagged = new Set<string>();
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.result.md')) continue;
      const fm = parseFrontmatter(readText(path.join(dir, f)));
      if (fm.needs_summary === true && typeof fm.run_id === 'string') flagged.add(fm.run_id);
    }
    return runIds.filter((id) => flagged.has(id));
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    const next = this.queue.shift();
    if (!next) {
      this.idleWaiters.splice(0).forEach((r) => r());
      return;
    }
    this.busy = true;
    try {
      await this.summarize(next.run);
    } catch (err) {
      this.deps.log?.(`summary for ${next.run.runId} failed: ${(err as Error).message}`);
    } finally {
      this.queued.delete(next.run.runId);
      this.busy = false;
      void this.pump();
    }
  }

  /** Summarize one run and write its result packet (and CONTEXT.md when the summary worked). */
  async summarize(run: RunRecord): Promise<{ file: string; summarized: boolean }> {
    const project = this.deps.project(run);
    if (!project) throw new Error(`project ${run.projectId} is gone`);
    const repo = project.repoPath;
    const status = resultStatus(run);
    const commits = await branchCommits(repo, run);
    const file = resultFile(repo, run);
    const contextFile = repoPaths.context(repo);
    const intentFile = file.replace(/\.result\.md$/, '.intent.md');

    let output: SummarizerOutput | undefined;
    let reason = '';
    try {
      const events = readJsonl<HarnessEvent>(repoPaths.transcript(repo, run.runId));
      const context = readText(contextFile);
      const prompt = summarizerPrompt({
        run,
        project,
        status,
        intent: readText(intentFile),
        context: context.trim() ? context : CONTEXT_TEMPLATE,
        transcript: condenseTranscript(events),
        commits,
      });
      output = parseSummarizerOutput(await this.ask(run, prompt));
    } catch (err) {
      reason = (err as Error).message;
    }

    ensureDir(path.dirname(file));
    if (output) {
      writeFileAtomic(file, renderResult({ run, status: output.status ?? status, commits: commits.map((c) => c.sha), summarized: true }, output.result));
      writeFileAtomic(contextFile, output.context);
      this.deps.log?.(`summarized ${run.runId} → ${path.basename(file)}`);
    } else {
      writeFileAtomic(file, renderResult({ run, status, commits: commits.map((c) => c.sha), summarized: false }, fallbackBody(run, status, commits, reason)));
      this.deps.log?.(`summary for ${run.runId} fell back to metadata: ${reason}`);
    }
    this.deps.onWritten?.(run, file, !!output);
    return { file, summarized: !!output };
  }

  private ask(run: RunRecord, prompt: string): Promise<string> {
    const { agent, model } = this.deps.choose(run);
    return askToolless(this.deps.adapters[agent], agent, model, prompt, this.deps.timeoutMs);
  }
}

/**
 * One answer from an agent with no tools, run in a throwaway folder (D14). Used for session
 * summaries and daily summaries: the agent only writes text; the harness writes the files.
 */
export async function askToolless(adapter: AgentAdapter | undefined, agent: string, model: string | undefined, prompt: string, timeoutMs = 5 * 60_000): Promise<string> {
  if (!adapter?.capabilities.verified) throw new Error(`${agent} can't summarize yet`);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-summary-'));
  try {
    const proc = adapter.start({ cwd: scratch, prompt, model, permissionProfile: 'auto', toolless: true, tmpDir: scratch });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    let text = '';
    let error = '';
    let ended: string | undefined;
    try {
      for await (const ev of proc.events) {
        if (ev.t === 'text' && ev.role === 'assistant') text += `${ev.text}\n`;
        else if (ev.t === 'error') error = ev.message;
        else if (ev.t === 'turn_end') ended = ev.reason;
      }
    } finally {
      clearTimeout(timer);
    }
    if (ended !== 'done') throw new Error(error || `the summarizer stopped (${ended ?? 'no answer'})`);
    return text;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
