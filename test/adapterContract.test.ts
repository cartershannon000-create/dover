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
