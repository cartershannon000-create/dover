import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CosRun, FromWebview, ModelChoice, RunChoice, RunCommand, ToWebview } from '../src/ui/chatPanel';
import type { CosState } from '../src/core/cos';
import type { HistoryEntry } from '../src/core/history';
import type { ProjectOverview } from '../src/core/projectInfo';
import type { HarnessEvent, RunRecord, RunStatus } from '../src/core/types';
import { channel } from './bridge';
import { STATUS_LOOK, OUTCOME_WORD } from './glass';
import { Markdown } from './markdown';
import { Conversation, harnessTool, toBlocks, type TaskUpdateEvent, type ToolCall, type ToolResult } from './turns';
import { Dropdown, type DropGroup } from './menu';
import { Composer, type Command } from './composer';
import { useCosName } from './appearance';
import { dictationHint, useSpeakReplies } from './voice';

const ch = channel<ToWebview, FromWebview>('chat');
const openLink = (href: string) => ch.post({ type: 'openLink', href });
const addFiles = () => ch.post({ type: 'pickFiles' });
const listenPicked = (fn: (paths: string[]) => void) => ch.listen((m) => m.type === 'picked' && fn(m.paths));

/** The CLI's own slash commands, from its latest session start (Claude lists them; passed through, D28). */
function agentCommands(events: HarnessEvent[], agentLabel: string): Command[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.t === 'session' && e.commands?.length) return e.commands.map((c) => ({ key: `agent:${c}`, label: `/${c}`, hint: `${agentLabel} command`, group: agentLabel, insert: `/${c}` }));
  }
  return [];
}

/** Show another task in this page's Chat (docked surfaces only). */
export const selectRun = (runId: string) => ch.post({ type: 'select', runId });
/** Show the Chief of Staff in this page's Chat (docked surfaces only). */
export const selectCos = () => ch.post({ type: 'showCos' });
/** Show a project's overview in this page's Chat (docked surfaces only). */
export const selectProject = (projectId: string) => ch.post({ type: 'showProject', projectId });

type Projects = { id: string; name: string }[];

const CAN_SEND: RunStatus[] = ['idle', 'interrupted', 'stalled', 'failed', 'review', 'pr_open'];
const ACTIVE: RunStatus[] = ['starting', 'running', 'awaiting_approval'];


/**
 * One conversation with one agent, or (docked) a project's overview. `docked` (side bar or
 * Meta-Harness tab) adds a task/project picker and a pop-out button; an editor tab for a single
 * run has neither. `savedRunId` / `onRunChange` carry what's shown: a run id, or `p:<projectId>`.
 */
