import { describe, expect, it } from 'vitest';
import { ClaudeAdapter, ClaudeParser } from '../src/adapters/claude';
import { CodexAdapter, CodexParser } from '../src/adapters/codex';
import { CursorAdapter, CursorParser, withHints } from '../src/adapters/cursor';
import * as fs from 'fs';
import * as path from 'path';
import { runProcess, type LineParser, type ProcessSpec } from '../src/adapters/process';
import type { AgentRun, StartOpts } from '../src/adapters/types';
import type { HarnessEventBody } from '../src/core/types';
import { fixture, tmpDir } from './helpers';

/**
 * The contract every adapter meets (WP-04), checked against real CLI output recorded to
 * test/fixtures. Adding an adapter means recording its fixtures and adding one entry here.
 */
interface Contract {
  name: string;
  parser: () => LineParser;
  /** Turns that ended normally. */
  turns: string[];
  /** Turns that ended in an error. */
  errorTurns: string[];
  specs: () => { startSpec(o: StartOpts): ProcessSpec; resumeSpec(id: string, o: StartOpts): ProcessSpec };
  /**
   * Turns that failed before any JSON was streamed (`*.capture.json`: the real stdout, stderr and
   * exit code), replayed through runProcess. `wrap` is whatever the adapter puts around runProcess.
   */
  exitErrors?: string[];
  wrap?: (run: AgentRun) => AgentRun;
}

const fakeBin = { path: process.execPath };
const ADAPTERS: Contract[] = [
  { name: 'Claude Code', parser: () => new ClaudeParser(), turns: ['claude-turn1.jsonl', 'claude-resume.jsonl'], errorTurns: ['claude-model-error.jsonl'], specs: () => new ClaudeAdapter(() => fakeBin) },
  // Codex tool turns are recorded once its login works again (WP-03); until then, its error turn.
  { name: 'Codex', parser: () => new CodexParser(), turns: [], errorTurns: ['codex-auth-failed.jsonl'], specs: () => new CodexAdapter(() => fakeBin) },
  // Cursor streams nothing for a bad --model or when signed out: stderr and exit 1 (WP-05).
  {
    name: 'Cursor Agent',
    parser: () => new CursorParser(),
    turns: ['cursor-turn1.jsonl', 'cursor-resume.jsonl', 'cursor-shell-rejected.jsonl', 'cursor-mcp-cos-list-projects.jsonl', 'cursor-mcp-run-tools.jsonl', 'cursor-mcp-run-ask-tools.jsonl'],
    errorTurns: [],
    exitErrors: ['cursor-model-error.capture.json', 'cursor-logged-out.capture.json'],
    wrap: withHints,
    specs: () => new CursorAdapter(() => fakeBin),
  },
];

/** Replays a capture: writes its stdout and stderr, then exits with its code. */
const REPLAY = `const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
process.stdout.write(c.stdout); process.stderr.write(c.stderr, () => process.exit(c.exitCode));`;

async function replay(c: Contract, file: string): Promise<HarnessEventBody[]> {
  const spec: ProcessSpec = { cmd: process.execPath, args: ['-e', REPLAY, path.join(__dirname, 'fixtures', file)], cwd: tmpDir() };
  const run = (c.wrap ?? ((r: AgentRun) => r))(runProcess(spec, c.parser()));
  const evs: HarnessEventBody[] = [];
  for await (const ev of run.events) evs.push(ev);
  return evs;
}

const parse = (c: Contract, file: string): HarnessEventBody[] => {
  const p = c.parser();
  return fixture(file).flatMap((o) => p.parse(o));
};

function checkTurn(evs: HarnessEventBody[]) {
  const sessions = evs.filter((e) => e.t === 'session');
  expect(sessions.length, 'one session event').toBeGreaterThanOrEqual(1);
  expect(evs.findIndex((e) => e.t === 'session')).toBeLessThan(evs.findIndex((e) => e.t === 'turn_end'));
  expect(evs.at(-1)?.t, 'turn_end comes last').toBe('turn_end');
  expect(evs.filter((e) => e.t === 'turn_end')).toHaveLength(1);
  const calls = new Map<string, number>();
  evs.forEach((e, i) => e.t === 'tool_call' && calls.set(e.id, i));
  evs.forEach((e, i) => {
    if (e.t !== 'tool_result') return;
    expect(calls.has(e.id), `tool_result ${e.id} has a call`).toBe(true);
    expect(calls.get(e.id)!).toBeLessThan(i);
  });
  for (const id of calls.keys()) expect(evs.some((e) => e.t === 'tool_result' && e.id === id), `tool_call ${id} has a result`).toBe(true);
}

