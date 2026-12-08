import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FromWebview, RunChoice, RunCommand, ToWebview } from '../src/ui/chatPanel';
import type { HarnessEvent, RunRecord, RunStatus } from '../src/core/types';
import { channel } from './bridge';
import { STATUS_LOOK, OUTCOME_WORD } from './glass';

const ch = channel<ToWebview, FromWebview>('chat');

/** Show another task in this page's Chat (docked surfaces only). */
export const selectRun = (runId: string) => ch.post({ type: 'select', runId });

const CAN_SEND: RunStatus[] = ['idle', 'interrupted', 'stalled', 'failed', 'review', 'pr_open'];
const ACTIVE: RunStatus[] = ['starting', 'running', 'awaiting_approval'];

type ToolCall = Extract<HarnessEvent, { t: 'tool_call' }>;
type ToolResult = Extract<HarnessEvent, { t: 'tool_result' }>;

/**
 * One conversation with one agent. `docked` (side bar or Meta-Harness tab) adds a task picker
 * and a pop-out button; an editor tab for a single run has neither.
 */
export function ChatApp({ docked, savedRunId, onRunChange }: { docked: boolean; savedRunId?: string; onRunChange?: (runId?: string) => void }) {
  const [run, setRun] = useState<RunRecord>();
  const [events, setEvents] = useState<HarnessEvent[]>([]);
  const [meta, setMeta] = useState({ projectName: '', agentLabel: '', readOnly: false });
  const [draft, setDraft] = useState('');
  const [showDebug, setShowDebug] = useState(false);
  const [banner, setBanner] = useState<string>();
  const [empty, setEmpty] = useState(false);
  const [choices, setChoices] = useState<RunChoice[]>([]);
  const scroller = useRef<HTMLElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const off = ch.listen((m) => {
      if (m.type === 'init') {
        setEmpty(false);
        setBanner(undefined);
        stick.current = true;
        setRun(m.run);
        setEvents(m.events);
        setMeta({ projectName: m.projectName, agentLabel: m.agentLabel, readOnly: m.readOnly });
        onRunChange?.(m.run.runId);
      } else if (m.type === 'event') {
        setEvents((prev) => (prev.some((p) => p.seq === m.ev.seq) ? prev : [...prev, m.ev]));
      } else if (m.type === 'run') {
        setRun((prev) => (prev && prev.runId !== m.run.runId ? prev : m.run));
      } else if (m.type === 'empty') {
        setRun(undefined);
        setEvents([]);
        setEmpty(true);
        onRunChange?.(undefined);
      } else if (m.type === 'choices') {
        setChoices(m.runs);
      } else if (m.type === 'error') {
        setBanner(m.message);
      }
    });
    ch.post({ type: 'ready', runId: savedRunId });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow new output unless the reader has scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events, run?.runId]);
  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 80;
  };

  const results = useMemo(() => {
    const m = new Map<string, ToolResult>();
    for (const e of events) if (e.t === 'tool_result') m.set(e.id, e);
    return m;
  }, [events]);

  if (!run) {
    return (
      <div className="chat">
        {!empty ? (
          <div className="empty">Loading…</div>
        ) : (
          <div className="docked-empty">
            <p>Open a task in Workspace to talk with its agent here.</p>
            {choices.length > 0 && <Picker choices={choices} />}
          </div>
        )}
      </div>
    );
  }

  const canSend = !meta.readOnly && CAN_SEND.includes(run.status) && !run.worktreeRemoved;
  const active = ACTIVE.includes(run.status);
  const send = () => {
    if (!draft.trim() || !canSend) return;
    ch.post({ type: 'send', text: draft });
    setDraft('');
    setBanner(undefined);
    stick.current = true;
  };

  return (
    <div className="chat">
      <header className="glass">
        {docked ? (
          <div className="docked-top">
            <Picker choices={choices} current={run} />
            <button className="quiet" title="Open this chat in an editor tab" aria-label="Open in editor" onClick={() => ch.post({ type: 'popOut' })}>
              ↗
            </button>
          </div>
        ) : (
          <div className="title">
            <span className="packet">{run.packetId}</span> {run.title}
          </div>
        )}
        <div className="sub">
          {meta.projectName} · {meta.agentLabel}
          {run.model ? ` ${run.model}` : ''} · <code>{run.branch}</code>
        </div>
        <div className="actions">
          <span className="status">
            <span className={`dot ${STATUS_LOOK[run.status]?.[0] ?? ''}`} aria-hidden="true" />
            {(run.outcome && OUTCOME_WORD[run.outcome]) || STATUS_LOOK[run.status]?.[1] || run.status}
          </span>
          {!meta.readOnly && <Actions run={run} canSend={canSend} active={active} />}
          <label className="debug">
            <input type="checkbox" checked={showDebug} onChange={(e) => setShowDebug(e.target.checked)} /> debug output
          </label>
        </div>
        {meta.readOnly && <div className="notice info">View-only: another VS Code window is running your agents.</div>}
        {banner && (
          <div className="notice error" role="alert" onClick={() => setBanner(undefined)}>
            {banner}
          </div>
        )}
      </header>

      <main ref={scroller} onScroll={onScroll}>
        <div className="thread">
        {events.map((e) => (
          <EventView key={e.seq} ev={e} results={results} showDebug={showDebug} />
        ))}
        {active && (
          <div className="working">
            <span className="dot live" aria-hidden="true" /> Working…
          </div>
        )}
        </div>
      </main>

      <footer className="glass">
        <textarea
          value={draft}
          disabled={!canSend}
          placeholder={canSend ? 'Message the agent… (Ctrl/Cmd+Enter to send)' : statusHint(run.status, meta.readOnly)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button className="primary" disabled={!canSend || !draft.trim()} onClick={send}>
          Send
        </button>
      </footer>
    </div>
  );
}

