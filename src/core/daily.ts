import * as fs from 'fs';
import * as path from 'path';
import { ensureDir, readJson, writeFileAtomic, writeJsonAtomic } from './fsutil';
import { parseFrontmatter } from './packets';
import { HarnessPaths, repoPaths } from './paths';
import { Project, RunRecord, TERMINAL_STATUSES } from './types';
import { dayKey } from './week';

/**
 * Daily summaries (spec §4.11, D15). At `metaharness.daily.time`, or on **Close Day**: each
 * project with work finished that day gets `.metaharness/daily/<day>.md`, then the cross-project
 * digest `cos/daily/<day>.md` is written from those (the Chief of Staff starts the next day from it).
 * Re-running a day overwrites its files. Missed days are caught up, up to 7 back.
 */

export interface DayResult {
  projectId: string;
  id: string;
  title: string;
  status: string;
  finished: string;
  prUrl?: string;
  /** The result packet's text without frontmatter, cut to a few KB. */
  body: string;
}

const BODY_MAX = 3000;
export const CATCH_UP_DAYS = 7;

/** Result packets in one repo, with the day each finished on (local time). */
export function results(repo: string, projectId: string): (DayResult & { day: string })[] {
  const dir = repoPaths.packets(repo);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.result.md'));
  } catch {
    return [];
  }
  const out: (DayResult & { day: string })[] = [];
  for (const n of names) {
    try {
      const text = fs.readFileSync(path.join(dir, n), 'utf8');
      const fm = parseFrontmatter(text);
      const finished = typeof fm.finished === 'string' ? fm.finished : undefined;
      if (!finished || Number.isNaN(Date.parse(finished))) continue;
      const body = text.replace(/^---[\s\S]*?---\s*/, '').trim();
      out.push({
        projectId,
        id: String(fm.id ?? n.split('-')[0]),
        title: String(fm.title ?? n),
        status: String(fm.status ?? 'done'),
        finished,
        prUrl: typeof fm.pr_url === 'string' ? fm.pr_url : undefined,
        body: body.length > BODY_MAX ? `${body.slice(0, BODY_MAX)}\n…` : body,
        day: dayKey(Date.parse(finished)),
      });
    } catch {
      /* unreadable packet: skip */
    }
  }
  return out.sort((a, b) => a.finished.localeCompare(b.finished));
}

export const projectDailyFile = (repo: string, day: string) => path.join(repoPaths.daily(repo), `${day}.md`);
export const digestFile = (paths: HarnessPaths, day: string) => path.join(paths.cosDir, 'daily', `${day}.md`);

const longDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

const DAILY_START = '<<<DAILY>>>';

/** What the model wrote after the marker, or all of it; code fences around the whole answer dropped. */
function answerBody(text: string): string {
  const i = text.indexOf(DAILY_START);
  const body = (i >= 0 ? text.slice(i + DAILY_START.length) : text).trim();
  return body.replace(/^```(?:markdown|md)?\n([\s\S]*?)\n```$/, '$1').trim();
}

export function projectDailyPrompt(project: Pick<Project, 'name'>, day: string, items: DayResult[]): string {
  const packets = items.map((r) => `<result id="${r.id}" status="${r.status}" finished="${r.finished}"${r.prUrl ? ` pr="${r.prUrl}"` : ''}>\n${r.body}\n</result>`).join('\n\n');
  return `You write the end-of-day summary for one software project, from the result packets of the work agents finished that day. You have no tools. Answer with ${DAILY_START} on its own line, then the summary in Markdown, and nothing else.

Project: ${project.name}
Day: ${longDay(day)}

Use these sections, leaving out any with nothing in them:
## Done
One bullet per task that landed: what changed, in plain words, with its packet id. Mention pull requests.
## Not finished
Tasks that failed, were cancelled or stopped partway, and why.
## Open questions
Decisions or reviews that need the user.
## Tomorrow
The next steps the results point to.

Be brief and concrete. Use only what the packets say, and say it plainly: don't add doubts about what wasn't checked unless a packet raises them.

${packets}`;
}

