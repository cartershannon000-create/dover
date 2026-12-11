import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HarnessEvent, HarnessEventBody } from '../src/core/types';
import { Conversation, describe as describeTool, toBlocks, type ToolCall } from '../webview/turns';

let seq = 0;
const ev = (body: HarnessEventBody): HarnessEvent => ({ ...body, ts: new Date(Date.UTC(2026, 0, 1, 0, 0, seq * 10)).toISOString(), seq: seq++ }) as HarnessEvent;

const TURN: HarnessEvent[] = [
  ev({ t: 'text', role: 'user', text: 'Fix it' }),
  ev({ t: 'thinking', text: 'Find the callers first.' }),
  ev({ t: 'text', role: 'assistant', text: 'Looking at the client.' }),
  ev({ t: 'tool_call', id: 'a', name: 'Read', input: { file_path: '/repo/src/auth/session.ts' } }),
  ev({ t: 'tool_result', id: 'a', ok: true, output: 'x' }),
  ev({ t: 'tool_call', id: 'b', name: 'Bash', input: { command: 'npm test' } }),
  ev({ t: 'tool_result', id: 'b', ok: false, output: 'boom' }),
  ev({ t: 'text', role: 'assistant', text: '## Done\n\nAll fixed.' }),
  ev({ t: 'usage', inputTokens: 1000, outputTokens: 500 }),
  ev({ t: 'turn_end', reason: 'done' }),
];

describe('toBlocks (the chat as turns)', () => {
  it('folds reasoning, narration and tools into one working block; the last text is the answer', () => {
    const blocks = toBlocks(TURN, { live: false });
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'work', 'answer']);
    const work = blocks[1] as Extract<(typeof blocks)[number], { kind: 'work' }>;
    expect(work.steps.map((s) => s.kind)).toEqual(['thinking', 'note', 'tool', 'tool']);
    expect(work.tokens).toBe(1500);
    expect(work.live).toBe(false);
  });

  it('a turn with no tools is just the answer', () => {
    const blocks = toBlocks([ev({ t: 'text', role: 'user', text: 'hi' }), ev({ t: 'text', role: 'assistant', text: 'hello' }), ev({ t: 'turn_end', reason: 'done' })], { live: false });
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'answer']);
  });

  it('shows a live block while the agent works, and after a finished turn until the next one echoes', () => {
    expect(toBlocks(TURN.slice(0, 6), { live: true }).find((b) => b.kind === 'work')).toMatchObject({ live: true });
    const after = toBlocks(TURN, { live: true });
    expect(after[after.length - 1]).toMatchObject({ kind: 'work', live: true, steps: [] });
  });

  it('lifts a call out as a card when asked (the Chief of Staff dispatches)', () => {
    const blocks = toBlocks(
      [ev({ t: 'tool_call', id: 'd', name: 'mcp__metaharness__dispatch', input: { packet_id: 'p/1' } }), ev({ t: 'tool_result', id: 'd', ok: true, output: '{"run_id":"r"}' })],
      { live: false, cardFor: (c) => (c.name.endsWith('dispatch') ? 'card' : undefined) },
    );
    expect(blocks.map((b) => b.kind)).toEqual(['card']);
  });

  it('keeps interrupts and errors visible, and stderr only in debug', () => {
    const evs = [ev({ t: 'text', role: 'user', text: 'go' }), ev({ t: 'stderr', text: 'warn' }), ev({ t: 'error', message: 'bad' }), ev({ t: 'turn_end', reason: 'interrupted' })];
    expect(toBlocks(evs, { live: false }).map((b) => b.kind)).toEqual(['user', 'event', 'event']);
    expect(toBlocks(evs, { live: false, debug: true }).map((b) => b.kind)).toEqual(['user', 'event', 'event', 'event']);
  });

  it('renders the working block collapsed: a summary line, no step rows', () => {
    const out = renderToStaticMarkup(<Conversation blocks={toBlocks(TURN, { live: false })} />);
    expect(out).toContain('Worked for');
    expect(out).toContain('2 steps · 1 failed · 1.5k tokens');
    expect(out).not.toContain('class="timeline"');
    expect(out).toContain('<h2>Done</h2>');
  });
});

describe("the Chief of Staff's task updates (D34)", () => {
  it('shows each where it happened, after that turn\'s answer, and only with a renderer', () => {
    const events = [
      ev({ t: 'text', role: 'user', text: 'Start api and web' }),
      ev({ t: 'tool_call', id: 'd', name: 'mcp__metaharness__dispatch', input: {} }),
      ev({ t: 'text', role: 'assistant', text: 'Started both.' }),
      ev({ t: 'turn_end', reason: 'done' }),
      ev({ t: 'update', runId: 'a', project: 'api', packetId: '0007', title: 'Fix race', status: 'review', text: 'Done.' }),
      ev({ t: 'text', role: 'user', text: 'Thanks' }),
    ];
    const kinds = toBlocks(events, { live: false, updateCard: (u) => <i>{u.title}</i> }).map((b) => b.kind);
    expect(kinds).toEqual(['user', 'work', 'answer', 'card', 'user']);
    expect(toBlocks(events, { live: false }).some((b) => b.kind === 'card')).toBe(false);
    const auto = toBlocks([ev({ t: 'text', role: 'user', text: 'Task updates arrived', by: 'updates' })], { live: false });
    expect(auto[0]).toMatchObject({ kind: 'user', auto: true });
    expect(renderToStaticMarkup(<Conversation blocks={auto} />)).toContain('Acting on task updates');
  });
});

describe('tool calls in words', () => {
  const call = (name: string, input: unknown): ToolCall => ({ t: 'tool_call', id: 'x', name, input, ts: '', seq: 0 });
  it('names the common tools plainly', () => {
    expect(describeTool(call('Read', { file_path: 'C:\\repo\\a.ts' })).text).toBe('Read a.ts');
    expect(describeTool(call('Grep', { pattern: 'foo' }), { t: 'tool_result', id: 'x', ok: true, output: 'a\nb', ts: '', seq: 1 }).detail).toBe('2 matches');
    expect(describeTool(call('WebFetch', { url: 'https://www.example.com/x' })).text).toBe('Read example.com');
    expect(describeTool(call('mcp__metaharness__get_project_status', { project: 'api' })).text).toBe("Read api's notes and open work");
    expect(describeTool(call('metaharness.list_projects', {})).text).toBe('Looked over your projects');
    expect(describeTool(call('mcp__github__create_issue', {}))).toMatchObject({ text: 'Used create issue', detail: 'github' });
  });
});
