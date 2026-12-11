import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HarnessEventBody } from '../core/types';
import { CursorMcpInstall, installCursorMcp } from './cursorMcp';
import { LineParser, ProcessSpec, resolveBinary, runCapture, runProcess } from './process';
import { AdapterSettings, AgentAdapter, AgentRun, DetectResult, StartOpts } from './types';

const MAX_TOOL_OUTPUT = 4000;
const BIN_NAMES = ['cursor-agent', 'agent'];

/** "shellToolCall" → "shell". The one key in a tool_call payload that ends in ToolCall. */
function toolKind(toolCall: Record<string, any>): { kind: string; body: Record<string, any> } | undefined {
  const key = Object.keys(toolCall ?? {}).find((k) => k.endsWith('ToolCall'));
  return key ? { kind: key.slice(0, -'ToolCall'.length), body: toolCall[key] ?? {} } : undefined;
}

/**
 * The name shown for a call. An MCP call (`mcpToolCall`, WP-28) becomes `mcp__<server>__<tool>`,
 * the name Claude uses, so the Meta-Harness tools read the same whichever CLI called them.
 */
function toolName(kind: string, args: Record<string, any> = {}): string {
  if (kind === 'mcp' && args.toolName) return `mcp__${args.providerIdentifier ?? args.serverIdentifier ?? 'mcp'}__${args.toolName}`;
  return kind;
}

/** The input worth keeping. Shell args carry Cursor's own parse of the command; keep what a person reads. */
function toolInput(kind: string, args: Record<string, any> = {}): unknown {
  if (kind === 'shell') return { command: args.command, description: args.description, workingDirectory: args.workingDirectory || undefined };
  if (kind === 'edit') return { path: args.path };
  if (kind === 'mcp') return args.args ?? {};
  if (kind === 'getMcpTools') return { server: args.server, tool: args.toolName, pattern: args.pattern };
  return args;
}

/**
 * A completed call's result (WP-05 fixtures): `success`; `failure` (a shell command that exited
 * non-zero); `error{errorMessage}` (e.g. a missing file); `rejected` (shell without --force).
 */
function toolOutcome(kind: string, result: Record<string, any> | undefined): { ok: boolean; output?: string } {
  if (!result) return { ok: false };
  if (result.success) {
    const s = result.success;
    let out: unknown;
    if (kind === 'shell') out = s.interleavedOutput ?? [s.stdout, s.stderr].filter(Boolean).join('\n');
    else if (kind === 'read') out = s.content;
    else if (kind === 'edit') out = s.diffString ?? s.message;
    else if (kind === 'mcp') {
      // {content:[{text:{text}}], isError} (WP-28 fixtures)
      out = (s.content ?? []).map((c: any) => (typeof c?.text === 'string' ? c.text : c?.text?.text ?? '')).join('\n');
      if (s.isError) return { ok: false, output: String(out).slice(0, MAX_TOOL_OUTPUT) };
    } else if (kind === 'getMcpTools') out = s.content;
    else out = JSON.stringify(s);
    return { ok: true, output: out === undefined ? undefined : String(out).slice(0, MAX_TOOL_OUTPUT) };
  }
  if (result.failure) {
    const f = result.failure;
    const out = String(f.interleavedOutput || [f.stdout, f.stderr].filter(Boolean).join('\n') || '');
    return { ok: false, output: `${out}${out ? '\n' : ''}exit code ${f.exitCode ?? '?'}`.slice(0, MAX_TOOL_OUTPUT) };
  }
  if (result.error) return { ok: false, output: String(result.error.errorMessage ?? JSON.stringify(result.error)).slice(0, MAX_TOOL_OUTPUT) };
  if (result.rejected) {
    const r = result.rejected;
    return { ok: false, output: `Rejected${r.command ? `: ${r.command}` : ''}${r.reason ? ` (${r.reason})` : ''}` };
  }
  return { ok: false, output: JSON.stringify(result).slice(0, MAX_TOOL_OUTPUT) };
}

/**
 * Parser for `cursor-agent -p --output-format stream-json` (verified in WP-05, CLI 2026.12.10):
 *   system/init → user (the prompt echoed) → [thinking delta… completed] → tool_call started/completed
 *   → assistant{text} → … → result{usage}
 * After a dropped connection Cursor reconnects (connection/retry events) and replays the current
 * step, so the same call_id can start and complete twice: each is reported once.
 */
export class CursorParser implements LineParser {
  private called = new Set<string>();
  private finished = new Set<string>();
  private thinking = '';

