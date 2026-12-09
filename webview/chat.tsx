import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FromWebview, RunChoice, RunCommand, ToWebview } from '../src/ui/chatPanel';
import type { HistoryEntry } from '../src/core/history';
import type { ProjectOverview } from '../src/core/projectInfo';
import type { HarnessEvent, RunRecord, RunStatus } from '../src/core/types';
import { channel } from './bridge';
import { STATUS_LOOK, OUTCOME_WORD } from './glass';

const ch = channel<ToWebview, FromWebview>('chat');

/** Show another task in this page's Chat (docked surfaces only). */
export const selectRun = (runId: string) => ch.post({ type: 'select', runId });
/** Show a project's overview in this page's Chat (docked surfaces only). */
export const selectProject = (projectId: string) => ch.post({ type: 'showProject', projectId });

type Projects = { id: string; name: string }[];

const CAN_SEND: RunStatus[] = ['idle', 'interrupted', 'stalled', 'failed', 'review', 'pr_open'];
const ACTIVE: RunStatus[] = ['starting', 'running', 'awaiting_approval'];

type ToolCall = Extract<HarnessEvent, { t: 'tool_call' }>;
type ToolResult = Extract<HarnessEvent, { t: 'tool_result' }>;

/**
 * One conversation with one agent, or (docked) a project's overview. `docked` (side bar or
 * Meta-Harness tab) adds a task/project picker and a pop-out button; an editor tab for a single
 * run has neither. `savedRunId` / `onRunChange` carry what's shown: a run id, or `p:<projectId>`.
 */
export function ChatApp({ docked, savedRunId, onRunChange }: { docked: boolean; savedRunId?: string; onRunChange?: (runId?: string) => void }) {
  const [run, setRun] = useState<RunRecord>();
  const [events, setEvents] = useState<HarnessEvent[]>([]);
  const [meta, setMeta] = useState({ projectName: '', agentLabel: '', readOnly: false, hasResult: false });
  const [draft, setDraft] = useState('');
  const [showDebug, setShowDebug] = useState(false);
  const [banner, setBanner] = useState<string>();
  const [empty, setEmpty] = useState(false);
  const [choices, setChoices] = useState<RunChoice[]>([]);
  const [projects, setProjects] = useState<Projects>([]);
  const [project, setProject] = useState<ProjectOverview>();
  const scroller = useRef<HTMLElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const off = ch.listen((m) => {
      if (m.type === 'init') {
        setProject(undefined);
        setEmpty(false);
        setBanner(undefined);
        stick.current = true;
        setRun(m.run);
        setEvents(m.events);
        setMeta({ projectName: m.projectName, agentLabel: m.agentLabel, readOnly: m.readOnly, hasResult: !!m.hasResult });
        onRunChange?.(m.run.runId);
      } else if (m.type === 'event') {
        setEvents((prev) => (prev.some((p) => p.seq === m.ev.seq) ? prev : [...prev, m.ev]));
      } else if (m.type === 'run') {
        setRun((prev) => (prev && prev.runId !== m.run.runId ? prev : m.run));
      } else if (m.type === 'project') {
        setProject((prev) => {
          if (prev?.id !== m.info.id) setDraft('');
          return m.info;
        });
        setRun(undefined);
        setEvents([]);
        setEmpty(false);
        onRunChange?.(`p:${m.info.id}`);
      } else if (m.type === 'empty') {
        setProject(undefined);
        setRun(undefined);
        setEvents([]);
        setEmpty(true);
        onRunChange?.(undefined);
      } else if (m.type === 'choices') {
        setChoices(m.runs);
        setProjects(m.projects);
      } else if (m.type === 'error') {
        setBanner(m.message);
      }
    });
    ch.post(savedRunId?.startsWith('p:') ? { type: 'ready', projectId: savedRunId.slice(2) } : { type: 'ready', runId: savedRunId });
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

  if (project) {
    return <ProjectView info={project} choices={choices} projects={projects} draft={draft} setDraft={setDraft} />;
  }

  if (!run) {
    return (
      <div className="chat">
        {!empty ? (
          <div className="empty">Loading…</div>
        ) : (
          <div className="docked-empty">
            <p>Open a task in Workspace to talk with its agent here.</p>
            {(choices.length > 0 || projects.length > 0) && <Picker choices={choices} projects={projects} />}
          </div>
        )}
      </div>
    );
  }

  const canSend = !meta.readOnly && CAN_SEND.includes(run.status) && !run.worktreeRemoved;
  const active = ACTIVE.includes(run.status);
  const finished = run.status === 'done' || run.status === 'cancelled';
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
            <Picker choices={choices} projects={projects} current={run} />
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
        {meta.readOnly && <div className="notice info">Connecting to the Meta-Harness background process…</div>}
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

      {finished ? (
        <footer className="glass history-foot">
          <span className="muted">This task is finished; its conversation is kept here read-only.</span>
          <span className="history-links">
            {meta.hasResult && (
              <button className="quiet" onClick={() => ch.post({ type: 'openFile', which: 'result' })}>
                Result
              </button>
            )}
            <button className="quiet" onClick={() => ch.post({ type: 'openFile', which: 'transcript' })}>
              Raw transcript
            </button>
          </span>
        </footer>
      ) : (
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
      )}
    </div>
  );
}

