import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { HarnessEvent } from '../src/core/types';
import { Markdown, type LinkHandler } from './markdown';

// A conversation drawn the way Claude and Legora show agent work: your message, then one quiet
// "working" block that folds the agent's steps (tool calls, its narration between them, its
// reasoning) into a single line you can open as a timeline, then the answer, fully formatted.
// Styles: TURNS_CSS (scoped by the chat).

type Ev<T extends HarnessEvent['t']> = Extract<HarnessEvent, { t: T }>;
export type ToolCall = Ev<'tool_call'>;
export type ToolResult = Ev<'tool_result'>;

export type Step = { kind: 'tool'; call: ToolCall; result?: ToolResult } | { kind: 'note'; text: string; key: number } | { kind: 'thinking'; text: string; key: number };

export type Block =
  | { kind: 'user'; key: string; text: string }
  | { kind: 'work'; key: string; steps: Step[]; start: string; end: string; live: boolean; tokens?: number; waiting?: boolean }
  | { kind: 'card'; key: string; node: ReactNode }
  | { kind: 'answer'; key: string; text: string }
  | { kind: 'event'; key: string; ev: HarnessEvent };

/**
 * Split events into turns (each starts at a user message) and each turn into blocks. Assistant
 * text before the turn's last tool call or reasoning is narration and goes inside the working
 * block; text after it is the answer. `cardFor` can lift a tool call out as a card shown under
 * the working block (the Chief of Staff's dispatches).
 */
export function toBlocks(events: HarnessEvent[], opts: { live: boolean; waiting?: boolean; debug?: boolean; cardFor?: (call: ToolCall, result?: ToolResult) => ReactNode | undefined }): Block[] {
  const results = new Map<string, ToolResult>();
  for (const e of events) if (e.t === 'tool_result') results.set(e.id, e);

  const turns: HarnessEvent[][] = [[]];
  for (const e of events) {
    if (e.t === 'text' && e.role === 'user' && turns[turns.length - 1].length) turns.push([]);
    turns[turns.length - 1].push(e);
  }

  const out: Block[] = [];
  turns.forEach((turn, ti) => {
    if (!turn.length) return;
    const last = ti === turns.length - 1;
    const ended = turn.some((e) => e.t === 'turn_end');
    const live = last && opts.live && !ended;
    let lastWork = -1;
    turn.forEach((e, i) => {
      if (e.t === 'tool_call' || e.t === 'thinking') lastWork = i;
    });

    const steps: Step[] = [];
    const cards: Block[] = [];
    const after: Block[] = [];
    let tokens: number | undefined;
    let head: Block | undefined;
    turn.forEach((e, i) => {
      const key = `${e.ts}-${e.seq}`;
      switch (e.t) {
        case 'text':
          if (e.role === 'user') head = { kind: 'user', key, text: e.text };
          else if (e.role === 'system') after.push({ kind: 'event', key, ev: e });
          else if (i < lastWork) steps.push({ kind: 'note', text: e.text, key: e.seq });
          else after.push({ kind: 'answer', key, text: e.text });
          return;
        case 'thinking':
          steps.push({ kind: 'thinking', text: e.text, key: e.seq });
          return;
        case 'tool_call': {
          const result = results.get(e.id);
          const card = opts.cardFor?.(e, result);
          if (card) cards.push({ kind: 'card', key, node: card });
          else steps.push({ kind: 'tool', call: e, result });
          return;
        }
        case 'usage':
          tokens = (e.inputTokens ?? 0) + (e.outputTokens ?? 0) || tokens;
          return;
        case 'turn_end':
          if (e.reason !== 'done') after.push({ kind: 'event', key, ev: e });
          return;
        case 'error':
          after.push({ kind: 'event', key, ev: e });
          return;
        case 'stderr':
        case 'raw':
          if (opts.debug) after.push({ kind: 'event', key, ev: e });
          return;
        default:
          return;
      }
    });

    if (head) out.push(head);
    if (steps.length || live) {
      const first = turn[0];
      const lastEv = turn[turn.length - 1];
      out.push({ kind: 'work', key: `w-${first.ts}-${first.seq}`, steps, start: first.ts, end: lastEv.ts, live, tokens, waiting: live && opts.waiting });
    }
    out.push(...cards, ...after);
  });
  // Still running but the last turn has ended (a new turn hasn't echoed yet): show it's working.
  const lastTurn = turns[turns.length - 1];
  if (opts.live && (!lastTurn.length || lastTurn.some((e) => e.t === 'turn_end'))) {
    const now = new Date().toISOString();
    out.push({ kind: 'work', key: 'w-pending', steps: [], start: lastTurn[lastTurn.length - 1]?.ts ?? now, end: now, live: true, waiting: opts.waiting });
  }
  return out;
}

