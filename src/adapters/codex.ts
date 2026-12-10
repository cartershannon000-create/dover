import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HarnessEventBody } from '../core/types';
import { LineParser, ProcessSpec, resolveBinary, runCapture, runProcess } from './process';
import { AdapterSettings, AgentAdapter, AgentRun, DetectResult, StartOpts } from './types';

const MAX_TOOL_OUTPUT = 4000;

/**
 * Parser for `codex exec --json` (CLI 0.166).
 * Verified in M0: thread.started{thread_id}, turn.started, error{message}, turn.failed{error}.
 * Item events (item.started / item.completed with agent_message, command_execution, file_change,
 * mcp_tool_call, …) follow Codex's documented exec schema but are NOT yet verified (login expired
 * during M0) — anything unrecognised is kept as a raw event.
 */
export class CodexParser implements LineParser {
  private started = new Set<string>();

  parse(input: unknown): HarnessEventBody[] {
    const o = input as Record<string, any>;
    switch (o.type) {
      case 'thread.started':
        return [{ t: 'session', sessionId: o.thread_id }];
      case 'turn.started':
        return [];
      case 'turn.completed':
        return [
          { t: 'usage', inputTokens: o.usage?.input_tokens, outputTokens: o.usage?.output_tokens },
          { t: 'turn_end', reason: 'done' },
        ];
      case 'turn.failed':
        return [{ t: 'turn_end', reason: 'error' }];
      case 'error':
        return [{ t: 'error', message: hintFor(String(o.message ?? 'Codex error')) }];
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        return this.item(o.type, o.item ?? {});
      default:
        return [{ t: 'raw', line: JSON.stringify(o).slice(0, 2000) }];
    }
  }

  private item(kind: string, item: Record<string, any>): HarnessEventBody[] {
    const id = String(item.id ?? '');
    const type = item.type ?? item.item_type;
    const call = (name: string, input: unknown): HarnessEventBody[] => {
      if (this.started.has(id)) return [];
      this.started.add(id);
      return [{ t: 'tool_call', id, name, input }];
    };
    switch (type) {
      case 'agent_message':
        return kind === 'item.completed' && item.text ? [{ t: 'text', role: 'assistant', text: item.text }] : [];
      case 'reasoning':
        return kind === 'item.completed' && typeof item.text === 'string' && item.text.trim() ? [{ t: 'thinking', text: item.text }] : [];
      case 'command_execution': {
        const out = call('shell', { command: item.command });
        if (kind === 'item.completed') {
          out.push({ t: 'tool_result', id, ok: item.exit_code === 0 || item.status === 'completed', output: String(item.aggregated_output ?? '').slice(0, MAX_TOOL_OUTPUT) });
        }
        return out;
      }
      case 'file_change': {
        const out = call('file_change', { changes: item.changes });
        if (kind === 'item.completed') out.push({ t: 'tool_result', id, ok: item.status !== 'failed' });
        return out;
      }
      case 'mcp_tool_call': {
        const out = call(`${item.server ?? 'mcp'}.${item.tool ?? 'tool'}`, item.arguments);
        if (kind === 'item.completed') out.push({ t: 'tool_result', id, ok: item.status !== 'failed', output: item.result ? JSON.stringify(item.result).slice(0, MAX_TOOL_OUTPUT) : undefined });
        return out;
      }
      case 'web_search':
        return call('web_search', { query: item.query });
      case 'error':
        return kind === 'item.completed' ? [{ t: 'error', message: String(item.message ?? 'Codex item error') }] : [];
      default:
        return kind === 'item.completed' ? [{ t: 'raw', line: JSON.stringify(item).slice(0, 2000) }] : [];
    }
  }
}

function hintFor(message: string): string {
  if (/refresh token|sign in again|log ?in|unauthori[sz]ed/i.test(message)) {
    return `${message}\n→ Run \`codex logout\` and then \`codex login\` in a terminal, then resume this run.`;
  }
  return message;
}

