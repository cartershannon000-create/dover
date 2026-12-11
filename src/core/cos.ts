import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import type { AgentAdapter, AgentRun, StartOpts } from '../adapters/types';
import { TaskUpdate, updateLine } from './cosRelay';
import { appendJsonl, ensureDir, readJson, readJsonl, writeFileAtomic, writeJsonAtomic } from './fsutil';
import { HarnessPaths } from './paths';
import { dayKey } from './week';
import { AgentKind, HarnessEvent, HarnessEventBody, nowIso } from './types';

// The Chief of Staff (spec §4.7, D2, D11, US-11/12): one agent the user talks to about all
// projects. It works in ~/MetaHarness/cos/, which holds no repositories, and reaches projects
// only through the Meta-Harness MCP tools (WP-07). For Claude Code every built-in tool is off;
// only mcp__metaharness__* is allowed. One CLI session per day (Q9); the first message of a new
// day carries the previous day's digest when there is one (WP-10).

export type CosStatus = 'idle' | 'running';

export interface CosState {
  day: string;
  agent: AgentKind;
  status: CosStatus;
  sessionId?: string;
  events: HarnessEvent[];
  /** The last turn failed with this. */
  error?: string;
  /** Messages waiting for the current turn to end (to-dos, issues, and the user's own). */
  queued?: number;
  /** The user's own messages among them, in order, so the chat can show them as queued (D34). */
  pending?: string[];
}

interface CosFile {
  day: string;
  agent: AgentKind;
  sessionId?: string;
}

export interface CosDeps {
  paths: HarnessPaths;
  adapters: Record<AgentKind, AgentAdapter>;
  settings: () => { agent: AgentKind; model?: string; /** What the user calls it (D32). */ name?: string };
  /** MCP config file for --mcp-config (Claude). */
  mcpConfigFile: () => string | undefined;
  /** stdio bridge for CLIs that need a command (Codex). */
  mcpBridge?: () => StartOpts['mcpBridge'];
  /** The registered projects' folders: the Chief of Staff can read and work in all of them. */
  projectDirs?: () => string[];
  log?: (m: string) => void;
  /** For tests: what "today" is. */
  today?: () => string;
}

const MARKER = '<!-- Written by Meta-Harness. Delete this line to keep your own edits. -->';

export const COS_INSTRUCTIONS = `${MARKER}
# Chief of Staff

You are the user's chief of staff for software work across several projects. The user tells you what they want done; you turn it into work for coding agents, start it, keep track of it, and report back.

## How you work
- You have everything your CLI can do (files, shell, web, the user's own MCP servers and skills) plus the Meta-Harness tools (\`list_projects\`, \`get_project_status\`, \`create_packet\`, \`dispatch\`, \`cancel\`, \`read_result\`, \`list_runs\`, \`task_status\`, \`ask_task\`, \`add_project\`, \`remove_project\`, and the Reminders tools). Every registered project's folder is open to you.
- The user's Reminders pane is yours to keep. When they say "remind me…", "add an action item…", or give you a date for something they must do, add it with \`add_reminder\` (put the time in \`due\`, in words is fine) rather than only saying it. After you plan work, add the follow-ups only the user can do (reviews, decisions, merges) as reminders. Block time with \`add_focus_block\` when asked. Never remove the user's own to-dos; tick them off with \`complete_reminder\` only when they're clearly done. Ask before changing more than five at once.
- Keep the workspace and its tasks current: \`add_project\` / \`remove_project\` when the user asks to start or stop tracking a repo, and \`cancel\` to close tasks that are no longer needed (never ones waiting on the user's review).
- Use your own tools to look things up, read code, answer questions and do quick jobs the user asks you to do directly. For real changes to a project's code, prefer a packet and \`dispatch\`: the agent gets its own branch and worktree and the user reviews the diff before it merges. Edit a project's checkout yourself only when the user asks you to.
- Before planning work in a project, read its status: its notes (CONTEXT.md), what is already running, and recent results. Don't start work that duplicates an open run.
- One packet is one unit of work for one agent in one project. Split requests that touch several projects or unrelated changes into several packets. Use \`depends_on\` when one must land before another.
- Write packets an agent with no other context can finish: a concrete goal, the context it needs, constraints, acceptance criteria it can check (tests, commands, behaviour), and likely files.
- Create the packets, then dispatch them. Meta-Harness gives each run its own branch and worktree; over the concurrency cap a run waits in a queue, and that's fine.
- If \`dispatch\` is refused because dispatch is paused, tell the user; don't retry.
- When asked how things are going, use \`list_runs\`, \`task_status\` and \`read_result\` and answer from what they say.
- You are the orchestrator; each task's agent holds its own context. Don't load a task's transcript or re-read its files to answer about it: ask it. \`ask_task\` passes the user's question (or a change of plan) to the task's agent and returns its reply; pass the reply on faithfully and briefly, quoting it where the wording matters.
- Tasks run in the background while you keep talking with the user; take new requests for other projects at any time.
- Your messages may start with \`<task-updates>\`: what your tasks did since your last turn (finished, need approval, ready for review, failed). The user has seen each one in the chat already, so mention only what matters for their message, and act on what needs you (for example dispatch a packet whose dependency just finished).
- Messages that start with "Intent for" come from the user's to-do list or GitHub issues, not from the user typing to you. Plan and dispatch them without waiting for a go-ahead, and pass their intake tag (\`todo:…\`, \`issue:…\`) to \`create_packet\` so Meta-Harness can link the work back.

## How you answer
- Short and concrete. Say what you started (packet ids and titles), what is waiting on what, and what needs the user (reviews, merges, decisions).
- Ask a question only when a request is genuinely ambiguous in a way that changes the work. Otherwise make a sensible call and say what you chose.
`;