  parse(input: unknown): HarnessEventBody[] {
    const o = input as Record<string, any>;
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init') return [{ t: 'session', sessionId: o.session_id, model: o.model }];
        return [{ t: 'raw', line: JSON.stringify(o).slice(0, 2000) }];
      case 'user':
        return []; // the prompt, echoed back
      case 'assistant': {
        const out: HarnessEventBody[] = [];
        for (const c of o.message?.content ?? []) if (c.type === 'text' && c.text) out.push({ t: 'text', role: 'assistant', text: c.text });
        return out;
      }
      case 'thinking':
        if (o.subtype === 'delta') {
          this.thinking += String(o.text ?? '');
          return [];
        }
        if (o.subtype === 'completed') {
          const text = this.thinking.trim();
          this.thinking = '';
          return text ? [{ t: 'thinking', text }] : [];
        }
        return [];
      case 'tool_call':
        return this.toolCall(o);
      case 'connection':
        return [];
      case 'retry':
        this.thinking = ''; // the replayed step streams its reasoning again
        return [];
      case 'result': {
        const out: HarnessEventBody[] = [{ t: 'usage', inputTokens: o.usage?.inputTokens, outputTokens: o.usage?.outputTokens }];
        const ok = o.subtype === 'success' && !o.is_error;
        if (!ok) out.push({ t: 'error', message: String(o.result ?? o.subtype ?? 'Cursor reported an error') });
        out.push({ t: 'turn_end', reason: ok ? 'done' : 'error' });
        return out;
      }
      default:
        return [{ t: 'raw', line: JSON.stringify(o).slice(0, 2000) }];
    }
  }

  private toolCall(o: Record<string, any>): HarnessEventBody[] {
    const id = String(o.call_id ?? o.tool_call?.toolCallId ?? '');
    const tk = toolKind(o.tool_call);
    if (!id || !tk) return [{ t: 'raw', line: JSON.stringify(o).slice(0, 2000) }];
    const out: HarnessEventBody[] = [];
    if (!this.called.has(id)) {
      this.called.add(id);
      out.push({ t: 'tool_call', id, name: toolName(tk.kind, tk.body.args), input: toolInput(tk.kind, tk.body.args) });
    }
    if (o.subtype === 'completed' && !this.finished.has(id)) {
      this.finished.add(id);
      out.push({ t: 'tool_result', id, ...toolOutcome(tk.kind, tk.body.result) });
    }
    return out;
  }
}

function hintFor(message: string): string {
  if (/authentication required|api key is invalid/i.test(message)) {
    return `${message}\n→ Run \`cursor-agent login\` in a terminal, then resume this run.`;
  }
  return message;
}

/**
 * Failures before the stream starts (signed out, a bad --model) print to stderr and exit 1, which
 * runProcess turns into an error event (WP-05 captures). Add the sign-in hint where it applies.
 */
export function withHints(run: AgentRun): AgentRun {
  async function* events(): AsyncIterable<HarnessEventBody> {
    for await (const ev of run.events) yield ev.t === 'error' ? { t: 'error', message: hintFor(ev.message) } : ev;
  }
  return {
    events: events(),
    kill: () => run.kill(),
    get pid() {
      return run.pid;
    },
  };
}

/** ~/.cursor/projects/<cwd as a slug>/agent-transcripts/<id>/<id>.jsonl (WP-05). The slug isn't documented, so search. */
export function cursorNativePath(sessionId: string): string | undefined {
  const root = path.join(os.homedir(), '.cursor', 'projects');
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, 'agent-transcripts', sessionId, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch {
    /* no projects dir */
  }
  return undefined;
}

export class CursorAdapter implements AgentAdapter {
  readonly kind = 'cursor' as const;
  readonly label = 'Cursor Agent';
  /**
   * Verified: headless turns, tool calls, resume (WP-05); the Meta-Harness tools through a
   * per-run .cursor/mcp.json and the stdio bridge (WP-28, D36). Not proven: permission routing
   * (Cursor has no permission-prompt tool: without --force shell commands are rejected outright,
   * never asked about) and multi-turn stdin.
   */
  readonly capabilities = { mcp: true, permissionRouting: false, multiTurnStdin: false, resume: true, verified: true };

  constructor(private readonly settings: () => AdapterSettings) {}

  private bin(): string {
    const b = resolveBinary(BIN_NAMES, this.settings().path || undefined);
    if (!b) throw new Error('cursor-agent not found. Install it (curl https://cursor.com/install -fsS | bash) or set metaharness.agents.cursor.path.');
    return b;
  }

