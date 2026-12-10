import { describe, expect, it } from 'vitest';
import { ClaudeAdapter, ClaudeParser } from '../src/adapters/claude';
import { CodexAdapter, CodexParser } from '../src/adapters/codex';
import type { LineParser, ProcessSpec } from '../src/adapters/process';
import type { StartOpts } from '../src/adapters/types';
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
}

const fakeBin = { path: process.execPath };
const ADAPTERS: Contract[] = [
  { name: 'Claude Code', parser: () => new ClaudeParser(), turns: ['claude-turn1.jsonl', 'claude-resume.jsonl'], errorTurns: ['claude-model-error.jsonl'], specs: () => new ClaudeAdapter(() => fakeBin) },
  // Codex tool turns are recorded once its login works again (WP-03); until then, its error turn.
  { name: 'Codex', parser: () => new CodexParser(), turns: [], errorTurns: ['codex-auth-failed.jsonl'], specs: () => new CodexAdapter(() => fakeBin) },
];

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
