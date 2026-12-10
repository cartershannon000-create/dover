import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HarnessEventBody } from '../core/types';
import { LineParser, ProcessSpec, resolveBinary, runCapture, runProcess, writeTempFile } from './process';
import { AdapterSettings, AgentAdapter, AgentRun, DetectResult, StartOpts } from './types';

const MAX_TOOL_OUTPUT = 4000;

function stringifyContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : JSON.stringify(c))).join('\n');
  }
  return JSON.stringify(content);
}

/**
 * Parser for `claude -p --output-format stream-json --verbose` (verified in M0, CLI 2.1.x):
 *   system/init → assistant{tool_use|text} → user{tool_result} → … → result
 */
export class ClaudeParser implements LineParser {
  parse(input: unknown): HarnessEventBody[] {
    const o = input as Record<string, any>;
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init') {
          const commands = Array.isArray(o.slash_commands) ? o.slash_commands.filter((c: unknown): c is string => typeof c === 'string') : [];
          return [{ t: 'session', sessionId: o.session_id, model: o.model, ...(commands.length ? { commands } : {}) }];
        }
        return [{ t: 'raw', line: JSON.stringify(o).slice(0, 2000) }];
      case 'assistant': {
        const out: HarnessEventBody[] = [];
        for (const c of o.message?.content ?? []) {
          if (c.type === 'text' && c.text) out.push({ t: 'text', role: 'assistant', text: c.text });
          else if (c.type === 'thinking' && typeof c.thinking === 'string' && c.thinking.trim()) out.push({ t: 'thinking', text: c.thinking });
          else if (c.type === 'tool_use') out.push({ t: 'tool_call', id: c.id, name: c.name, input: c.input });
        }
        return out;
      }
      case 'user': {
        const out: HarnessEventBody[] = [];
        const content = o.message?.content;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (c.type === 'tool_result') {
              out.push({ t: 'tool_result', id: c.tool_use_id, ok: !c.is_error, output: stringifyContent(c.content).slice(0, MAX_TOOL_OUTPUT) });
            }
          }
        }
        return out;
      }
      case 'result': {
        const out: HarnessEventBody[] = [
          { t: 'usage', inputTokens: o.usage?.input_tokens, outputTokens: o.usage?.output_tokens, costUsd: o.total_cost_usd },
        ];
        const ok = o.subtype === 'success' && !o.is_error;
        if (!ok) out.push({ t: 'error', message: String(o.result ?? o.subtype ?? 'Claude reported an error') });
        out.push({ t: 'turn_end', reason: ok ? 'done' : 'error' });
        return out;
      }
      case 'rate_limit_event':
        return [];
      default:
        return [{ t: 'raw', line: JSON.stringify(o).slice(0, 2000) }];
    }
  }
}

/** ~/.claude/projects/<cwd with every non-alphanumeric char replaced by '-'>/<sessionId>.jsonl (M0). */
export function claudeNativePath(sessionId: string, cwd: string): string | undefined {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'projects');
  const direct = path.join(root, path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch {
    /* no projects dir */
  }
  return undefined;
}

export class ClaudeAdapter implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Claude Code';
  readonly capabilities = { mcp: true, permissionRouting: true, multiTurnStdin: false, resume: true, verified: true };

  constructor(private readonly settings: () => AdapterSettings) {}

  private bin(): string {
    const b = resolveBinary(['claude'], this.settings().path || undefined);
    if (!b) throw new Error('claude CLI not found. Install Claude Code or set metaharness.agents.claude.path.');
    return b;
  }

  async detect(): Promise<DetectResult> {
    const binPath = resolveBinary(['claude'], this.settings().path || undefined);
    if (!binPath) return { installed: false, note: 'Install: https://docs.claude.com/en/docs/claude-code' };
    const v = await runCapture(binPath, ['--version']);
    return { installed: true, binPath, version: v.stdout.trim().split(/\r?\n/)[0] };
  }

  private args(opts: StartOpts): string[] {
    const a = ['-p', '--output-format', 'stream-json', '--verbose'];
    if (opts.model) a.push('--model', opts.model);
    // Pass-through (D28): every agent gets Claude Code's full tool set, plus the user's own settings,
    // MCP servers, skills and plugins. Only the summarizer's one-shot calls run without tools.
    if (opts.toolless) a.push('--tools', '', '--permission-mode', 'default');
    else if (opts.approvals) a.push('--permission-mode', 'default', '--mcp-config', opts.approvals.configFile, '--permission-prompt-tool', opts.approvals.tool);
    else a.push('--permission-mode', opts.permissionProfile === 'auto' ? 'bypassPermissions' : 'default');
    for (const d of opts.writableDirs ?? []) a.push('--add-dir', d);
    if (opts.systemAppend) a.push('--append-system-prompt-file', writeTempFile(opts.tmpDir, 'claude-append.md', opts.systemAppend));
    if (opts.mcpConfigFile) a.push('--mcp-config', opts.mcpConfigFile);
    return a;
  }

  /** The process for a first turn. Pre-assigns the session id so a crash before 'init' can still be resumed (M0 finding). */
  startSpec(opts: StartOpts): ProcessSpec {
    const sessionId = randomUUID();
    return {
      cmd: this.bin(),
      args: [...this.args(opts), '--session-id', sessionId],
      cwd: opts.cwd,
      stdinText: opts.prompt,
      useWsl: this.settings().useWsl,
      preamble: [{ t: 'session', sessionId, model: opts.model }],
    };
  }

  resumeSpec(sessionId: string, opts: StartOpts): ProcessSpec {
    return { cmd: this.bin(), args: [...this.args(opts), '--resume', sessionId], cwd: opts.cwd, stdinText: opts.prompt, useWsl: this.settings().useWsl };
  }

  start(opts: StartOpts): AgentRun {
    return runProcess(this.startSpec(opts), new ClaudeParser());
  }

  resume(sessionId: string, opts: StartOpts): AgentRun {
    return runProcess(this.resumeSpec(sessionId, opts), new ClaudeParser());
  }

  async terminalCommand(sessionId: string) {
    return { cmd: this.bin(), args: ['--resume', sessionId] };
  }

  nativeSessionPath(sessionId: string, cwd: string) {
    return claudeNativePath(sessionId, cwd);
  }
}