/** Docked only: switch what the Chat shows: a task, or a project's overview (`p:<id>`). */
function Picker({ choices, projects, current, currentProject }: { choices: RunChoice[]; projects: Projects; current?: RunRecord; currentProject?: string }) {
  const list = current && !choices.some((c) => c.runId === current.runId) ? [{ runId: current.runId, label: current.title, status: current.status }, ...choices] : choices;
  const value = currentProject ? `p:${currentProject}` : (current?.runId ?? '');
  return (
    <select
      className="picker"
      aria-label="Show"
      value={value}
      onChange={(e) => {
        const v = e.target.value;
        if (!v) return;
        if (v.startsWith('p:')) ch.post({ type: 'showProject', projectId: v.slice(2) });
        else ch.post({ type: 'select', runId: v });
      }}
    >
      {!value && <option value="">Choose a task or project…</option>}
      {list.length > 0 && (
        <optgroup label="Tasks">
          {list.map((c) => (
            <option key={c.runId} value={c.runId}>
              {c.label}
            </option>
          ))}
        </optgroup>
      )}
      {projects.length > 0 && (
        <optgroup label="Projects">
          {projects.map((p) => (
            <option key={p.id} value={`p:${p.id}`}>
              {p.name} · overview
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

const AGENT_LABEL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor Agent', copilot: 'Copilot CLI' };

/** A project's overview in the Chat area: where it stands, its notes, its tasks, and a box to start one. */
function ProjectView({ info, choices, projects, draft, setDraft }: { info: ProjectOverview; choices: RunChoice[]; projects: Projects; draft: string; setDraft: (s: string) => void }) {
  const start = () => {
    if (!draft.trim()) return;
    ch.post({ type: 'newTask', text: draft });
    setDraft('');
  };
  const g = info.git;
  return (
    <div className="chat project-view">
      <header className="glass">
        <div className="docked-top">
          <Picker choices={choices} projects={projects} currentProject={info.id} />
        </div>
        <div className="sub mono" title={info.repoPath}>
          {info.repoPath}
        </div>
        <div className="facts">
          <span className="fact">
            <span className={`dot ${info.counts.working ? 'live' : ''}`} aria-hidden="true" />
            {info.counts.working ? `${info.counts.working} working` : 'No agents working'}
            {info.counts.open > info.counts.working ? ` · ${info.counts.open - info.counts.working} other open` : ''}
          </span>
          {g.branch && (
            <span className="fact" title={g.lastCommit ? `${g.lastCommit.sha} ${g.lastCommit.subject}` : undefined}>
              <code>{g.branch}</code> {g.changed ? <span className="warn">{g.changed} uncommitted</span> : 'clean'}
            </span>
          )}
          <span className="fact">{AGENT_LABEL[info.defaultAgent] ?? info.defaultAgent}</span>
          <span className="fact">{info.finishMode === 'pr' ? 'Pull requests' : 'Review & merge here'}</span>
        </div>
        <div className="actions">
          <button onClick={() => ch.post({ type: 'projectAction', action: 'editNotes' })}>Edit notes</button>
          <button onClick={() => ch.post({ type: 'projectAction', action: 'openFolder' })}>Show folder</button>
        </div>
        {g.changed > 0 && info.finishMode === 'local' && (
          <div className="notice info">This checkout has uncommitted changes. Agents still work in their own copies, but Merge needs it committed first.</div>
        )}
      </header>

      <main>
        <div className="thread">
          {g.lastCommit && (
            <p className="muted small-line">
              Last commit <code>{g.lastCommit.sha}</code> {g.lastCommit.subject} · {g.lastCommit.when}
            </p>
          )}

          {info.openRuns.length > 0 && (
            <section className="pv-section">
              <h3>Open tasks</h3>
              <ul className="pv-runs">
                {info.openRuns.map((r) => {
                  const [dot, word] = STATUS_LOOK[r.status] ?? ['', r.status];
                  return (
                    <li key={r.runId}>
                      <button className="pv-run" onClick={() => ch.post({ type: 'select', runId: r.runId })}>
                        <span className={`dot ${dot}`} aria-hidden="true" />
                        <span className="packet">{r.packetId}</span>
                        <span className="pv-title">{r.title}</span>
                        <span className="muted">{word}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className="pv-section">
            <h3>Project notes</h3>
            {info.context ? (
              <div className="notes">
                <Markdown text={info.context} />
              </div>
            ) : (
              <p className="muted">
                No notes yet. Notes are the handoff every agent reads when it starts here: where things stand, decisions, what's next. They're updated after each task finishes, or use Edit notes.
              </p>
            )}
          </section>

          {info.history.length > 0 && (
            <section className="pv-section">
              <h3>History</h3>
              <ul className="pv-history">
                {info.history.map((h) => (
                  <li key={h.runId}>
                    <button className="result" title="Read this task's full conversation" onClick={() => ch.post({ type: 'select', runId: h.runId })}>
                      <span className="result-head">
                        <span className="packet">{h.packetId}</span>
                        <strong>{h.title}</strong>
                        <span className="muted result-when">{historyWord(h)} · {shortDate(h.when)}</span>
                      </span>
                      {h.summary && <span className="muted result-summary">{h.summary}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </main>

      <footer className="glass">
        <textarea
          value={draft}
          placeholder={`Start a task in ${info.name}… (first line becomes its title; Ctrl/Cmd+Enter)`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              start();
            }
          }}
        />
        <button className="primary" disabled={!draft.trim()} onClick={start}>
          Start task
        </button>
      </footer>
    </div>
  );
}

/** Just enough Markdown for project notes: headings, lists, code blocks, paragraphs, `code`, **bold**. */
function Markdown({ text }: { text: string }) {
  const blocks: JSX.Element[] = [];
  const lines = text.replace(/<!--[\s\S]*?-->/g, '').split('\n');
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      blocks.push(<pre key={key++}>{code.join('\n')}</pre>);
    } else if (/^#{1,6}\s/.test(line)) {
      const level = line.match(/^#+/)![0].length;
      const content = <Inline text={line.replace(/^#+\s*/, '')} />;
      blocks.push(level <= 2 ? <h4 key={key++}>{content}</h4> : <h5 key={key++}>{content}</h5>);
      i++;
    } else if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      const items: string[] = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i]); i++) items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s/, ''));
      blocks.push(
        <ul key={key++}>
          {items.map((it, n) => (
            <li key={n}>
              <Inline text={it} />
            </li>
          ))}
        </ul>,
      );
    } else if (!line.trim()) {
      i++;
    } else {
      const para: string[] = [];
      for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*([-*]|\d+\.)\s)/.test(lines[i]); i++) para.push(lines[i]);
      blocks.push(
        <p key={key++}>
          <Inline text={para.join(' ')} />
        </p>,
      );
    }
  }
  return <>{blocks}</>;
}

function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((s, n) =>
        s.startsWith('`') && s.endsWith('`') && s.length > 2 ? (
          <code key={n}>{s.slice(1, -1)}</code>
        ) : s.startsWith('**') && s.endsWith('**') && s.length > 4 ? (
          <strong key={n}>{s.slice(2, -2)}</strong>
        ) : (
          s
        ),
      )}
    </>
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

function historyWord(h: HistoryEntry): string {
  if (h.resultStatus === 'partial') return 'Partly done';
  if (h.resultStatus === 'failed') return 'Failed';
  if (h.outcome) return OUTCOME_WORD[h.outcome] ?? h.outcome;
  return h.status === 'cancelled' ? 'Cancelled' : 'Done';
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function statusHint(s: RunStatus, readOnly: boolean): string {
  if (readOnly) return 'Connecting…';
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