export function Conversation({ blocks, onLink }: { blocks: Block[]; onLink?: LinkHandler }) {
  return (
    <>
      {blocks.map((b) => {
        switch (b.kind) {
          case 'user':
            return (
              <div key={b.key} className="msg user">
                {b.text}
              </div>
            );
          case 'work':
            return <WorkBlock key={b.key} block={b} onLink={onLink} />;
          case 'card':
            return <Fragment key={b.key}>{b.node}</Fragment>;
          case 'answer':
            return (
              <div key={b.key} className="msg assistant">
                <Markdown text={b.text} onLink={onLink} />
              </div>
            );
          case 'event':
            return <EventLine key={b.key} ev={b.ev} />;
        }
      })}
    </>
  );
}

function EventLine({ ev }: { ev: HarnessEvent }) {
  switch (ev.t) {
    case 'text':
      return <div className="msg system">{ev.text}</div>;
    case 'error':
      return <div className="msg error">{ev.message}</div>;
    case 'turn_end':
      return <div className={`msg system ${ev.reason}`}>{ev.reason === 'error' ? 'This turn failed.' : 'Stopped.'}</div>;
    case 'stderr':
      return <pre className="debugline">stderr: {ev.text}</pre>;
    case 'raw':
      return <pre className="debugline">raw: {ev.line}</pre>;
    default:
      return null;
  }
}

// ---------------------------------------------------------------- the working block

function WorkBlock({ block, onLink }: { block: Extract<Block, { kind: 'work' }>; onLink?: LinkHandler }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!block.live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [block.live]);

  const tools = block.steps.filter((s): s is Extract<Step, { kind: 'tool' }> => s.kind === 'tool');
  const failed = tools.filter((s) => s.result && !s.result.ok).length;
  const onlyThinking = block.steps.length > 0 && block.steps.every((s) => s.kind === 'thinking');
  const ms = (block.live ? now : Date.parse(block.end)) - Date.parse(block.start);
  const lastStep = block.steps[block.steps.length - 1];

  const title = block.live ? (block.waiting ? 'Waiting for your OK' : 'Working') : onlyThinking ? `Thought for ${duration(ms)}` : `Worked for ${duration(ms)}`;
  const sub = block.live
    ? lastStep
      ? lastStep.kind === 'tool'
        ? describe(lastStep.call, lastStep.result).text
        : lastStep.kind === 'thinking'
          ? 'Thinking'
          : firstLine(lastStep.text)
      : 'Thinking'
    : [tools.length ? `${tools.length} step${tools.length === 1 ? '' : 's'}` : '', failed ? `${failed} failed` : '', block.tokens ? `${compact(block.tokens)} tokens` : ''].filter(Boolean).join(' · ');

  const canOpen = block.steps.length > 0;
  return (
    <div className={`work ${block.live ? 'live' : ''} ${open ? 'open' : ''}`}>
      <button type="button" className="work-head" aria-expanded={open} disabled={!canOpen} onClick={() => setOpen((o) => !o)}>
        <span className="work-mark" aria-hidden="true" />
        <span className="work-title">{title}</span>
        {sub && <span className={`work-sub ${block.live ? 'shimmer' : ''}`}>{sub}</span>}
        {canOpen && <span className="work-chev" aria-hidden="true" />}
      </button>
      {open && (
        <ol className="timeline">
          {block.steps.map((s) => (s.kind === 'tool' ? <ToolStep key={s.call.id} call={s.call} result={s.result} /> : <TextStep key={`${s.kind}-${s.key}`} step={s} onLink={onLink} />))}
        </ol>
      )}
    </div>
  );
}

function ToolStep({ call, result }: { call: ToolCall; result?: ToolResult }) {
  const [open, setOpen] = useState(false);
  const status = !result ? 'pending' : result.ok ? 'ok' : 'fail';
  const d = describe(call, result);
  return (
    <li className={`step ${status}`}>
      <span className="step-dot" aria-hidden="true" />
      <div className="step-main">
        <button type="button" className="step-line" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className="step-label">{d.node ?? d.text}</span>
          {d.detail && <span className="step-detail">{d.detail}</span>}
          {status === 'fail' && <span className="step-fail">failed</span>}
        </button>
        {open && (
          <div className="step-body">
            <pre>{JSON.stringify(call.input, null, 2)}</pre>
            {result?.output && <pre className="output">{result.output}</pre>}
          </div>
        )}
      </div>
    </li>
  );
}