export function ChatApp({ docked, savedRunId, onRunChange }: { docked: boolean; savedRunId?: string; onRunChange?: (runId?: string) => void }) {
  const [run, setRun] = useState<RunRecord>();
  const [events, setEvents] = useState<HarnessEvent[]>([]);
  const [meta, setMeta] = useState({ projectName: '', agentLabel: '', readOnly: false, hasResult: false, approvalsInCli: false, models: [] as ModelChoice[] });
  const [nextModel, setNextModel] = useState<string>();
  const [draft, setDraft] = useState('');
  const [showDebug, setShowDebug] = useState(false);
  const [banner, setBanner] = useState<string>();
  const [empty, setEmpty] = useState(false);
  const [choices, setChoices] = useState<RunChoice[]>([]);
  const [projects, setProjects] = useState<Projects>([]);
  const [project, setProject] = useState<ProjectOverview>();
  const [cos, setCos] = useState<CosModel>();
  // The Chief of Staff's tasks, for the strip, and whether this task was opened from it (D34).
  const [cosRuns, setCosRuns] = useState<CosRun[]>([]);
  const [fromCos, setFromCos] = useState(false);
  const opening = useRef<string>();
  const scroller = useRef<HTMLElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const off = ch.listen((m) => {
      if (m.type === 'cos') {
        setCosRuns(m.runs);
        setCos({ state: m.state, agentLabel: m.agentLabel, runs: m.runs, readOnly: m.readOnly, model: m.model ?? '', models: m.models ?? [], autoModel: m.autoModel ?? '' });
        setProject(undefined);
        setRun(undefined);
        setEmpty(false);
        onRunChange?.('cos');
      } else if (m.type === 'cosEvent') {
        setCos((c) => (c && !c.state.events.some((e) => e.seq === m.ev.seq && e.ts === m.ev.ts) ? { ...c, state: { ...c.state, events: [...c.state.events, m.ev] } } : c));
      } else if (m.type === 'cosState') {
        setCos((c) => (c ? { ...c, state: { ...c.state, ...m.state, events: m.state.day !== c.state.day ? [] : c.state.events } } : c));
      } else if (m.type === 'cosRuns') {
        setCosRuns(m.runs);
        setCos((c) => (c ? { ...c, runs: m.runs } : c));
      } else if (m.type === 'init') {
        setCos(undefined);
        setProject(undefined);
        setEmpty(false);
        setBanner(undefined);
        stick.current = true;
        setFromCos(opening.current === m.run.runId);
        opening.current = undefined;
        setRun(m.run);
        setEvents(m.events);
        setMeta({ projectName: m.projectName, agentLabel: m.agentLabel, readOnly: m.readOnly, hasResult: !!m.hasResult, approvalsInCli: !!m.approvalsInCli, models: m.models ?? [] });
        setNextModel(undefined);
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

  const runStatus = run?.status;
  const blocks = useMemo(
    () => toBlocks(events, { live: !!runStatus && ACTIVE.includes(runStatus), waiting: runStatus === 'awaiting_approval', debug: showDebug }),
    [events, runStatus, showDebug],
  );

  /** Open one of the Chief of Staff's tasks here, with a way back (D34). */
  const openTask = (runId: string) => {
    opening.current = runId;
    ch.post({ type: 'select', runId });
  };

  if (cos) {
    return <CosView model={cos} docked={docked} choices={choices} projects={projects} onOpenTask={openTask} />;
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
  const send = (text: string) => {
    if (!text.trim() || !canSend) return;
    ch.post(nextModel !== undefined && nextModel !== (run.model ?? '') ? { type: 'send', text, model: nextModel } : { type: 'send', text });
    setDraft('');
    setNextModel(undefined);
    setBanner(undefined);
    stick.current = true;
  };
  const commands: Command[] = [...runCommands(run, { canSend, docked, showDebug, setShowDebug, hasResult: meta.hasResult }), ...(canSend ? agentCommands(events, meta.agentLabel) : [])];

  return (
    <div className="chat">
      <header className="bar">
        {fromCos && <TaskStrip runs={cosRuns} current={run.runId} onOpen={openTask} back />}
        <div className="bar-row">
          {docked ? (
            <Picker choices={choices} projects={projects} current={run} />
          ) : (
            <div className="title">
              <span className="packet">{run.packetId}</span> {run.title}
            </div>
          )}
          <span className="bar-spacer" />
          {!meta.readOnly && <MainAction run={run} />}
          {docked && (
            <button className="quiet small icon-btn" title="Open this chat in an editor tab" aria-label="Open in editor" onClick={() => ch.post({ type: 'popOut' })}>
              ↗
            </button>
          )}
        </div>
        <div className="sub">
          <span className="status">
            <span className={`dot ${STATUS_LOOK[run.status]?.[0] ?? ''}`} aria-hidden="true" />
            {(run.outcome && OUTCOME_WORD[run.outcome]) || STATUS_LOOK[run.status]?.[1] || run.status}
          </span>{' '}
          · {meta.projectName} · {meta.agentLabel} · <code>{run.branch}</code>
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
          <Conversation blocks={blocks} onLink={openLink} />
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
      <Composer
        value={draft}
        onChange={setDraft}
        onSend={send}
        canSend={canSend}
        busy={active}
        onStop={meta.readOnly ? undefined : () => cmd('interruptRun')}
        disabled={meta.readOnly || run.worktreeRemoved}
        placeholder={canSend ? `Message ${meta.agentLabel}…` : statusHint(run.status, meta.readOnly)}
        commands={meta.readOnly ? [] : commands}
        onAddFiles={canSend ? addFiles : undefined}
        listenPicked={listenPicked}
        model={{ value: nextModel ?? run.model ?? '', models: meta.models, onChange: setNextModel }}
        notice={nextModel !== undefined && nextModel !== (run.model ?? '') ? 'Model changes with your next message' : undefined}
      />
      )}
    </div>
  );
}

/** Docked only: switch what the Chat shows: a task, or a project's overview (`p:<id>`). */
function Picker({ choices, projects, current, currentProject, currentCos }: { choices: RunChoice[]; projects: Projects; current?: RunRecord; currentProject?: string; currentCos?: boolean }) {
  const cosName = useCosName();
  const list = current && !choices.some((c) => c.runId === current.runId) ? [{ runId: current.runId, label: current.title, status: current.status }, ...choices] : choices;
  const title = currentCos ? cosName : currentProject ? (projects.find((p) => p.id === currentProject)?.name ?? 'Project') : (current?.title ?? 'Choose a task or project…');
  const groups: DropGroup[] = [
    { key: 'cos', items: [{ key: 'cos', label: cosName, icon: <CosMark />, selected: !!currentCos, onSelect: () => ch.post({ type: 'showCos' }) }] },
  ];
  if (list.length)
    groups.push({
      key: 'tasks',
      heading: 'Tasks',
      items: list.map((c) => ({
        key: c.runId,
        label: c.label,
        icon: <span className={`dot ${STATUS_LOOK[c.status]?.[0] ?? ''}`} aria-hidden="true" />,
        hint: STATUS_LOOK[c.status]?.[1],
        selected: current?.runId === c.runId,
        onSelect: () => ch.post({ type: 'select', runId: c.runId }),
      })),
    });
  if (projects.length)
    groups.push({
      key: 'projects',
      heading: 'Projects',
      items: projects.map((p) => ({ key: p.id, label: p.name, hint: 'Overview', selected: currentProject === p.id, onSelect: () => ch.post({ type: 'showProject', projectId: p.id }) })),
    });
  return <Dropdown label="Show" className="title-dd" align="left" value={title} icon={currentCos ? <CosMark /> : undefined} groups={groups} />;
}

/** The Chief of Staff's mark (a placeholder until WP-26 brings the real one). */
export function CosMark() {
  return (
    <span className="ico cos" aria-hidden="true">
      ✦
    </span>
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
  model: string;
  models: ModelChoice[];
  readOnly: boolean;
  /** What model '' resolves to: the agent's cheapest (D32). */
  autoModel: string;
}

/** Tool names as the CLI reports them: "mcp__metaharness__dispatch" (Claude), "metaharness.dispatch" (Codex). */

function parseJson(text?: string): Record<string, any> | undefined {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The Chief of Staff's conversation: what you asked, what it planned and started (as live cards), what it said. */
function CosView({ model, docked, choices, projects, onOpenTask }: { model: CosModel; docked: boolean; choices: RunChoice[]; projects: Projects; onOpenTask: (runId: string) => void }) {
  const { state, agentLabel, runs, readOnly } = model;
  const cosName = useCosName();
  const cosAction = (action: 'interrupt' | 'newSession') => ch.post({ type: 'cosAction', action });
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLElement>(null);
  const stick = useRef(true);
  const running = state.status === 'running';
  const byRun = useMemo(() => new Map(runs.map((r) => [r.runId, r])), [runs]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [state.events.length, running]);
  const commands: Command[] = [
    ...(running ? [{ key: 'stop', label: '/stop', hint: 'Stop answering', group: cosName, run: () => cosAction('interrupt') }] : []),
    ...(!running && state.events.length ? [{ key: 'new', label: '/new', hint: "Start a fresh conversation; today's stays in the history", group: cosName, run: () => cosAction('newSession') }] : []),
    ...(running ? [] : agentCommands(state.events, agentLabel)),
  ];
  // While it answers, a message waits its turn (D34): you can ask about another project any time.
  const send = (text: string) => {
    if (!text.trim() || readOnly) return;
    ch.post({ type: 'send', text });
    setDraft('');
    stick.current = true;
  };
  const blocks = useMemo(
    () =>
      toBlocks(state.events, {
        live: running,
        cardFor: (call, result) => {
          if (harnessTool(call.name) !== 'dispatch') return undefined;
          const id = parseJson(result?.output)?.run_id;
          const run = id ? byRun.get(String(id)) : undefined;
          return run ? <DispatchCard run={run} onOpen={onOpenTask} /> : undefined;
        },
        updateCard: (u) => <UpdateCard u={u} onOpen={onOpenTask} />,
      }),
    [state.events, running, byRun, onOpenTask],
  );
  const lastAnswer = useMemo(() => {
    const from = blocks.map((b) => b.kind).lastIndexOf('user');
    const texts = blocks.slice(from + 1).flatMap((b) => (b.kind === 'answer' ? [b.text] : []));
    return texts.length ? texts.join('\n\n') : undefined;
  }, [blocks]);
  const voice = useSpeakReplies(lastAnswer, running);

  return (
    <div className="chat cos">
      <header className="bar">
        <div className="bar-row">
          {docked ? (
            <Picker choices={choices} projects={projects} currentCos />
          ) : (
            <div className="title" title={`${agentLabel} · today's conversation · everything ${agentLabel} can do, plus your projects and Meta-Harness`}>
              <CosMark /> {cosName}
            </div>
          )}
          <span className="status">
            <span className={`dot ${running ? 'live' : 'idle'}`} aria-hidden="true" />
            {running ? 'Working' : 'Ready'}
          </span>
          <span className="bar-spacer" />
          {!running && state.events.length > 0 && (
            <button className="quiet small" title="Start a fresh conversation; today's stays in the history" onClick={() => ch.post({ type: 'cosAction', action: 'newSession' })}>
              New
            </button>
          )}
        </div>
        <TaskStrip runs={runs} onOpen={onOpenTask} />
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
          {state.events.length === 0 && (
            <div className="cos-intro">
              <p>Tell {cosName} what you need across your projects. It reads each project's notes and open work, writes a task brief for each piece, and starts the agents. Each one shows up here as a card you can open.</p>
              <p className="muted">For example: "Fix the token refresh race in api-core, and add dark-mode tokens to billing-web once that's merged."</p>
            </div>
          )}
          <Conversation blocks={blocks} onLink={openLink} />
          {(state.pending ?? []).map((text, i) => (
            <div key={`q${i}`} className="msg user queued" title={`Sends when ${cosName} finishes answering`}>
              {text}
              <span className="queued-tag">Queued</span>
            </div>
          ))}
        </div>
      </main>

      <Composer
        value={draft}
        onChange={setDraft}
        onSend={send}
        canSend={!readOnly}
        busy={running}
        onStop={() => cosAction('interrupt')}
        disabled={readOnly}
        placeholder={running ? `${cosName} is answering. Type to queue a message…` : voice.on ? dictationHint() : 'Give me a task to work on…'}
        commands={readOnly ? [] : commands}
        onAddFiles={addFiles}
        listenPicked={listenPicked}
        model={{
          value: model.model,
          models: model.models,
          defaultLabel: model.autoModel ? `Auto · ${model.models.find((m) => m.id === model.autoModel)?.label ?? model.autoModel}` : undefined,
          onChange: (m) => ch.post({ type: 'cosModel', model: m }),
        }}
        voice={{ ...voice, toggle: () => ch.post({ type: 'speak', on: !voice.on }) }}
      />
    </div>
  );
}

/** A task the Chief of Staff started: opens here, with a way back (D34); ↗ opens it in its own tab. */
function DispatchCard({ run, onOpen }: { run: CosRun; onOpen: (runId: string) => void }) {
  const [dot, word] = STATUS_LOOK[run.status] ?? ['', run.status];
  return (
    <div
      className="dispatch glass"
      role="button"
      tabIndex={0}
      title="Open this task's chat"
      onClick={() => onOpen(run.runId)}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen(run.runId))}
    >
      <span className="dispatch-top">
        <span className="packet">{run.packetId}</span>
        <strong>{run.title}</strong>
        <button
          className="quiet small icon-btn pop"
          title="Open in its own tab"
          aria-label="Open in its own tab"
          onClick={(e) => {
            e.stopPropagation();
            ch.post({ type: 'popOutRun', runId: run.runId });
          }}
        >
          ↗
        </button>
      </span>
      <span className="dispatch-meta">
        <span className={`dot ${dot}`} aria-hidden="true" />
        {(run.outcome && OUTCOME_WORD[run.outcome]) || word} · {run.project} · {AGENT_LABEL[run.agent] ?? run.agent}
      </span>
    </div>
  );
}

const UPDATE_WORDS: Partial<Record<RunStatus, string>> = {
  idle: 'Replied',
  awaiting_approval: 'Needs your approval',
  review: 'Ready for review',
  pr_open: 'Opened a pull request',
  failed: 'Failed',
  stalled: 'Stalled',
  done: 'Done',
};

/** One of the Chief of Staff's tasks moved on (D34): what it said, in its own words, folded when long. */
function UpdateCard({ u, onOpen }: { u: TaskUpdateEvent; onOpen: (runId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [dot] = STATUS_LOOK[u.status] ?? [''];
  const long = (u.text?.length ?? 0) > 420 || (u.text?.split('\n').length ?? 0) > 7;
  return (
    <div className={`update ${u.status === 'failed' || u.status === 'stalled' ? 'bad' : ''}`}>
      <button className="update-head" title="Open this task's chat" onClick={() => onOpen(u.runId)}>
        <span className={`dot ${dot}`} aria-hidden="true" />
        <span className="update-who">{u.project}</span>
        <span className="update-title">{u.title}</span>
        <span className="update-what">{u.answer ? 'Answered' : (UPDATE_WORDS[u.status] ?? u.status)}</span>
        <span className="update-go" aria-hidden="true">
          ›
        </span>
      </button>
      {u.text && (
        <div className={`update-body ${long && !open ? 'clamped' : ''}`}>
          <Markdown text={u.text} onLink={openLink} />
        </div>
      )}
      {u.text && long && (
        <button className="quiet small update-more" onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

/**
 * The Chief of Staff's tasks at a glance (D34): one chip per open task, live ones first. Click one
 * to open its full chat here; inside a task, `back` adds the way back to the Chief of Staff.
 */
function TaskStrip({ runs, current, onOpen, back }: { runs: CosRun[]; current?: string; onOpen: (runId: string) => void; back?: boolean }) {
  const cosName = useCosName();
  const strip = useRef<HTMLElement>(null);
  // Keep the task you're in visible in a narrow strip.
  useEffect(() => {
    const on = strip.current?.querySelector<HTMLElement>('.strip-chip.on');
    const box = strip.current;
    if (on && box) box.scrollLeft = Math.max(0, on.offsetLeft - box.offsetLeft - 60);
  }, [current]);
  const rank = (r: CosRun) => (ACTIVE.includes(r.status) || r.status === 'queued' ? 0 : r.status === 'awaiting_approval' ? 0 : 1);
  const shown = runs
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !['done', 'cancelled'].includes(r.status) || r.runId === current)
    .sort((a, b) => rank(a.r) - rank(b.r) || b.i - a.i)
    .map(({ r }) => r);
  if (!back && !shown.length) return null;
  return (
    <div className="strip-row">
      {back && (
        <button className="strip-back" onClick={selectCos} title={`Back to ${cosName}`}>
          <span aria-hidden="true">‹</span> <CosMark /> {cosName}
        </button>
      )}
      <nav ref={strip} className="task-strip" aria-label={`${cosName}'s tasks`}>
        {shown.map((r) => {
          const [dot, word] = STATUS_LOOK[r.status] ?? ['', r.status];
          return (
            <button
              key={r.runId}
              className={`strip-chip ${r.runId === current ? 'on' : ''}`}
              aria-current={r.runId === current ? 'page' : undefined}
              title={`${r.project} · ${r.title} · ${word}`}
              onClick={() => r.runId !== current && onOpen(r.runId)}
            >
              <span className={`dot ${dot}`} aria-hidden="true" />
              <span className="strip-project">{r.project}</span>
              <span className="strip-title">{r.title}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

const AGENT_LABEL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor Agent', copilot: 'Copilot CLI' };

/** A project's overview in the Chat area: where it stands, its notes, its tasks, and a box to start one. */
function ProjectView({ info, choices, projects, draft, setDraft }: { info: ProjectOverview; choices: RunChoice[]; projects: Projects; draft: string; setDraft: (s: string) => void }) {
  const start = (text: string) => {
    if (!text.trim()) return;
    ch.post({ type: 'newTask', text });
    setDraft('');
  };
  const g = info.git;
  return (
    <div className="chat project-view">
      <header className="bar">
        <div className="bar-row">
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
                <Markdown text={info.context} onLink={openLink} />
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

      <Composer
        value={draft}
        onChange={setDraft}
        onSend={start}
        canSend
        placeholder={`Start a task in ${info.name}… (the first line becomes its title)`}
        onAddFiles={addFiles}
        listenPicked={listenPicked}
      />
    </div>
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

/** The one action that moves this task on, beside its status; everything else is in the composer's / menu. */
function MainAction({ run }: { run: RunRecord }) {
  const s = run.status;
  if (['interrupted', 'stalled', 'failed'].includes(s)) return <Btn c="resumeRun" label="Resume" primary />;
  if (s === 'review') return <Btn c="mergeRun" label="Merge…" primary />;
  if (s === 'pr_open' || ((s === 'done' || s === 'cancelled') && run.prUrl)) return <Btn c="openPr" label="Open PR" primary={s === 'pr_open'} />;
  if (s === 'idle') return <Btn c="finishRun" label="Finish…" title="Review and merge, or hand off to the pull request" />;
  if ((s === 'done' || s === 'cancelled') && !run.worktreeRemoved) return <Btn c="cleanupRun" label="Remove worktree" />;
  return null;
}

/** The composer's / menu for a task: what used to be header buttons (§4.9 finish flow), plus view toggles. */
function runCommands(
  run: RunRecord,
  o: { canSend: boolean; docked: boolean; showDebug: boolean; setShowDebug: (v: boolean) => void; hasResult: boolean },
): Command[] {
  const s = run.status;
  const finished = s === 'done' || s === 'cancelled';
  const c = (key: string, hint: string, command: RunCommand): Command => ({ key, label: `/${key}`, hint, group: 'Task', run: () => cmd(command) });
  const out: Command[] = [];
  if (ACTIVE.includes(s)) out.push(c('stop', 'Stop the agent; it keeps its work so far', 'interruptRun'));
  if (['interrupted', 'stalled', 'failed'].includes(s)) out.push(c('resume', 'Pick up where it stopped', 'resumeRun'));
  if (['idle', 'interrupted', 'stalled', 'failed'].includes(s)) out.push(c('finish', 'Review and merge, or open a pull request', 'finishRun'));
  if (s === 'review') out.push(c('diff', 'Review the changes', 'reviewDiff'), c('merge', 'Merge into your checkout', 'mergeRun'), c('discard', 'Throw the work away', 'discardRun'));
  if (s === 'pr_open') out.push(c('pr', 'Open the pull request', 'openPr'), c('check-pr', 'Check its state now', 'checkPr'));
  if (o.canSend && run.sessionId) out.push(c('terminal', "Open the CLI's own terminal on this session", 'openTerminal'));
  if (!finished && !['review', 'pr_open'].includes(s)) out.push(c('cancel', 'Cancel this task', 'cancelRun'));
  if (o.docked) out.push({ key: 'pop-out', label: '/pop-out', hint: 'Open this chat in an editor tab', group: 'View', run: () => ch.post({ type: 'popOut' }) });
  out.push({ key: 'transcript', label: '/transcript', hint: 'Open the raw transcript', group: 'View', run: () => ch.post({ type: 'openFile', which: 'transcript' }) });
  if (o.hasResult) out.push({ key: 'result', label: '/result', hint: 'Open the result packet', group: 'View', run: () => ch.post({ type: 'openFile', which: 'result' }) });
  out.push({ key: 'debug', label: '/debug', hint: o.showDebug ? 'Hide raw CLI output' : 'Show raw CLI output', group: 'View', run: () => o.setShowDebug(!o.showDebug) });
  return out;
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