  async detect(): Promise<DetectResult> {
    const binPath = resolveBinary(BIN_NAMES, this.settings().path || undefined);
    if (!binPath) return { installed: false, note: 'Install: curl https://cursor.com/install -fsS | bash' };
    const v = await runCapture(binPath, ['--version']);
    // `status` exits 0 signed in or out; only its JSON says which (WP-05).
    const s = await runCapture(binPath, ['status', '--format', 'json']);
    let loggedIn: boolean | undefined;
    try {
      loggedIn = JSON.parse(s.stdout).isAuthenticated === true;
    } catch {
      loggedIn = undefined;
    }
    return {
      installed: true,
      binPath,
      version: v.stdout.trim().split(/\r?\n/)[0],
      loggedIn,
      note: loggedIn === false ? 'Run `cursor-agent login`' : undefined,
    };
  }

  /**
   * --trust: otherwise a new folder stops on Cursor's Workspace Trust prompt. 'auto' adds --force,
   * which runs shell commands; without it they are rejected (file edits still go through). Cursor
   * has no "no tools" switch, so the summarizer uses ask mode (read-only).
   */
  private args(opts: StartOpts): string[] {
    const a = ['-p', '--output-format', 'stream-json', '--trust'];
    if (opts.toolless) a.push('--mode', 'ask');
    else if (opts.permissionProfile === 'auto') a.push('--force');
    if (opts.model) a.push('--model', opts.model);
    for (const d of opts.writableDirs ?? []) a.push('--add-dir', d);
    return a;
  }

  /** Cursor has no system-prompt flag; the handoff preamble is prepended on the first turn. */
  private prompt(opts: StartOpts): string {
    return opts.systemAppend ? `<harness-context>\n${opts.systemAppend}\n</harness-context>\n\n${opts.prompt}` : opts.prompt;
  }

  /** The prompt goes on stdin (no positional prompt), so long prompts dodge Windows argv limits. */
  startSpec(opts: StartOpts): ProcessSpec {
    return { cmd: this.bin(), args: this.args(opts), cwd: opts.cwd, stdinText: this.prompt(opts), useWsl: this.settings().useWsl };
  }

  resumeSpec(sessionId: string, opts: StartOpts): ProcessSpec {
    return { cmd: this.bin(), args: [...this.args(opts), '--resume', sessionId], cwd: opts.cwd, stdinText: this.prompt(opts), useWsl: this.settings().useWsl };
  }

  start(opts: StartOpts): AgentRun {
    return this.launch(opts, (env) => ({ ...this.startSpec(opts), env }));
  }

  resume(sessionId: string, opts: StartOpts): AgentRun {
    return this.launch(opts, (env) => ({ ...this.resumeSpec(sessionId, opts), env }));
  }

  /**
   * With `scopedBridge`, first give the run's folder the Meta-Harness tools (cursorMcp.ts), then
   * run, then put the folder back however the run ends: done, failed, or killed.
   */
  private launch(opts: StartOpts, spec: (env: Record<string, string>) => ProcessSpec): AgentRun {
    const bridge = opts.toolless || this.settings().useWsl ? undefined : opts.scopedBridge;
    if (!bridge) return withHints(runProcess(spec({}), new CursorParser()));
    const bin = this.bin();
    let inner: AgentRun | undefined;
    let killed = false;
    async function* events(): AsyncIterable<HarnessEventBody> {
      let tools: CursorMcpInstall | undefined;
      try {
        // ask/plan runs don't pass --force, so Cursor would reject the tools' calls unless allowed.
        tools = await installCursorMcp(opts.cwd, bridge!, { bin, allowTools: opts.permissionProfile !== 'auto' });
      } catch (err) {
        yield { t: 'text', role: 'system', text: `Couldn't give Cursor the Meta-Harness tools: ${(err as Error).message}` };
      }
      try {
        for (const note of tools?.notes ?? []) yield { t: 'text', role: 'system', text: note };
        if (killed) {
          yield { t: 'turn_end', reason: 'interrupted' };
          return;
        }
        inner = withHints(runProcess(spec(tools?.env ?? {}), new CursorParser()));
        yield* inner.events;
      } finally {
        tools?.cleanup();
      }
    }
    return {
      events: events(),
      kill: () => {
        killed = true;
        inner?.kill();
      },
      get pid() {
        return inner?.pid;
      },
    };
  }

  async terminalCommand(sessionId: string) {
    return { cmd: this.bin(), args: ['--resume', sessionId] };
  }

  nativeSessionPath(sessionId: string) {
    return cursorNativePath(sessionId);
  }
}