for (const c of ADAPTERS) {
  describe(`adapter contract: ${c.name}`, () => {
    for (const file of c.turns) {
      it(`${file}: session first, paired tool calls, usage, turn_end done`, () => {
        const evs = parse(c, file);
        checkTurn(evs);
        expect(evs.some((e) => e.t === 'usage')).toBe(true);
        expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'done' });
        expect(evs.some((e) => e.t === 'error')).toBe(false);
      });
    }
    for (const file of c.errorTurns) {
      it(`${file}: the error is reported and the turn is marked as an error`, () => {
        const evs = parse(c, file);
        checkTurn(evs);
        const err = evs.find((e) => e.t === 'error');
        expect(err && err.t === 'error' && err.message.length > 0).toBe(true);
        expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'error' });
      });
    }
    for (const file of c.exitErrors ?? []) {
      it(`${file}: a failure before the stream starts ends the turn as an error, with the CLI's message`, async () => {
        const cap = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', file), 'utf8')) as { stderr: string };
        const evs = await replay(c, file);
        const err = evs.find((e) => e.t === 'error');
        expect(err && err.t === 'error' && err.message).toContain(cap.stderr.trim().split('\n')[0].slice(0, 40));
        expect(evs.filter((e) => e.t === 'turn_end')).toHaveLength(1);
        expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'error' });
      });
    }
    it('keeps lines it does not know as raw', () => {
      expect(c.parser().parse({ type: 'something_new', x: 1 }).every((e) => e.t === 'raw')).toBe(true);
    });
    it('resumes by session id, with the prompt on stdin', () => {
      const opts: StartOpts = { cwd: tmpDir(), prompt: 'next step', permissionProfile: 'auto', tmpDir: tmpDir() };
      const a = c.specs();
      const start = a.startSpec(opts);
      const resume = a.resumeSpec('SESSION-123', opts);
      expect(resume.args).toContain('SESSION-123');
      expect(start.args).not.toContain('SESSION-123');
      expect(resume.stdinText).toContain('next step');
      expect(resume.cwd).toBe(opts.cwd);
      expect(resume.args.join(' ')).toMatch(/resume/);
    });
  });
}

// Pass-through (D28): Meta-Harness never switches an agent's tools off. Only the summarizer's
// one-shot calls run without tools.
describe('launch flags keep the CLI whole (D28)', () => {
  const base = (): StartOpts => ({ cwd: tmpDir(), prompt: 'hi', permissionProfile: 'auto', tmpDir: tmpDir() });
  const claude = new ClaudeAdapter(() => fakeBin);
  const codex = new CodexAdapter(() => fakeBin);

  it('Claude: no tool limits, user MCP servers kept, Meta-Harness tools added', () => {
    const args = claude.startSpec({ ...base(), mcpConfigFile: '/tmp/mcp.json', writableDirs: ['/work/api'] }).args;
    expect(args).not.toContain('--tools');
    expect(args).not.toContain('--allowedTools');
    expect(args).not.toContain('--disallowedTools');
    expect(args).not.toContain('--strict-mcp-config');
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions', '--mcp-config', '/tmp/mcp.json', '--add-dir', '/work/api']));
  });

  it('Claude: "ask" projects keep every tool and route prompts to the Approval Drawer', () => {
    const args = claude.startSpec({ ...base(), permissionProfile: 'ask', approvals: { configFile: '/tmp/a.json', tool: 'mcp__metaharness__approve' } }).args;
    expect(args).not.toContain('--tools');
    expect(args).toEqual(expect.arrayContaining(['--permission-prompt-tool', 'mcp__metaharness__approve']));
  });

  it('Codex: writes where it is given, with network, and gets the Meta-Harness tools when offered', () => {
    const args = codex.startSpec({ ...base(), writableDirs: ['/work/api'], mcpBridge: { command: 'node', args: ['bridge.js'] } }).args.join(' ');
    expect(args).toContain('sandbox_mode="workspace-write"');
    expect(args).toContain('sandbox_workspace_write.network_access=true');
    expect(args).toContain('writable_roots=["/work/api"]');
    expect(args).toContain('mcp_servers.metaharness.command="node"');
    expect(args).not.toContain('read-only');
  });

  it('Codex: "ask" projects use the user\'s own Codex config untouched', () => {
    const args = codex.startSpec({ ...base(), permissionProfile: 'ask' }).args;
    expect(args.join(' ')).not.toMatch(/sandbox_mode|approval_policy/);
  });

  it('only the summarizer runs toolless', () => {
    expect(claude.startSpec({ ...base(), toolless: true }).args).toContain('--tools');
    expect(codex.startSpec({ ...base(), toolless: true }).args.join(' ')).toContain('read-only');
  });
});