/** Docked only: switch which task the Chat section shows. */
function Picker({ choices, current }: { choices: RunChoice[]; current?: RunRecord }) {
  const list = current && !choices.some((c) => c.runId === current.runId) ? [{ runId: current.runId, label: current.title, status: current.status }, ...choices] : choices;
  return (
    <select
      className="picker"
      aria-label="Task"
      value={current?.runId ?? ''}
      onChange={(e) => e.target.value && ch.post({ type: 'select', runId: e.target.value })}
    >
      {!current && <option value="">Choose a task…</option>}
      {list.map((c) => (
        <option key={c.runId} value={c.runId}>
          {c.label}
        </option>
      ))}
    </select>
  );
}

const cmd = (command: RunCommand) => ch.post({ type: 'command', command });

function Btn({ c, label, primary, title }: { c: RunCommand; label: string; primary?: boolean; title?: string }) {
  return (
    <button className={primary ? 'primary' : ''} title={title} onClick={() => cmd(c)}>
      {label}
    </button>
  );
}

/** Header buttons for the run's current state; each maps to a `metaharness.*` command (§4.9 finish flow). */
function Actions({ run, canSend, active }: { run: RunRecord; canSend: boolean; active: boolean }) {
  const s = run.status;
  const finished = s === 'done' || s === 'cancelled';
  return (
    <>
      {active && <Btn c="interruptRun" label="Stop" primary />}
      {['interrupted', 'stalled', 'failed'].includes(s) && <Btn c="resumeRun" label="Resume" primary />}
      {s === 'review' && (
        <>
          <Btn c="reviewDiff" label="Review diff" />
          <Btn c="mergeRun" label="Merge…" primary />
          <Btn c="discardRun" label="Discard…" />
        </>
      )}
      {s === 'pr_open' && (
        <>
          <Btn c="openPr" label="Open PR" primary />
          <Btn c="checkPr" label="Check PR" />
        </>
      )}
      {['idle', 'interrupted', 'stalled', 'failed'].includes(s) && <Btn c="finishRun" label="Finish…" title="Review and merge, or hand off to the pull request" />}
      {canSend && run.sessionId && <Btn c="openTerminal" label="Terminal" title="Open the CLI's own terminal UI on this session" />}
      {!finished && !['review', 'pr_open'].includes(s) && <Btn c="cancelRun" label="Cancel" />}
      {finished && run.prUrl && <Btn c="openPr" label="Open PR" />}
      {finished && !run.worktreeRemoved && <Btn c="cleanupRun" label="Remove worktree" />}
    </>
  );
}

