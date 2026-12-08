import { describe, expect, it } from 'vitest';
import { ClaudeParser } from '../src/adapters/claude';
import { CodexParser } from '../src/adapters/codex';
import { runProcess } from '../src/adapters/process';
import { HarnessEventBody } from '../src/core/types';
import { fixture } from './helpers';

const parseAll = (parser: { parse(o: unknown): HarnessEventBody[] }, objs: unknown[]) => objs.flatMap((o) => parser.parse(o));

describe('ClaudeParser (real stream-json captured in M0)', () => {
  it('maps a tool-using turn', () => {
    const evs = parseAll(new ClaudeParser(), fixture('claude-turn1.jsonl'));
    const types = evs.map((e) => e.t);
    expect(types).toEqual(['session', 'tool_call', 'tool_result', 'text', 'usage', 'turn_end']);
    const session = evs[0] as Extract<HarnessEventBody, { t: 'session' }>;
    expect(session.sessionId).toBe('131b06dd-abe9-44e7-be6e-f2a848759b97');
    const call = evs[1] as Extract<HarnessEventBody, { t: 'tool_call' }>;
    const result = evs[2] as Extract<HarnessEventBody, { t: 'tool_result' }>;
    expect(call.name).toBe('Read');
    expect(result.id).toBe(call.id);
    expect(result.ok).toBe(true);
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'done' });
  });

  it('keeps the same session id on resume', () => {
    const evs = parseAll(new ClaudeParser(), fixture('claude-resume.jsonl'));
    expect(evs[0]).toMatchObject({ t: 'session', sessionId: '131b06dd-abe9-44e7-be6e-f2a848759b97' });
    expect(evs.find((e) => e.t === 'text')).toMatchObject({ text: 'a.txt' });
  });

  it('reports error results', () => {
    const evs = new ClaudeParser().parse({ type: 'result', subtype: 'error_max_turns', is_error: true, usage: {} });
    expect(evs.map((e) => e.t)).toEqual(['usage', 'error', 'turn_end']);
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'error' });
  });

  it('keeps unknown lines as raw', () => {
    expect(new ClaudeParser().parse({ type: 'something_new', x: 1 })[0].t).toBe('raw');
  });
});

describe('CodexParser', () => {
  it('maps the verified auth-failure stream (M0) with a login hint', () => {
    const evs = parseAll(new CodexParser(), fixture('codex-auth-failed.jsonl'));
    expect(evs[0]).toEqual({ t: 'session', sessionId: '01a252af-36b8-7540-88c9-47c0eac76c85' });
    const err = evs.find((e) => e.t === 'error') as Extract<HarnessEventBody, { t: 'error' }>;
    expect(err.message).toMatch(/codex login/);
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'error' });
  });

  // Item shapes below follow Codex's documented exec schema; not yet captured live (see docs/m0-capability-matrix.md).
  it('maps item events (unverified shapes)', () => {
    const p = new CodexParser();
    const evs = parseAll(p, [
      { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'cat a.txt', status: 'in_progress' } },
      { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'cat a.txt', aggregated_output: 'hello', exit_code: 0, status: 'completed' } },
      { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'hello' } },
      { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2 } },
    ]);
    expect(evs.map((e) => e.t)).toEqual(['tool_call', 'tool_result', 'text', 'usage', 'turn_end']);
  });
});

describe('runProcess', () => {
  const node = process.execPath;

  it('closes stdin after the prompt (Codex blocks otherwise) and guarantees one turn_end', async () => {
    // Echo stdin back once it reaches EOF; hangs forever if stdin is left open.
    const script = `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{console.log(JSON.stringify({type:'msg',text:d}));});`;
    const run = runProcess(
      { cmd: node, args: ['-e', script], cwd: process.cwd(), stdinText: 'hi there' },
      { parse: (o: any) => [{ t: 'text', role: 'assistant', text: o.text }] },
    );
    const evs: HarnessEventBody[] = [];
    for await (const e of run.events) evs.push(e);
    expect(evs).toEqual([{ t: 'text', role: 'assistant', text: 'hi there' }, { t: 'turn_end', reason: 'done' }]);
  });

  it('turns a non-zero exit into error + turn_end(error)', async () => {
    const run = runProcess({ cmd: node, args: ['-e', 'console.error("boom");process.exit(3)'], cwd: process.cwd() }, { parse: () => [] });
    const evs: HarnessEventBody[] = [];
    for await (const e of run.events) evs.push(e);
    expect(evs.map((e) => e.t)).toEqual(['stderr', 'error', 'turn_end']);
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'error' });
  });

  it('reports interrupted when killed', async () => {
    const run = runProcess({ cmd: node, args: ['-e', 'setInterval(()=>{},1000)'], cwd: process.cwd() }, { parse: () => [] });
    setTimeout(() => run.kill(), 100);
    const evs: HarnessEventBody[] = [];
    for await (const e of run.events) evs.push(e);
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'interrupted' });
  });

  it('ends the stream when the binary does not exist', async () => {
    const run = runProcess({ cmd: 'definitely-not-a-real-binary-xyz', args: [], cwd: process.cwd() }, { parse: () => [] });
    const evs: HarnessEventBody[] = [];
    for await (const e of run.events) evs.push(e);
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'error' });
  });
});
