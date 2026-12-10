import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CosRun, FromWebview, RunChoice, RunCommand, ToWebview } from '../src/ui/chatPanel';
import type { CosState } from '../src/core/cos';
import type { HistoryEntry } from '../src/core/history';
import type { ProjectOverview } from '../src/core/projectInfo';
import type { HarnessEvent, RunRecord, RunStatus } from '../src/core/types';
import { channel } from './bridge';
import { STATUS_LOOK, OUTCOME_WORD } from './glass';

const ch = channel<ToWebview, FromWebview>('chat');

/** Show another task in this page's Chat (docked surfaces only). */
export const selectRun = (runId: string) => ch.post({ type: 'select', runId });
/** Show the Chief of Staff in this page's Chat (docked surfaces only). */
export const selectCos = () => ch.post({ type: 'showCos' });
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
  const [meta, setMeta] = useState({ projectName: '', agentLabel: '', readOnly: false, hasResult: false, approvalsInCli: false });
  const [draft, setDraft] = useState('');
  const [showDebug, setShowDebug] = useState(false);
  const [banner, setBanner] = useState<string>();
  const [empty, setEmpty] = useState(false);
  const [choices, setChoices] = useState<RunChoice[]>([]);
  const [projects, setProjects] = useState<Projects>([]);
  const [project, setProject] = useState<ProjectOverview>();
  const [cos, setCos] = useState<CosModel>();
  const scroller = useRef<HTMLElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const off = ch.listen((m) => {
      if (m.type === 'cos') {
        setCos({ state: m.state, agentLabel: m.agentLabel, runs: m.runs, readOnly: m.readOnly });
        setProject(undefined);
        setRun(undefined);
        setEmpty(false);
        onRunChange?.('cos');
      } else if (m.type === 'cosEvent') {
        setCos((c) => (c && !c.state.events.some((e) => e.seq === m.ev.seq && e.ts === m.ev.ts) ? { ...c, state: { ...c.state, events: [...c.state.events, m.ev] } } : c));
      } else if (m.type === 'cosState') {
        setCos((c) => (c ? { ...c, state: { ...c.state, ...m.state, events: m.state.day !== c.state.day ? [] : c.state.events } } : c));
      } else if (m.type === 'cosRuns') {
        setCos((c) => (c ? { ...c, runs: m.runs } : c));
      } else if (m.type === 'init') {
        setCos(undefined);
        setProject(undefined);
        setEmpty(false);
        setBanner(undefined);
        stick.current = true;
        setRun(m.run);
        setEvents(m.events);
        setMeta({ projectName: m.projectName, agentLabel: m.agentLabel, readOnly: m.readOnly, hasResult: !!m.hasResult, approvalsInCli: !!m.approvalsInCli });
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
        setCos(undefined);
        setEvents([]);
        setEmpty(false);
        onRunChange?.(`p:${m.info.id}`);
      } else if (m.type === 'empty') {
        setCos(undefined);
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
    ch.post(savedRunId === 'cos' ? { type: 'ready', cos: true } : savedRunId?.startsWith('p:') ? { type: 'ready', projectId: savedRunId.slice(2) } : { type: 'ready', runId: savedRunId });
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

  if (cos) {
    return <CosView model={cos} docked={docked} choices={choices} projects={projects} />;
  }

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
        {meta.approvalsInCli && !finished && <div className="notice info">This project asks before tools run, but {meta.agentLabel} can't send its questions here. Answer them in its Terminal.</div>}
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
        {active && !run.pendingApproval && (
          <div className="working">
            <span className="dot live" aria-hidden="true" /> Working…
          </div>
        )}
        </div>
      </main>

      {run.pendingApproval && !meta.readOnly && <ApprovalDrawer key={run.pendingApproval.id} request={run.pendingApproval} />}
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
          placeholder={canSend ? 'Message the agent…' : statusHint(run.status, meta.readOnly)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-bar">
          <span className="composer-hint">{canSend ? 'Ctrl/Cmd + Enter to send' : ''}</span>
          <button className="primary send" aria-label="Send" title="Send (Ctrl/Cmd+Enter)" disabled={!canSend || !draft.trim()} onClick={send}>
            ↑
          </button>
        </div>
      </footer>
      )}
    </div>
  );
}

/** Docked only: switch what the Chat shows: a task, or a project's overview (`p:<id>`). */
function Picker({ choices, projects, current, currentProject, currentCos }: { choices: RunChoice[]; projects: Projects; current?: RunRecord; currentProject?: string; currentCos?: boolean }) {
  const list = current && !choices.some((c) => c.runId === current.runId) ? [{ runId: current.runId, label: current.title, status: current.status }, ...choices] : choices;
  const value = currentCos ? 'cos' : currentProject ? `p:${currentProject}` : (current?.runId ?? '');
  return (
    <select
      className="picker"
      aria-label="Show"
      value={value}
      onChange={(e) => {
        const v = e.target.value;
        if (!v) return;
        if (v === 'cos') ch.post({ type: 'showCos' });
        else if (v.startsWith('p:')) ch.post({ type: 'showProject', projectId: v.slice(2) });
        else ch.post({ type: 'select', runId: v });
      }}
    >
      {!value && <option value="">Choose a task or project…</option>}
      <option value="cos">Chief of Staff</option>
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

// ---------------------------------------------------------------- Approval Drawer (§4.6)

type Approval = NonNullable<RunRecord['pendingApproval']>;

/** What the tool wants to do: the command, the edit as a diff, the file it writes, or its input. */
function ApprovalPreview({ tool, input }: { tool: string; input: Record<string, any> }) {
  if (typeof input.command === 'string') return <pre className="ap-code">{input.command}</pre>;
  if (typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    return (
      <pre className="ap-code ap-diff">
        {input.old_string.split('\n').map((l: string, i: number) => (
          <span key={`o${i}`} className="del">
            - {l}
            {'\n'}
          </span>
        ))}
        {input.new_string.split('\n').map((l: string, i: number) => (
          <span key={`n${i}`} className="add">
            + {l}
            {'\n'}
          </span>
        ))}
      </pre>
    );
  }
  if (typeof input.content === 'string') {
    const lines = input.content.split('\n');
    return <pre className="ap-code">{lines.slice(0, 40).join('\n') + (lines.length > 40 ? `\n… ${lines.length - 40} more lines` : '')}</pre>;
  }
  const rest = Object.keys(input).length ? JSON.stringify(input, null, 2) : `${tool} (no input)`;
  return <pre className="ap-code">{rest.slice(0, 3000)}</pre>;
}

function ApprovalDrawer({ request }: { request: Approval }) {
  const [denying, setDenying] = useState(false);
  const [why, setWhy] = useState('');
  const input = (request.input ?? {}) as Record<string, any>;
  const target = input.file_path ?? input.notebook_path ?? input.path ?? input.url;
  const answer = (decision: 'once' | 'session' | 'deny', message?: string) => ch.post({ type: 'approve', id: request.id, decision, message });
  return (
    <section className="approval glass" role="alertdialog" aria-label={`The agent wants to use ${request.tool}`}>
      <div className="ap-head">
        <span className="ap-badge">
          <span className="dot waiting" aria-hidden="true" /> Needs your OK
        </span>
        <span className="ap-tool">{request.tool}</span>
        {target && <code className="ap-target">{String(target)}</code>}
      </div>
      <ApprovalPreview tool={request.tool} input={input} />
      {denying ? (
        <div className="ap-deny">
          <input autoFocus value={why} placeholder="Tell the agent why, or what to do instead (optional)" onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && answer('deny', why)} />
          <button className="quiet" onClick={() => setDenying(false)}>
            Back
          </button>
          <button className="danger-btn" onClick={() => answer('deny', why)}>
            Deny
          </button>
        </div>
      ) : (
        <div className="ap-actions">
          <button className="primary" onClick={() => answer('once')}>
            Allow once
          </button>
          <button onClick={() => answer('session')} title={`Allow ${request.tool} for the rest of this task without asking`}>
            Allow for this task
          </button>
          <button className="quiet" onClick={() => setDenying(true)}>
            Deny…
          </button>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Chief of Staff

interface CosModel {
  state: CosState;
  agentLabel: string;
  runs: CosRun[];
  readOnly: boolean;
}

/** Tool names as the CLI reports them: "mcp__metaharness__dispatch" (Claude), "metaharness.dispatch" (Codex). */
const cosTool = (name: string) => name.replace(/^mcp__metaharness__|^metaharness[.:/]/, '');

function parseJson(text?: string): Record<string, any> | undefined {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The Chief of Staff's conversation: what you asked, what it planned and started (as live cards), what it said. */
function CosView({ model, docked, choices, projects }: { model: CosModel; docked: boolean; choices: RunChoice[]; projects: Projects }) {
  const { state, agentLabel, runs, readOnly } = model;
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLElement>(null);
  const stick = useRef(true);
  const running = state.status === 'running';
  const results = useMemo(() => {
    const m = new Map<string, ToolResult>();
    for (const e of state.events) if (e.t === 'tool_result') m.set(e.id, e);
    return m;
  }, [state.events]);
  const byRun = useMemo(() => new Map(runs.map((r) => [r.runId, r])), [runs]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [state.events.length, running]);
  const send = () => {
    if (!draft.trim() || running || readOnly) return;
    ch.post({ type: 'send', text: draft });
    setDraft('');
    stick.current = true;
  };
  const shown = state.events.filter((e) => e.t !== 'tool_result' && e.t !== 'usage' && !(e.t === 'turn_end' && e.reason === 'done'));

  return (
    <div className="chat cos">
      <header className="glass">
        {docked ? (
          <div className="docked-top">
            <Picker choices={choices} projects={projects} currentCos />
          </div>
        ) : (
          <div className="title">Chief of Staff</div>
        )}
        <div className="sub">
          {agentLabel} · today's conversation · sees your projects only through Meta-Harness
        </div>
        <div className="actions">
          <span className="status">
            <span className={`dot ${running ? 'live' : 'idle'}`} aria-hidden="true" />
            {running ? 'Working' : 'Ready'}
          </span>
          {running && (
            <button className="primary" onClick={() => ch.post({ type: 'cosAction', action: 'interrupt' })}>
              Stop
            </button>
          )}
          {!running && state.events.length > 0 && (
            <button title="Start a fresh conversation; today's stays in the history" onClick={() => ch.post({ type: 'cosAction', action: 'newSession' })}>
              New conversation
            </button>
          )}
        </div>
        {readOnly && <div className="notice info">Connecting to the Meta-Harness background process…</div>}
        {state.error && (
          <div className="notice error" role="alert">
            {state.error}
          </div>
        )}
      </header>

      <main
        ref={scroller}
        onScroll={() => {
          const el = scroller.current;
          if (el) stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 80;
        }}
      >
        <div className="thread">
          {shown.length === 0 && (
            <div className="cos-intro">
              <p>Tell the Chief of Staff what you need across your projects. It reads each project's notes and open work, writes a task brief for each piece, and starts the agents. Each one shows up here as a card you can open.</p>
              <p className="muted">For example: "Fix the token refresh race in api-core, and add dark-mode tokens to billing-web once that's merged."</p>
            </div>
          )}
          {shown.map((e) =>
            e.t === 'tool_call' ? (
              <CosToolView key={`${e.ts}-${e.seq}`} call={e} result={results.get(e.id)} runs={byRun} />
            ) : (
              <EventView key={`${e.ts}-${e.seq}`} ev={e} results={results} showDebug={false} />
            ),
          )}
          {running && (
            <div className="working">
              <span className="dot live" aria-hidden="true" /> Working…
            </div>
          )}
        </div>
      </main>

      <footer className="glass">
        <textarea
          value={draft}
          disabled={readOnly}
          placeholder={running ? 'The Chief of Staff is answering…' : 'Give me a task to work on…'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-bar">
          <span className="composer-hint">Ctrl/Cmd + Enter to send</span>
          <button className="primary send" aria-label="Send" title="Send (Ctrl/Cmd+Enter)" disabled={running || readOnly || !draft.trim()} onClick={send}>
            ↑
          </button>
        </div>
      </footer>
    </div>
  );
}

/** One Meta-Harness tool call, in words; a dispatch becomes a card for the run it started. */
function CosToolView({ call, result, runs }: { call: ToolCall; result?: ToolResult; runs: Map<string, CosRun> }) {
  const name = cosTool(call.name);
  const input = (call.input ?? {}) as Record<string, any>;
  const out = parseJson(result?.output);
  const failed = result && (!result.ok || (!out && name !== 'read_result'));
  if (name === 'dispatch') {
    const run = out?.run_id ? runs.get(String(out.run_id)) : undefined;
    if (run) return <DispatchCard run={run} />;
    return (
      <div className={`cos-step ${out?.rejected || failed ? 'warn' : ''}`}>
        {!result ? 'Starting' : out?.rejected ? `Not started: ${out.rejected}` : failed ? `Couldn't start: ${result.output ?? ''}` : 'Started'} {String(input.packet_id ?? '')}
      </div>
    );
  }
  const words: Record<string, string> = {
    list_projects: 'Looked over the projects',
    get_project_status: `Read ${input.project ?? 'a project'}'s notes and open work`,
    create_packet: out?.packet_id ? `Wrote the brief ${out.packet_id} · ${input.title ?? ''}` : `Writing a brief · ${input.title ?? ''}`,
    list_runs: input.project ? `Checked ${input.project}'s tasks` : 'Checked the tasks',
    read_result: `Read the result of ${input.packet_id ?? 'a task'}`,
    cancel: 'Cancelled a run',
  };
  return (
    <details className={`cos-step ${failed && result?.output && !out ? 'warn' : ''}`}>
      <summary>
        <span className="icon">{!result ? '◌' : result.ok ? '✓' : '✗'}</span> {words[name] ?? name}
      </summary>
      <pre>{JSON.stringify(call.input, null, 2)}</pre>
      {result?.output && <pre className="output">{result.output.slice(0, 4000)}</pre>}
    </details>
  );
}

function DispatchCard({ run }: { run: CosRun }) {
  const [dot, word] = STATUS_LOOK[run.status] ?? ['', run.status];
  return (
    <button className="dispatch glass" title="Open this task in its own tab" onClick={() => ch.post({ type: 'popOutRun', runId: run.runId })}>
      <span className="dispatch-top">
        <span className="packet">{run.packetId}</span>
        <strong>{run.title}</strong>
      </span>
      <span className="dispatch-meta">
        <span className={`dot ${dot}`} aria-hidden="true" />
        {(run.outcome && OUTCOME_WORD[run.outcome]) || word} · {run.project} · {AGENT_LABEL[run.agent] ?? run.agent}
      </span>
    </button>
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
          placeholder={`Start a task in ${info.name}…`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              start();
            }
          }}
        />
        <div className="composer-bar">
          <span className="composer-hint">First line becomes the title</span>
          <button className="primary" disabled={!draft.trim()} onClick={start}>
            Start task
          </button>
        </div>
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
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
        if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) continue; // the |---|---| rule
        rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
      }
      const [head, ...body] = rows;
      blocks.push(
        <div className="md-table" key={key++}>
          <table>
            <thead>
              <tr>
                {head.map((c, n) => (
                  <th key={n}>
                    <Inline text={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((r, n) => (
                <tr key={n}>
                  {r.map((c, m) => (
                    <td key={m}>
                      <Inline text={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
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
      for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*([-*]|\d+\.)\s|\s*\|.*\|\s*$)/.test(lines[i]); i++) para.push(lines[i]);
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
          <Markdown text={ev.text} />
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


const fmt = (n?: number) => (n === undefined ? '–' : n.toLocaleString());