function TextStep({ step, onLink }: { step: Extract<Step, { kind: 'note' | 'thinking' }>; onLink?: LinkHandler }) {
  const [more, setMore] = useState(false);
  const long = step.text.length > 280;
  return (
    <li className={`step ${step.kind}`}>
      <span className="step-dot" aria-hidden="true" />
      <div className={`step-main step-text ${long && !more ? 'clamp' : ''}`}>
        {step.kind === 'thinking' ? <div className="thinking-text">{step.text}</div> : <Markdown text={step.text} onLink={onLink} />}
        {long && (
          <button type="button" className="quiet step-more" onClick={() => setMore((m) => !m)}>
            {more ? 'Less' : 'More'}
          </button>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- tool calls in words

const base = (p: unknown) =>
  String(p ?? '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop() ?? '';
const clip = (s: unknown, n = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const host = (u: unknown) => {
  try {
    return new URL(String(u)).host.replace(/^www\./, '');
  } catch {
    return clip(u, 40);
  }
};
const firstLine = (s: string) => clip(s.split('\n').find((l) => l.trim()) ?? '', 80);
const parseJson = (s?: string): Record<string, any> | undefined => {
  try {
    return s ? JSON.parse(s) : undefined;
  } catch {
    return undefined;
  }
};

/** The Meta-Harness tool behind a CLI's name for it: "mcp__metaharness__dispatch" (Claude), "metaharness.dispatch" (Codex). */
export function harnessTool(name: string): string | undefined {
  const m = name.match(/^(?:mcp__metaharness__|metaharness[.:/])(.+)$/);
  return m?.[1];
}

/** A tool call as a short sentence, plus a muted detail (a path, a count). */
export function describe(call: ToolCall, result?: ToolResult): { text: string; node?: ReactNode; detail?: string } {
  const i = (call.input ?? {}) as Record<string, any>;
  const lines = result?.output ? result.output.split('\n').filter((l) => l.trim()).length : 0;
  const mh = harnessTool(call.name);
  if (mh) {
    const out = parseJson(result?.output);
    const words: Record<string, string> = {
      list_projects: 'Looked over your projects',
      get_project_status: `Read ${i.project ?? 'a project'}'s notes and open work`,
      create_packet: `Wrote a brief: ${clip(i.title, 50)}`,
      dispatch: out?.rejected ? `Didn't start ${i.packet_id ?? 'a task'}: ${clip(out.rejected, 60)}` : `Started ${i.packet_id ?? 'a task'}`,
      list_runs: i.project ? `Checked ${i.project}'s tasks` : 'Checked the tasks',
      read_result: `Read the result of ${i.packet_id ?? 'a task'}`,
      cancel: 'Cancelled a task',
    };
    return { text: words[mh] ?? mh.replace(/_/g, ' '), detail: mh === 'create_packet' && out?.packet_id ? String(out.packet_id) : undefined };
  }
  const mcp = call.name.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
  if (mcp) return { text: `Used ${mcp[2].replace(/_/g, ' ')}`, detail: mcp[1] };
  switch (call.name) {
    case 'Read':
      return { text: `Read ${base(i.file_path) || 'a file'}` };
    case 'Write':
      return { text: `Wrote ${base(i.file_path) || 'a file'}` };
    case 'Edit':
    case 'MultiEdit':
      return { text: `Edited ${base(i.file_path) || 'a file'}` };
    case 'NotebookEdit':
      return { text: `Edited ${base(i.notebook_path) || 'a notebook'}` };
    case 'Grep':
      return { text: `Searched for “${clip(i.pattern, 40)}”`, detail: result ? `${lines} match${lines === 1 ? '' : 'es'}` : base(i.path) || undefined };
    case 'Glob':
      return { text: `Looked for ${clip(i.pattern, 40)}`, detail: result ? `${lines} file${lines === 1 ? '' : 's'}` : undefined };
    case 'LS':
      return { text: `Listed ${base(i.path) || 'a folder'}` };
    case 'Bash':
    case 'shell': {
      const cmd = Array.isArray(i.command) ? i.command.join(' ') : i.command;
      return { text: `Ran ${clip(cmd, 48)}`, node: <>Ran <code>{clip(cmd, 48)}</code></> };
    }
    case 'WebFetch':
      return { text: `Read ${host(i.url)}` };
    case 'WebSearch':
    case 'web_search':
      return { text: `Searched the web for “${clip(i.query, 40)}”` };
    case 'Task':
    case 'Agent':
      return { text: `Handed off: ${clip(i.description ?? i.prompt, 50)}` };
    case 'TodoWrite':
      return { text: 'Updated its plan' };
    case 'file_change': {
      const files = Array.isArray(i.changes) ? i.changes.map((c: any) => base(c.path)).filter(Boolean) : [];
      return { text: files.length === 1 ? `Edited ${files[0]}` : `Edited ${files.length || 'some'} files`, detail: files.length > 1 ? clip(files.join(', '), 50) : undefined };
    }
    default:
      return { text: call.name };
  }
}

function duration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60 ? `${s % 60}s` : ''}`.trim() : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function compact(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}

export const TURNS_CSS = `
.work { margin: 14px 0; }
.work-head { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; padding: 5px 12px 5px 9px; border-radius: 999px; background: rgba(255, 255, 255, 0.6); box-shadow: var(--chip-shadow); color: var(--moss); font-weight: 400; }
.work-head:disabled { opacity: 1; cursor: default; }
.work-head:hover:not(:disabled) { background: #fff; }
.work-mark { flex: none; width: 14px; height: 14px; border-radius: 50%; background: conic-gradient(from 200deg, #c7c7cc, #8e8e93, #c7c7cc); -webkit-mask: radial-gradient(circle, transparent 3.5px, #000 4px); mask: radial-gradient(circle, transparent 3.5px, #000 4px); }
.work.live .work-mark { background: conic-gradient(from 0deg, transparent 0 25%, var(--moss) 100%); animation: mh-spin 0.9s linear infinite; }
.work-title { font-weight: 500; font-size: 12.5px; white-space: nowrap; }
.work-sub { font-size: 12px; color: var(--lichen); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.work-sub code { font-size: 11px; }
.shimmer { background: linear-gradient(90deg, var(--lichen) 0%, var(--lichen) 40%, #c7c7cc 50%, var(--lichen) 60%, var(--lichen) 100%); background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: mh-shimmer 2.2s linear infinite; }
.work-chev { flex: none; width: 6px; height: 6px; border-right: 1.5px solid var(--faint); border-bottom: 1.5px solid var(--faint); transform: translateY(-2px) rotate(45deg); transition: transform 0.15s; margin-left: 2px; }
.work.open .work-chev { transform: translateY(1px) rotate(-135deg); }

.timeline { list-style: none; margin: 8px 0 4px 6px; padding: 0 0 0 14px; border-left: 1px solid var(--line-strong); display: flex; flex-direction: column; gap: 2px; }
.step { position: relative; display: flex; align-items: flex-start; min-width: 0; }
.step-dot { position: absolute; left: -18.5px; top: 9px; width: 8px; height: 8px; border-radius: 50%; background: #d1d1d6; box-shadow: 0 0 0 3px var(--mist); }
.step.ok .step-dot { background: #aeb4ba; }
.step.fail .step-dot { background: var(--fault); }
.step.pending .step-dot { background: var(--moss); animation: breathe 2s ease-out infinite; }
.step.note .step-dot, .step.thinking .step-dot { background: transparent; border: 1.5px solid #c7c7cc; }
.step-main { flex: 1; min-width: 0; }
.step-line { display: flex; align-items: baseline; gap: 8px; width: 100%; text-align: left; background: transparent; box-shadow: none; border-radius: 8px; padding: 3px 8px; font-weight: 400; color: var(--moss); font-size: 12.5px; }
.step-line:hover { background: rgba(0, 0, 0, 0.04); box-shadow: none; }
.step-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-label code { font-size: 11.5px; }
.step-detail { flex: none; font-size: 11.5px; color: var(--faint); }
.step-fail { flex: none; font-size: 11.5px; color: var(--fault); }
.step-body { padding: 2px 8px 6px; }
.step-body pre { margin: 4px 0 0; max-height: 260px; overflow: auto; font-family: var(--mono); font-size: 11.5px; padding: 8px 10px; border-radius: 10px; background: rgba(0, 0, 0, 0.035); border: none; white-space: pre-wrap; }
.step-text { padding: 3px 8px; color: var(--lichen); }
.step-text .md { font-size: 12.5px; line-height: 1.55; color: var(--lichen); }
.step-text .md p { margin: 0 0 4px; }
.thinking-text { font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; font-style: italic; }
.step-text.clamp .md, .step-text.clamp .thinking-text { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.step-more { padding: 0 6px; font-size: 11.5px; margin-left: -6px; }
`;

/** The working block's animations: @-rules, so kept out of the scoped sheet. */
export const TURNS_MOTION = `
@keyframes mh-spin { to { transform: rotate(360deg); } }
@keyframes mh-shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@media (prefers-reduced-motion: reduce) { .chat .work.live .work-mark, .chat .shimmer { animation: none; } .chat .shimmer { color: var(--lichen); background: none; } }
`;