/** ~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<threadId>.jsonl (M0). */
export function codexNativePath(sessionId: string): string | undefined {
  const root = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions');
  const walk = (dir: string, depth: number): string | undefined => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    // Newest first: sessions are almost always looked up shortly after they run.
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) {
        const hit = walk(p, depth + 1);
        if (hit) return hit;
      } else if (e.isFile() && e.name.endsWith(`${sessionId}.jsonl`)) {
        return p;
      }
    }
    return undefined;
  };
  return walk(root, 0);
}

export class CodexAdapter implements AgentAdapter {
  readonly kind = 'codex' as const;
  readonly label = 'Codex';
  readonly capabilities = { mcp: true, permissionRouting: false, multiTurnStdin: false, resume: true, verified: true };

  constructor(private readonly settings: () => AdapterSettings) {}

  private bin(): string {
    const b = resolveBinary(['codex'], this.settings().path || undefined);
    if (!b) throw new Error('codex CLI not found. Install it (npm i -g @openai/codex) or set metaharness.agents.codex.path.');
    return b;
  }

  async detect(): Promise<DetectResult> {
    const binPath = resolveBinary(['codex'], this.settings().path || undefined);
    if (!binPath) return { installed: false, note: 'Install: npm i -g @openai/codex' };
    const v = await runCapture(binPath, ['--version']);
    const login = await runCapture(binPath, ['login', 'status']);
    return {
      installed: true,
      binPath,
      version: v.stdout.trim().split(/\r?\n/)[0],
      loggedIn: login.code === 0,
      note: login.code === 0 ? undefined : 'Run `codex login`',
    };
  }

  /**
   * `codex exec resume` does not accept -s/-C/--add-dir (M0), so sandbox settings go through -c
   * overrides for both start and resume. The worktree's shared .git dir lives outside the cwd, so
   * it must be a writable root or commits fail.
   */
  private configArgs(opts: StartOpts): string[] {
    if (opts.toolless) {
      const a = ['-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"'];
      if (opts.model) a.push('-m', opts.model);
      return a;
    }
    // Pass-through (D28): Codex keeps everything it can do. 'ask' uses the user's own Codex config
    // as is (spec §4.6); 'auto' writes anywhere it's given, with network, and never stops to ask.
    const a = opts.permissionProfile === 'auto' ? ['-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"', '-c', 'sandbox_workspace_write.network_access=true'] : [];
    if (opts.permissionProfile === 'auto' && opts.writableDirs?.length) a.push('-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(opts.writableDirs)}`);
    const b = opts.mcpBridge;
    if (b) {
      a.push('-c', `mcp_servers.metaharness.command=${JSON.stringify(b.command)}`, '-c', `mcp_servers.metaharness.args=${JSON.stringify(b.args)}`);
      if (b.env) a.push('-c', `mcp_servers.metaharness.env={${Object.entries(b.env).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(',')}}`);
    }
    if (opts.model) a.push('-m', opts.model);
    return a;
  }

  /** Codex has no system-prompt flag; the handoff preamble is prepended on the first turn. */
  private prompt(opts: StartOpts): string {
    return opts.systemAppend ? `<harness-context>\n${opts.systemAppend}\n</harness-context>\n\n${opts.prompt}` : opts.prompt;
  }

  startSpec(opts: StartOpts): ProcessSpec {
    return { cmd: this.bin(), args: ['exec', '--json', ...this.configArgs(opts), '-'], cwd: opts.cwd, stdinText: this.prompt(opts), useWsl: this.settings().useWsl };
  }

  resumeSpec(sessionId: string, opts: StartOpts): ProcessSpec {
    return { cmd: this.bin(), args: ['exec', 'resume', sessionId, '--json', ...this.configArgs(opts), '-'], cwd: opts.cwd, stdinText: this.prompt(opts), useWsl: this.settings().useWsl };
  }

  start(opts: StartOpts): AgentRun {
    return runProcess(this.startSpec(opts), new CodexParser());
  }

  resume(sessionId: string, opts: StartOpts): AgentRun {
    return runProcess(this.resumeSpec(sessionId, opts), new CodexParser());
  }

  async terminalCommand(sessionId: string) {
    return { cmd: this.bin(), args: ['resume', sessionId] };
  }

  nativeSessionPath(sessionId: string) {
    return codexNativePath(sessionId);
  }
}