describe('reasoning reaches the chat as thinking', () => {
  it('Claude: a thinking content block', () => {
    const evs = new ClaudeParser().parse({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Check the callers.' }, { type: 'text', text: 'On it.' }] } });
    expect(evs).toContainEqual({ t: 'thinking', text: 'Check the callers.' });
    expect(evs).toContainEqual({ t: 'text', role: 'assistant', text: 'On it.' });
  });

  it('Codex: a completed reasoning item', () => {
    const p = new CodexParser();
    expect(p.parse({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: '**Planning** the fix' } })).toEqual([{ t: 'thinking', text: '**Planning** the fix' }]);
    expect(p.parse({ type: 'item.started', item: { id: 'r2', type: 'reasoning', text: '' } })).toEqual([]);
  });
});

describe("the CLI's own slash commands reach the composer", () => {
  it('Claude: listed on init', () => {
    expect(new ClaudeParser().parse({ type: 'system', subtype: 'init', session_id: 'S', model: 'm', slash_commands: ['compact', 'review'] })).toEqual([
      { t: 'session', sessionId: 'S', model: 'm', commands: ['compact', 'review'] },
    ]);
  });
});

// Cursor Agent (WP-05): every case below is backed by a recorded run in test/fixtures/cursor-*.
describe('Cursor Agent', () => {
  const base = (): StartOpts => ({ cwd: tmpDir(), prompt: 'hi', permissionProfile: 'auto', tmpDir: tmpDir() });
  const cursor = new CursorAdapter(() => fakeBin);
  const parse = (file: string) => {
    const p = new CursorParser();
    return fixture(file).flatMap((o) => p.parse(o));
  };

  it('"auto" runs shell commands (--force) in a trusted folder, writes the shared .git, prompt on stdin', () => {
    const spec = cursor.startSpec({ ...base(), model: 'composer-2.5', writableDirs: ['/work/.git'] });
    expect(spec.args).toEqual(['-p', '--output-format', 'stream-json', '--trust', '--force', '--model', 'composer-2.5', '--add-dir', '/work/.git']);
    expect(spec.stdinText).toBe('hi');
  });

  it('"ask" leaves --force off: Cursor then rejects shell commands itself (no routing)', () => {
    expect(cursor.startSpec({ ...base(), permissionProfile: 'ask' }).args).not.toContain('--force');
    expect(cursor.capabilities.permissionRouting).toBe(false);
  });

  it('the summarizer runs in read-only ask mode', () => {
    const args = cursor.startSpec({ ...base(), toolless: true }).args;
    expect(args).toEqual(expect.arrayContaining(['--mode', 'ask']));
    expect(args).not.toContain('--force');
  });

  it('the handoff preamble goes ahead of the first prompt (no system-prompt flag)', () => {
    expect(cursor.startSpec({ ...base(), systemAppend: 'CONTEXT' }).stdinText).toBe('<harness-context>\nCONTEXT\n</harness-context>\n\nhi');
  });

  it('a reconnect replays the step: each tool call and result is reported once', () => {
    const evs = parse('cursor-turn1.jsonl');
    expect(fixture('cursor-turn1.jsonl').some((o) => (o as { type: string }).type === 'retry')).toBe(true);
    expect(evs.filter((e) => e.t === 'tool_call').map((e) => e.t === 'tool_call' && e.name)).toEqual(['read', 'shell', 'edit', 'shell']);
    expect(evs.filter((e) => e.t === 'tool_result')).toHaveLength(4);
    expect(evs).toContainEqual({ t: 'tool_result', id: 'toolu_01SW5AAYpvtnN58W5iDGXJop', ok: true, output: 'hello\n' });
    expect(evs.filter((e) => e.t === 'thinking')).toHaveLength(2);
    expect(evs).toContainEqual({ t: 'usage', inputTokens: 6, outputTokens: 347 });
  });

  it('a missing file and a non-zero exit are failed results; the resumed session keeps its id', () => {
    const evs = parse('cursor-resume.jsonl');
    expect(evs[0]).toEqual({ t: 'session', sessionId: '6a8ffa37-b30e-47c2-a2d9-073450812d1b', model: 'Auto' });
    expect(evs).toContainEqual({ t: 'tool_result', id: 'toolu_013wwEG7HT7hNgXHjorrfSdG', ok: false, output: 'File not found' });
    expect(evs).toContainEqual({ t: 'tool_result', id: 'toolu_01DUbiytqHYWYduuVT7X8Sfn', ok: false, output: 'exit code 1' });
  });

  it('a rejected shell command is a failed result', () => {
    expect(parse('cursor-shell-rejected.jsonl')).toContainEqual({ t: 'tool_result', id: 'toolu_016DdKxMP8GFBdN9VrooNfm2', ok: false, output: 'Rejected: touch made-by-shell.txt' });
  });

  it('signed out: the error says how to sign in', async () => {
    const c = ADAPTERS.find((a) => a.name === 'Cursor Agent')!;
    const err = (await replay(c, 'cursor-logged-out.capture.json')).find((e) => e.t === 'error');
    expect(err && err.t === 'error' && err.message).toMatch(/Authentication required[\s\S]*cursor-agent login/);
  });

  it('resumes into the same chat for terminal mode', async () => {
    expect((await cursor.terminalCommand('S-1')).args).toEqual(['--resume', 'S-1']);
  });

  // WP-28: real runs through the per-run .cursor/mcp.json and the scoped bridge.
  it('a Chief of Staff turn calls list_projects through the bridge and gets the projects back', () => {
    const evs = parse('cursor-mcp-cos-list-projects.jsonl');
    expect(evs.filter((e) => e.t === 'tool_call').map((e) => e.t === 'tool_call' && e.name)).toEqual(['getMcpTools', 'mcp__metaharness__list_projects']);
    const listed = evs.find((e) => e.t === 'tool_result' && e.id === 'toolu_014TeiqHVwpWBsx2NzikT1XB');
    expect(listed && listed.t === 'tool_result' && listed.ok).toBe(true);
    expect(JSON.parse((listed as { output: string }).output).map((p: { id: string }) => p.id)).toEqual(['alpha-api', 'beta-web', 'gamma-own-cursor']);
    expect(evs).toContainEqual({ t: 'text', role: 'assistant', text: 'alpha-api, beta-web, gamma-own-cursor' });
    expect(cursor.capabilities.mcp).toBe(true);
  });

  it("a task run's server has the Reminders (and approve in ask projects), never the Chief of Staff's tools", () => {
    const tools = (file: string) => {
      const look = parse(file).find((e) => e.t === 'tool_result' && e.output?.includes('"namespace":"metaharness"'));
      return (JSON.parse((look as { output: string }).output).tools as { tool: string }[]).map((t) => t.tool).sort();
    };
    const reminders = ['add_focus_block', 'add_reminder', 'complete_reminder', 'list_reminders', 'remove_reminder', 'update_reminder'];
    expect(tools('cursor-mcp-run-tools.jsonl')).toEqual(reminders);
    expect(tools('cursor-mcp-run-ask-tools.jsonl')).toEqual(['approve', ...reminders].sort());
    // Asked to call them anyway, Cursor has no such tool.
    expect(parse('cursor-mcp-run-tools.jsonl')).toContainEqual(expect.objectContaining({ t: 'tool_result', id: 'toolu_01NqiU2vdo1Cgzc9Ut72rmpN', ok: false }));
    const ask = parse('cursor-mcp-run-ask-tools.jsonl');
    expect(ask).toContainEqual(expect.objectContaining({ t: 'tool_call', name: 'mcp__metaharness__dispatch' }));
    expect(ask).toContainEqual(expect.objectContaining({ t: 'tool_result', id: 'toolu_01KCEP7GUBscksWRNNUq5DBt', ok: false }));
    // In an ask project (no --force) the allowed list_reminders call went through.
    expect(ask).toContainEqual(expect.objectContaining({ t: 'tool_result', id: 'toolu_01Xh7DfsNF77fGiQagXXFTn2', ok: true }));
  });
});