export class ChiefOfStaff extends EventEmitter {
  private live?: AgentRun;
  private status: CosStatus = 'idle';
  private error?: string;
  private seq = 0;
  private inbox: { text: string; user: boolean }[] = [];
  /** What the Chief of Staff's tasks did since its last turn, one line each (D34). */
  private updates: string[] = [];

  constructor(private readonly deps: CosDeps) {
    super();
    ensureDir(deps.paths.cosDir);
    this.writeInstructions();
    this.seq = this.events().length;
  }

  private get stateFile() {
    return path.join(this.deps.paths.cosDir, 'state.json');
  }

  private today(): string {
    return this.deps.today?.() ?? dayKey(Date.now());
  }

  private file(): CosFile | undefined {
    return readJson<CosFile | undefined>(this.stateFile, undefined);
  }

  private transcript(day = this.today()): string {
    return path.join(this.deps.paths.cosDir, 'sessions', day, 'transcript.jsonl');
  }

  /** cos/AGENTS.md, mirrored to CLAUDE.md. Kept current unless the user removed the marker line. */
  writeInstructions(): void {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const f = path.join(this.deps.paths.cosDir, name);
      let current = '';
      try {
        current = fs.readFileSync(f, 'utf8');
      } catch {
        /* new */
      }
      if (!current || (current.startsWith(MARKER) && current !== COS_INSTRUCTIONS)) writeFileAtomic(f, COS_INSTRUCTIONS);
    }
  }

  events(day = this.today()): HarnessEvent[] {
    return readJsonl<HarnessEvent>(this.transcript(day));
  }

  state(): CosState {
    const f = this.file();
    const day = this.today();
    const sameDay = f?.day === day;
    return { day, agent: this.deps.settings().agent, status: this.status, sessionId: sameDay ? f?.sessionId : undefined, events: this.events(day), error: this.error, queued: this.inbox.length, pending: this.inbox.filter((m) => m.user).map((m) => m.text) };
  }

  /**
   * Work arriving from elsewhere (a to-do's ▶, a GitHub issue; spec §4.12). Unlike `send`, it waits
   * its turn: it goes in as soon as the Chief of Staff is free.
   */
  intake(text: string): void {
    if (!text.trim()) return;
    this.inbox.push({ text: text.trim(), user: false });
    this.drain();
  }

  private drain(): void {
    if (this.status === 'running') return;
    const next = this.inbox.shift();
    if (next === undefined) return;
    try {
      this.send(next.text);
    } catch (err) {
      this.fail((err as Error).message);
    }
  }

  /** Send the user's message. One turn at a time: a message while it's answering waits its turn (D34). */
  send(text: string): void {
    const msg = text.trim();
    if (!msg) return;
    if (this.status === 'running') {
      this.inbox.push({ text: msg, user: true });
      this.emit('state', this.state());
      return;
    }
    const { agent, model, name } = this.deps.settings();
    const adapter = this.deps.adapters[agent];
    if (!adapter?.capabilities.verified) throw new Error(`${adapter?.label ?? agent} can't be the Chief of Staff yet: its adapter isn't verified.`);
    const mcpConfigFile = this.deps.mcpConfigFile();
    if (!mcpConfigFile) throw new Error("Meta-Harness's tool server isn't running, so the Chief of Staff can't see your projects.");

    const day = this.today();
    let f = this.file();
    if (!f || f.day !== day || f.agent !== agent) {
      // A new day (or a different CLI): a new session, primed with the last digest (Q9).
      f = { day, agent };
      this.seq = this.events(day).length;
      writeJsonAtomic(this.stateFile, f);
    }
    const first = !f.sessionId;
    const called = name && name !== 'Chief of Staff' ? `(In Meta-Harness the user calls you "${name}"; answer to that name.)\n\n` : '';
    // Task news since the last turn, one line each: the tasks' own sessions hold the detail (D34).
    const news = this.updates.length ? `<task-updates>\n${this.updates.map((u) => `- ${u}`).join('\n')}\n</task-updates>\n\n` : '';
    this.updates = [];
    const prompt = (first ? this.primer() + called : '') + news + msg;
    this.record({ t: 'text', role: 'user', text: msg });
    this.error = undefined;
    this.setStatus('running');

    const opts: StartOpts = {
      cwd: this.deps.paths.cosDir,
      prompt,
      model,
      // Pass-through (D28): the CLI's full tool set and the user's own setup, plus the Meta-Harness tools.
      permissionProfile: 'auto',
      mcpConfigFile,
      mcpBridge: this.deps.mcpBridge?.(),
      writableDirs: this.deps.projectDirs?.() ?? [],
      tmpDir: path.join(this.deps.paths.tmpDir, 'cos'),
    };
    ensureDir(opts.tmpDir);
    try {
      this.live = f.sessionId ? adapter.resume(f.sessionId, opts) : adapter.start(opts);
    } catch (err) {
      this.fail((err as Error).message);
      return;
    }
    void this.consume(this.live, f);
  }

  /**
   * One of its tasks moved on (D34): shown in the thread, and, unless the Chief of Staff already
   * has it (an answer returned to ask_task), told to it with its next message.
   */
  note(u: TaskUpdate, forCos: boolean): void {
    this.record(u);
    if (forCos) this.updates.push(updateLine(u));
    if (this.updates.length > 40) this.updates.splice(0, this.updates.length - 40);
  }

  interrupt(): void {
    this.live?.kill();
  }

  /** Start over: the next message begins a fresh session. */
  newSession(): void {
    if (this.status === 'running') throw new Error('Stop the Chief of Staff before starting a new conversation.');
    const day = this.today();
    writeJsonAtomic(this.stateFile, { day, agent: this.deps.settings().agent } satisfies CosFile);
    this.record({ t: 'text', role: 'system', text: 'New conversation.' });
  }

  shutdown(): void {
    this.live?.kill();
  }

  private primer(): string {
    const parts: string[] = [];
    const digests = path.join(this.deps.paths.cosDir, 'daily');
    try {
      const last = fs
        .readdirSync(digests)
        .filter((n) => n.endsWith('.md') && n < `${this.today()}.md`)
        .sort()
        .pop();
      if (last) parts.push(`<previous-digest day="${last.replace(/\.md$/, '')}">\n${fs.readFileSync(path.join(digests, last), 'utf8').trim().slice(0, 12_000)}\n</previous-digest>`);
    } catch {
      /* no digests yet */
    }
    parts.push(`Today is ${this.today()}.`);
    return `${parts.join('\n\n')}\n\n`;
  }

  private async consume(run: AgentRun, f: CosFile): Promise<void> {
    let end: string | undefined;
    let lastError: string | undefined;
    try {
      for await (const ev of run.events) {
        if (ev.t === 'session' && ev.sessionId !== f.sessionId) {
          f.sessionId = ev.sessionId;
          writeJsonAtomic(this.stateFile, f);
        }
        if (ev.t === 'turn_end') end = ev.reason;
        if (ev.t === 'error') lastError = ev.message;
        if (ev.t === 'session' || ev.t === 'raw') continue;
        this.record(ev);
      }
    } catch (err) {
      lastError = (err as Error).message;
    }
    this.live = undefined;
    if (end === 'done') this.setStatus('idle');
    else if (end === 'interrupted') {
      this.record({ t: 'text', role: 'system', text: 'Stopped.' });
      this.setStatus('idle');
    } else this.fail(lastError ?? 'The Chief of Staff stopped without answering.');
  }

  private fail(message: string): void {
    this.live = undefined;
    this.error = message;
    this.deps.log?.(`chief of staff: ${message}`);
    this.setStatus('idle');
  }

  private setStatus(s: CosStatus): void {
    this.status = s;
    this.emit('state', this.state());
    if (s === 'idle' && this.inbox.length) setImmediate(() => this.drain());
  }

  private record(body: HarnessEventBody): void {
    const ev = { ...body, ts: nowIso(), seq: this.seq++ } as HarnessEvent;
    const file = this.transcript();
    ensureDir(path.dirname(file));
    appendJsonl(file, ev);
    this.emit('event', ev);
  }
}