export function digestPrompt(day: string, dailies: { project: string; text: string }[], open: { project: string; title: string; status: string }[]): string {
  const parts = dailies.map((d) => `<project name="${d.project}">\n${d.text}\n</project>`).join('\n\n');
  const running = open.length ? open.map((o) => `- ${o.project}: ${o.title} (${o.status.replace(/_/g, ' ')})`).join('\n') : '- Nothing.';
  return `You write the cross-project digest that closes the user's working day. A chief-of-staff agent reads it tomorrow morning to pick up where things stand. You have no tools. Answer with ${DAILY_START} on its own line, then the digest in Markdown, and nothing else.

Day: ${longDay(day)}

Sections:
## The day in brief
Two or three sentences across all projects.
## By project
One short paragraph or a few bullets per project.
## Waiting on the user
Reviews, merges, pull requests and decisions, with packet ids.
## Tomorrow
The most useful next steps, in order.

Be brief and concrete. Use only what is below, and say it plainly: don't add doubts about what wasn't checked unless a project summary raises them. The user merges work; don't credit merges to "the system".

Each project's summary for the day:
${parts}

Still open at the end of the day:
${running}`;
}

/** Written when no model can summarize: the facts, listed. */
export function fallbackProjectDaily(items: DayResult[]): string {
  const line = (r: DayResult) => {
    const summary = /## Summary\s*\n+([^\n#][^\n]*)/.exec(r.body)?.[1]?.trim();
    return `- **${r.title}** (${r.id}, ${r.status})${r.prUrl ? ` [PR](${r.prUrl})` : ''}${summary ? `: ${summary}` : ''}`;
  };
  const done = items.filter((r) => r.status === 'done');
  const other = items.filter((r) => r.status !== 'done');
  return [done.length ? `## Done\n${done.map(line).join('\n')}` : '', other.length ? `## Not finished\n${other.map(line).join('\n')}` : ''].filter(Boolean).join('\n\n');
}

export function fallbackDigest(dailies: { project: string; text: string; count: number }[], open: { project: string; title: string; status: string }[]): string {
  const total = dailies.reduce((n, d) => n + d.count, 0);
  return [
    `## The day in brief\n${total} task${total === 1 ? '' : 's'} finished across ${dailies.length} project${dailies.length === 1 ? '' : 's'}.`,
    `## By project\n${dailies.map((d) => `### ${d.project}\n${d.text}`).join('\n\n')}`,
    `## Still open\n${open.length ? open.map((o) => `- ${o.project}: ${o.title} (${o.status.replace(/_/g, ' ')})`).join('\n') : '- Nothing.'}`,
  ].join('\n\n');
}

export interface DailyDeps {
  paths: HarnessPaths;
  projects: () => Project[];
  runs: () => RunRecord[];
  /** One answer from a toolless model; absent (or failing) means the listed fallback is written. */
  ask?: (prompt: string) => Promise<string>;
  /** `HH:MM`, local time. */
  time: () => string;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface DayClosed {
  day: string;
  /** Per-project files written. */
  files: string[];
  /** The digest, when anything finished that day. */
  digest?: string;
}

interface RunsFile {
  /** Day → when its summaries were last written. */
  written: Record<string, string>;
}

export class DailySummaries {
  private running?: Promise<DayClosed>;