function statusHint(s: RunStatus, readOnly: boolean): string {
  if (readOnly) return 'Read-only window';
  if (s === 'queued') return 'Queued — waiting for a free agent slot';
  if (s === 'interactive') return 'In terminal mode — close the terminal to return here';
  if (s === 'done' || s === 'cancelled') return `Run is ${s}`;
  if (s === 'review' || s === 'pr_open') return 'Worktree removed — this run is finished';
  return 'Agent is working…';
}

function EventView({ ev, results, showDebug }: { ev: HarnessEvent; results: Map<string, ToolResult>; showDebug: boolean }) {
  switch (ev.t) {
    case 'text':
      if (ev.role === 'user') return <div className="msg user">{ev.text}</div>;
      if (ev.role === 'system') return <div className="msg system">{ev.text}</div>;
      return (
        <div className="msg assistant">
          <RichText text={ev.text} />
        </div>
      );
    case 'tool_call':
      return <ToolView call={ev} result={results.get(ev.id)} />;
    case 'error':
      return <div className="msg error">{ev.message}</div>;
    case 'usage':
      if (ev.inputTokens === undefined && ev.outputTokens === undefined) return null;
      return (
        <div className="usage">
          {fmt(ev.inputTokens)} in · {fmt(ev.outputTokens)} out{ev.costUsd ? ` · $${ev.costUsd.toFixed(4)}` : ''}
        </div>
      );
    case 'turn_end':
      return ev.reason === 'done' ? null : <div className={`msg system ${ev.reason}`}>Turn {ev.reason === 'error' ? 'failed' : 'interrupted'}</div>;
    case 'stderr':
      return showDebug ? <pre className="debugline">stderr: {ev.text}</pre> : null;
    case 'raw':
      return showDebug ? <pre className="debugline">raw: {ev.line}</pre> : null;
    default:
      return null;
  }
}

function ToolView({ call, result }: { call: ToolCall; result?: ToolResult }) {
  const status = !result ? 'pending' : result.ok ? 'ok' : 'fail';
  return (
    <details className={`tool ${status}`}>
      <summary>
        <span className="icon">{status === 'pending' ? '◌' : status === 'ok' ? '✓' : '✗'}</span>
        <span className="name">{call.name}</span>
        <span className="hint">{toolHint(call.input)}</span>
      </summary>
      <pre>{JSON.stringify(call.input, null, 2)}</pre>
      {result?.output && <pre className="output">{result.output}</pre>}
    </details>
  );
}

function toolHint(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const o = input as Record<string, unknown>;
  const v = o.command ?? o.file_path ?? o.path ?? o.pattern ?? o.url ?? o.query ?? o.description;
  if (Array.isArray(v)) return v.join(' ').slice(0, 120);
  return typeof v === 'string' ? v.slice(0, 120) : '';
}

/** Minimal markdown: fenced code blocks and inline code. */
function RichText({ text }: { text: string }) {
  const parts = text.split(/```[^\n]*\n?/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <pre key={i}>{p.replace(/\n$/, '')}</pre>
        ) : (
          <span key={i}>
            {p.split(/(`[^`\n]+`)/).map((s, j) => (s.startsWith('`') && s.endsWith('`') && s.length > 2 ? <code key={j}>{s.slice(1, -1)}</code> : s))}
          </span>
        ),
      )}
    </>
  );
}

const fmt = (n?: number) => (n === undefined ? '–' : n.toLocaleString());