  constructor(private readonly deps: DailyDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private get stateFile(): string {
    return path.join(this.deps.paths.cosDir, 'daily', 'written.json');
  }

  private written(): Record<string, string> {
    return readJson<RunsFile>(this.stateFile, { written: {} }).written ?? {};
  }

  /** When the day's automatic run is due: that day at the configured time. */
  private timeOf(day: string): number {
    const [h, m] = /^(\d{1,2}):(\d{2})$/.exec(this.deps.time().trim())?.slice(1).map(Number) ?? [18, 0];
    const d = new Date(`${day}T00:00:00`);
    d.setHours(Math.min(h, 23), Math.min(m, 59), 0, 0);
    return d.getTime();
  }

  /** Results grouped by the day they finished. */
  private byDay(): Map<string, DayResult[]> {
    const out = new Map<string, DayResult[]>();
    for (const p of this.deps.projects()) {
      for (const r of results(p.repoPath, p.id)) {
        const list = out.get(r.day) ?? [];
        list.push(r);
        out.set(r.day, list);
      }
    }
    return out;
  }

  /**
   * Days whose summaries should be (re)written now: today once its time has passed, and up to 7
   * earlier days with work finished after their summaries were last written (or never written).
   */
  due(): string[] {
    const now = this.now();
    const today = dayKey(now);
    const written = this.written();
    const byDay = this.byDay();
    const out: string[] = [];
    for (let i = CATCH_UP_DAYS; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const day = dayKey(d);
      const items = byDay.get(day);
      if (!items?.length) continue;
      const last = written[day] ? Date.parse(written[day]) : undefined;
      const newer = last === undefined || items.some((r) => Date.parse(r.finished) > last);
      if (day === today) {
        if (now >= this.timeOf(day) && (last === undefined || last < this.timeOf(day)) && newer) out.push(day);
      } else if (newer) out.push(day);
    }
    return out;
  }

  /** Write every due day, oldest first. */
  async catchUp(): Promise<DayClosed[]> {
    const done: DayClosed[] = [];
    for (const day of this.due()) done.push(await this.closeDay(day));
    return done;
  }

  /** Write (or rewrite) one day's summaries. One at a time; a second call waits for the first. */
  async closeDay(day = dayKey(this.now())): Promise<DayClosed> {
    while (this.running) await this.running.catch(() => undefined);
    this.running = this.write(day);
    try {
      return await this.running;
    } finally {
      this.running = undefined;
    }
  }

  private async write(day: string): Promise<DayClosed> {
    const byDay = this.byDay().get(day) ?? [];
    const projects = this.deps.projects();
    const files: string[] = [];
    const dailies: { project: string; text: string; count: number }[] = [];
    for (const p of projects) {
      const items = byDay.filter((r) => r.projectId === p.id);
      if (!items.length) continue;
      const text = (await this.answer(projectDailyPrompt(p, day, items), `${p.name} ${day}`)) ?? fallbackProjectDaily(items);
      const file = projectDailyFile(p.repoPath, day);
      ensureDir(path.dirname(file));
      writeFileAtomic(file, `# ${p.name} · ${longDay(day)}\n\n${text}\n`);
      files.push(file);
      dailies.push({ project: p.name, text, count: items.length });
    }
    let digest: string | undefined;
    if (dailies.length) {
      const name = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
      const open = this.deps
        .runs()
        .filter((r) => !TERMINAL_STATUSES.includes(r.status) && r.status !== 'failed')
        .map((r) => ({ project: name(r.projectId), title: r.title, status: r.status }));
      const text = (await this.answer(digestPrompt(day, dailies, open), `digest ${day}`)) ?? fallbackDigest(dailies, open);
      digest = digestFile(this.deps.paths, day);
      ensureDir(path.dirname(digest));
      writeFileAtomic(digest, `# ${longDay(day)}\n\n${text}\n`);
    }
    const written = this.written();
    written[day] = new Date(this.now()).toISOString();
    ensureDir(path.dirname(this.stateFile));
    writeJsonAtomic(this.stateFile, { written } satisfies RunsFile);
    this.deps.log?.(`daily summaries for ${day}: ${files.length} project(s)${digest ? ' + digest' : ''}`);
    return { day, files, digest };
  }

  private async answer(prompt: string, what: string): Promise<string | undefined> {
    if (!this.deps.ask) return undefined;
    try {
      const body = answerBody(await this.deps.ask(prompt));
      return body || undefined;
    } catch (err) {
      this.deps.log?.(`daily summary (${what}) fell back to a list: ${(err as Error).message}`);
      return undefined;
    }
  }
}
