import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { AgentKind, FinishMode, Project, RunRecord, RunStatus } from '../src/core/types';
import type { RunCommand } from '../src/ui/chatPanel';
import type { AgentInfo, ToWorkspace, WorkspaceRequest, WorkspaceSnapshot } from '../src/ui/workspaceView';
import { channel, requester, scope } from './bridge';
import { OUTCOME_WORD, STATUS_LOOK } from './glass';

const ch = channel<ToWorkspace, unknown>('workspace');
const req = requester<WorkspaceRequest>(ch);

/** How a task opens: in a Meta-Harness tab, its own Chat pane; in the side bar, via the extension. */
export const OpenRun = createContext<(runId: string) => void>((runId) => void req({ action: 'openRun', runId }));
/** How a project's overview opens: in the tab's Chat pane, or the side bar's Chat via the extension. */
export const OpenProject = createContext<(projectId: string) => void>((projectId) => void req({ action: 'openProject', projectId }));
/** How the Chief of Staff opens: in the tab's Chat pane, or the side bar's Chat via the extension. */
export const OpenCos = createContext<() => void>(() => void req({ action: 'openCos' }));

const ACTIVE: RunStatus[] = ['starting', 'running', 'awaiting_approval'];
const FINISHED: RunStatus[] = ['done', 'cancelled'];
type ProjectWithRuns = Project & { runs: RunRecord[] };

export function WorkspaceApp() {
  const [s, setS] = useState<WorkspaceSnapshot>();
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const off = ch.listen((m) => m.type === 'state' && setS(m.state));
    ch.post({ type: 'ready' });
    return off;
  }, []);

  if (!s) return null;
  const runs = s.projects.flatMap((p) => p.runs);
  const working = runs.filter((r) => ACTIVE.includes(r.status)).length;
  const queued = runs.filter((r) => r.status === 'queued').length;
  const needsYou = runs.filter((r) => ['awaiting_approval', 'review', 'stalled', 'failed'].includes(r.status)).length;
  const showAdd = adding || s.projects.length === 0;

  return (
    <div className="ws">
      <header className="ws-head">
        <div>
          <p className="pulse-line">
            {working ? <span className="live-word">{working} working</span> : <span className="muted">No agents working</span>}
            {queued ? <span className="muted"> · {queued} queued</span> : null}
            {needsYou ? <span className="needs"> · {needsYou} need{needsYou === 1 ? 's' : ''} you</span> : null}
          </p>
        </div>
        {!s.readOnly && (
          <div className="head-actions">
            <button className="quiet" title={s.paused ? 'Let queued agents start again' : 'Stop new agents from starting; running ones finish'} onClick={() => req({ action: 'togglePause' })}>
              {s.paused ? 'Resume dispatch' : 'Pause'}
            </button>
            {working > 0 && (
              <button className="quiet danger" title="Stop every agent and pause dispatch" onClick={() => req({ action: 'stopAll' })}>
                Stop all
              </button>
            )}
          </div>
        )}
      </header>

      {s.paused && !s.readOnly && <div className="notice info">Dispatch is paused. Queued agents wait until you resume.</div>}
      {s.readOnly && <div className="notice info">Connecting to the Meta-Harness background process…</div>}

      {s.projects.length > 0 && <CosEntry cos={s.cos} />}

      {s.projects.map((p) => (
        <ProjectCard key={p.id} p={p} agents={s.agents} readOnly={s.readOnly} />
      ))}

      {!s.readOnly &&
        (showAdd ? (
          <AddProject agents={s.agents} first={s.projects.length === 0} onDone={() => setAdding(false)} />
        ) : (
          <button className="add-project" onClick={() => setAdding(true)}>
            + Add project
          </button>
        ))}

      <AgentsPane agents={s.agents} />
    </div>
  );
}

// ---------------------------------------------------------------- project

/** The Chief of Staff, at the top of Workspace: one place to ask for work across projects. */
function CosEntry({ cos }: { cos?: WorkspaceSnapshot['cos'] }) {
  const openCos = useContext(OpenCos);
  const running = cos?.status === 'running';
  return (
    <button className="cos-entry glass" onClick={openCos} title="Ask for work across your projects">
      <span className="cos-name">Chief of Staff</span>
      <span className="muted cos-line">
        {running ? (
          <>
            <span className="dot live" aria-hidden="true" /> Working…
          </>
        ) : cos?.dispatched ? (
          `${cos.dispatched} task${cos.dispatched === 1 ? '' : 's'} started for you · open`
        ) : (
          'Say what you need; it plans and starts the agents'
        )}
      </span>
    </button>
  );
}

function ProjectCard({ p, agents, readOnly }: { p: ProjectWithRuns; agents: AgentInfo[] | null; readOnly: boolean }) {
  const [composing, setComposing] = useState(false);
  const [showFinished, setShowFinished] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string>();
  const open = p.runs.filter((r) => !FINISHED.includes(r.status));
  const finished = p.runs.filter((r) => FINISHED.includes(r.status));
  const agentLabel = agents?.find((a) => a.kind === p.defaultAgent)?.label ?? p.defaultAgent;

  const act = (r: WorkspaceRequest) => req(r).catch((e: Error) => setError(e.message));
  const openProject = useContext(OpenProject);

  return (
    <section className="glass project" aria-label={p.name}>
      <div className="project-head">
        <div
          className="project-title"
          role="button"
          tabIndex={0}
          title="Show this project's summary and notes in Chat"
          onClick={() => openProject(p.id)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openProject(p.id))}
        >
          <h2>
            {p.name} <span className="info-hint" aria-hidden="true">›</span>
          </h2>
          <div className="muted small">
            {agentLabel} · {p.finishMode === 'pr' ? 'Pull requests' : 'Review & merge here'}
            {p.permissionProfile === 'ask' ? ' · Asks first' : ''}
          </div>
          <div className="mono path" title={p.repoPath}>
            {shortPath(p.repoPath)}
          </div>
        </div>
        {!readOnly && (
          <div className="project-actions">
            <button className="quiet" aria-label="More project actions" aria-expanded={menu} onClick={() => setMenu(!menu)}>
              ⋯
            </button>
            {menu && (
              <div className="menu glass" role="menu" onMouseLeave={() => setMenu(false)}>
                <button role="menuitem" className="quiet" onClick={() => (setMenu(false), openProject(p.id))}>
                  Overview and history
                </button>
                <button role="menuitem" className="quiet" onClick={() => (setMenu(false), act({ action: 'openContext', projectId: p.id }))}>
                  Edit project notes (CONTEXT.md)
                </button>
                <button
                  role="menuitemcheckbox"
                  aria-checked={p.permissionProfile === 'ask'}
                  className="quiet"
                  title="Agents ask you before editing files or running commands; you answer in the Chat"
                  onClick={() => (setMenu(false), act({ action: 'setPermission', projectId: p.id, profile: p.permissionProfile === 'ask' ? 'auto' : 'ask' }))}
                >
                  {p.permissionProfile === 'ask' ? '✓ ' : ''}Ask before tools run
                </button>
                <button role="menuitem" className="quiet danger" onClick={() => (setMenu(false), act({ action: 'removeProject', projectId: p.id }))}>
                  Remove from workspace
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {composing && <NewTask p={p} agents={agents} onDone={() => setComposing(false)} />}
      {error && (
        <div className="notice error" role="alert" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}

      {open.length > 0 && (
        <ul className="runs">
          {open.map((r) => (
            <RunRow key={r.runId} r={r} agents={agents} readOnly={readOnly} onError={setError} />
          ))}
        </ul>
      )}
      {!open.length && !composing && <p className="muted small empty-runs">No open tasks.</p>}
      {!readOnly && !composing && (
        <button className="new-task-btn" onClick={() => setComposing(true)}>
          + New task
        </button>
      )}

      {finished.length > 0 && (
        <>
          <button className="quiet finished-toggle" aria-expanded={showFinished} onClick={() => setShowFinished(!showFinished)}>
            {showFinished ? 'Hide' : 'Show'} {finished.length} finished
          </button>
          {showFinished && (
            <ul className="runs finished">
              {finished.slice(0, 15).map((r) => (
                <RunRow key={r.runId} r={r} agents={agents} readOnly={readOnly} onError={setError} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** The one action that moves a run forward from its current state. */
function nextStep(r: RunRecord): [RunCommand, string] | undefined {
  switch (r.status) {
    case 'starting':
    case 'running':
    case 'awaiting_approval':
      return ['interruptRun', 'Stop'];
    case 'idle':
      return ['finishRun', 'Finish'];
    case 'interrupted':
    case 'stalled':
    case 'failed':
      return ['resumeRun', 'Resume'];
    case 'review':
      return ['mergeRun', 'Merge'];
    case 'pr_open':
      return ['openPr', 'Open PR'];
    case 'done':
    case 'cancelled':
      return r.worktreeRemoved ? undefined : ['cleanupRun', 'Clean up'];
    default:
      return undefined;
  }
}

function RunRow({ r, agents, readOnly, onError }: { r: RunRecord; agents: AgentInfo[] | null; readOnly: boolean; onError: (m: string) => void }) {
  const [dot, word] = STATUS_LOOK[r.status] ?? ['', r.status];
  const label = (r.outcome && OUTCOME_WORD[r.outcome]) || word;
  const step = readOnly ? undefined : nextStep(r);
  const agent = agents?.find((a) => a.kind === r.agent)?.label ?? r.agent;
  const openRun = useContext(OpenRun);
  const openChat = () => openRun(r.runId);
  return (
    <li
      className={`run s-${r.status}`}
      tabIndex={0}
      role="button"
      aria-label={`${r.title}, ${label}. Open conversation`}
      onClick={openChat}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openChat())}
    >
      <span className={`dot ${dot}`} aria-hidden="true" />
      <span className="run-text">
        <span className="run-title">
          <span className="packet">{r.packetId}</span> {r.title}
        </span>
        <span className="run-meta">
          {label} · {agent}
          {r.lastError && ['failed', 'stalled'].includes(r.status) ? <span className="err-hint" title={r.lastError}> · {r.lastError}</span> : null}
        </span>
      </span>
      {step && (
        <button
          className={`step ${step[0] === 'mergeRun' ? 'primary' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            req({ action: 'runCommand', command: step[0], runId: r.runId }).catch((err: Error) => onError(err.message));
          }}
        >
          {step[1]}
        </button>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- forms

function AgentChoice({ agents, value, onChange }: { agents: AgentInfo[] | null; value: AgentKind; onChange: (k: AgentKind) => void }) {
  if (!agents) return <div className="muted small">Looking for agent CLIs…</div>;
  return (
    <div className="seg grid2" role="group" aria-label="Agent">
      {agents.map((a) => {
        const usable = a.installed && a.verified;
        return (
          <button key={a.kind} type="button" aria-pressed={value === a.kind} disabled={!usable} onClick={() => onChange(a.kind)} title={a.note ?? ''}>
            {a.label}
            <small>{!a.installed ? 'not installed' : !a.verified ? 'coming soon' : a.loggedIn === false ? 'sign in needed' : 'ready'}</small>
          </button>
        );
      })}
    </div>
  );
}

const mainAgent = (agents: AgentInfo[] | null): AgentKind => agents?.find((a) => a.isDefault)?.kind ?? 'claude';

function modelLabel(a: AgentInfo | undefined, model: string): string {
  if (!model) return a?.defaultModel ? (a.models?.find((m) => m.id === a.defaultModel)?.label ?? a.defaultModel) : 'default model';
  return a?.models?.find((m) => m.id === model)?.label ?? model;
}

/**
 * Agent + model for a task: shows the choice in one line ("Claude Code · Opus") with Change,
 * which opens the full picker. '' model = that agent's default model.
 */
function AgentModelPicker({
  agents,
  agent,
  model,
  onAgent,
  onModel,
}: {
  agents: AgentInfo[] | null;
  agent: AgentKind;
  model: string;
  onAgent: (k: AgentKind) => void;
  onModel: (m: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState(false);
  const info = agents?.find((a) => a.kind === agent);
  const known = info?.models ?? [];
  const usingOther = other || (!!model && !known.some((m) => m.id === model));
  if (!open) {
    return (
      <div className="choice-line">
        <span>
          <strong>{info?.label ?? agent}</strong>
          <span className="muted"> · {modelLabel(info, model)}</span>
          {info?.isDefault && !model && <span className="tag">your default</span>}
        </span>
        <button type="button" className="quiet" onClick={() => setOpen(true)}>
          Change
        </button>
      </div>
    );
  }
  return (
    <div className="picker-open">
      <AgentChoice
        agents={agents}
        value={agent}
        onChange={(k) => {
          onAgent(k);
          onModel('');
          setOther(false);
        }}
      />
      <label className="field-label" htmlFor="model">
        Model
      </label>
      <div className="input-row">
        <select
          id="model"
          value={usingOther ? '__other' : model}
          onChange={(e) => {
            const v = e.target.value;
            setOther(v === '__other');
            onModel(v === '__other' ? '' : v);
          }}
        >
          <option value="">Default{info?.defaultModel ? ` (${modelLabel(info, '')})` : ''}</option>
          {known.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
          <option value="__other">Other…</option>
        </select>
        {usingOther && <input className="mono" placeholder="model name" value={model} onChange={(e) => onModel(e.target.value.trim())} />}
      </div>
    </div>
  );
}

function firstUsable(agents: AgentInfo[] | null, preferred: AgentKind): AgentKind {
  const ok = (k: AgentKind) => agents?.some((a) => a.kind === k && a.installed && a.verified);
  if (!agents || ok(preferred)) return preferred;
  return agents.find((a) => a.installed && a.verified)?.kind ?? preferred;
}

function AddProject({ agents, first, onDone }: { agents: AgentInfo[] | null; first: boolean; onDone: () => void }) {
  const [folder, setFolder] = useState('');
  const [agent, setAgent] = useState<AgentKind>(mainAgent(agents));
  const [mode, setMode] = useState<FinishMode>('local');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const touched = useRef(false);
  useEffect(() => setAgent((a) => firstUsable(agents, touched.current ? a : mainAgent(agents))), [agents]);

  const browse = async () => {
    const picked = await req<string | undefined>({ action: 'browse' }).catch(() => undefined);
    if (picked) setFolder(picked);
  };
  const submit = async () => {
    if (!folder.trim()) return setError('Choose the folder of a git repository first.');
    setBusy(true);
    setError(undefined);
    try {
      const id = await req<string | undefined>({ action: 'addProject', folder: folder.trim(), agent, finishMode: mode });
      if (!id) return; // declined to make it a git repository; keep the form as it is
      setFolder('');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="glass form-card" aria-label="Add a project">
      <h2>{first ? 'Add your first project' : 'Add a project'}</h2>
      {first && <p className="muted small lede">A project is a folder kept in git (if it isn't yet, you can turn it into one). Each task you give an agent gets its own branch and working folder, so your checkout stays untouched.</p>}
      <label className="field-label" htmlFor="folder">
        Project folder
      </label>
      <div className="input-row">
        <input id="folder" className="mono" placeholder="/path/to/repo" value={folder} onChange={(e) => setFolder(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        <button type="button" onClick={browse}>
          Browse…
        </button>
      </div>
      <label className="field-label">Default agent for this project</label>
      <AgentChoice
        agents={agents}
        value={agent}
        onChange={(k) => {
          touched.current = true;
          setAgent(k);
        }}
      />
      <label className="field-label">When a task is finished</label>
      <div className="seg" role="group" aria-label="When a task is finished">
        <button type="button" aria-pressed={mode === 'local'} onClick={() => setMode('local')}>
          Review & merge here
          <small>You check the diff, then merge</small>
        </button>
        <button type="button" aria-pressed={mode === 'pr'} onClick={() => setMode('pr')}>
          Open a pull request
          <small>Cleaned up after it merges</small>
        </button>
      </div>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      <div className="form-actions">
        {!first && (
          <button type="button" className="quiet" onClick={onDone}>
            Cancel
          </button>
        )}
        <button type="button" className="primary" disabled={busy} onClick={submit}>
          {busy ? 'Adding…' : 'Add project'}
        </button>
      </div>
    </section>
  );
}

function NewTask({ p, agents, onDone }: { p: Project; agents: AgentInfo[] | null; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [agent, setAgent] = useState<AgentKind>(firstUsable(agents, p.defaultAgent));
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleRef = useRef<HTMLInputElement>(null);
  const openRun = useContext(OpenRun);
  useEffect(() => titleRef.current?.focus(), []);

  const submit = async () => {
    if (!title.trim() || !prompt.trim()) return setError('Give the task a short title and say what the agent should do.');
    setBusy(true);
    setError(undefined);
    try {
      const runId = await req<string>({ action: 'newRun', projectId: p.id, title: title.trim(), prompt: prompt.trim(), agent, model: model || undefined });
      onDone();
      openRun(runId);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="new-task">
      <label className="field-label" htmlFor={`t-${p.id}`}>
        Title
      </label>
      <input id={`t-${p.id}`} ref={titleRef} placeholder="Fix the token refresh race" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
      <label className="field-label" htmlFor={`p-${p.id}`}>
        What should the agent do?
      </label>
      <textarea
        id={`p-${p.id}`}
        placeholder="The goal, any constraints, and how to tell it's done."
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && submit()}
      />
      <label className="field-label">Agent</label>
      <AgentModelPicker agents={agents} agent={agent} model={model} onAgent={setAgent} onModel={setModel} />
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      <div className="form-actions">
        <button type="button" className="quiet" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={busy} onClick={submit}>
          {busy ? 'Creating branch…' : 'Start agent'}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- agents

function AgentsPane({ agents }: { agents: AgentInfo[] | null }) {
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await req({ action: 'refreshAgents' }).catch(() => undefined);
    setBusy(false);
  };
  return (
    <section className="agents" aria-label="Agent CLIs">
      <div className="agents-head">
        <h3>Agents</h3>
        <button className="quiet" disabled={busy} onClick={refresh}>
          {busy ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {!agents ? (
        <p className="muted small">Looking for agent CLIs…</p>
      ) : (
        <ul>
          {agents.map((a) => {
            const [cls, text] = !a.installed
              ? ['', 'Not installed']
              : !a.verified
                ? ['', 'Installed · support coming soon']
                : a.loggedIn === false
                  ? ['waiting', 'Sign in needed']
                  : ['done', `Ready${a.version ? ` · ${a.version.replace(/\s*\(.*\)$/, '').replace(/^[a-z-]+\s/i, '')}` : ''}`];
            const usable = a.installed && a.verified;
            return (
              <li key={a.kind} title={a.note ?? ''} className={a.isDefault ? 'is-main' : ''}>
                <span className={`dot ${cls}`} aria-hidden="true" />
                <span className="agent-name">{a.label}</span>
                <span className="muted small agent-state">{text}</span>
                {a.isDefault ? (
                  <span className="main-controls">
                    <span className="tag">main</span>
                    {(a.models?.length ?? 0) > 0 && (
                      <select
                        className="mini"
                        aria-label={`Default model for ${a.label}`}
                        value={a.defaultModel ?? ''}
                        onChange={(e) => req({ action: 'setDefaultAgent', agent: a.kind, model: e.target.value })}
                      >
                        <option value="">CLI default</option>
                        {a.models!.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </span>
                ) : (
                  usable && (
                    <button className="quiet make-main" title={`Use ${a.label} for new projects and tasks`} onClick={() => req({ action: 'setDefaultAgent', agent: a.kind })}>
                      Make main
                    </button>
                  )
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function shortPath(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : p;
}

const CSS = `
.ws { padding: 14px 12px 24px; display: flex; flex-direction: column; gap: 12px; max-width: 560px; }
.ws-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 4px 8px; padding: 2px 4px; }
.ws-head h1 { font-size: 22px; line-height: 1.15; }
.pulse-line { margin: 5px 0 0; font-size: 12px; }
.pulse-line > span { white-space: nowrap; }
.live-word { color: var(--live); font-weight: 600; }
.needs { color: var(--waiting); font-weight: 600; }
.head-actions { display: flex; gap: 2px; margin-top: 2px; }
.small { font-size: 11.5px; }
.row-gap { margin-top: 8px; }

.project { padding: 12px 12px 8px; }
.project-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.project-title { min-width: 0; cursor: pointer; border-radius: 10px; margin: -4px -6px; padding: 4px 6px; transition: background 0.15s; }
.project-title:hover { background: rgba(255, 255, 255, 0.55); }
.info-hint { font-family: var(--sans); font-size: 14px; color: var(--lichen); opacity: 0; transition: opacity 0.15s, transform 0.15s; display: inline-block; }
.project-title:hover .info-hint, .project-title:focus-visible .info-hint { opacity: 1; transform: translateX(2px); }
.project-title h2 { font-size: 17px; line-height: 1.2; }
.path { color: var(--lichen); font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project-actions { position: relative; display: flex; gap: 2px; align-items: center; flex: none; }
.new-task-btn { width: 100%; margin: 6px 0 4px; border-radius: 10px; background: rgba(47, 107, 79, 0.07); border-color: transparent; color: var(--fern); text-align: left; padding: 7px 10px; }
.new-task-btn:hover { background: rgba(47, 107, 79, 0.12); border-color: transparent; }
.menu { position: absolute; right: 0; top: 30px; z-index: 5; padding: 4px; display: flex; flex-direction: column; min-width: 210px; background: var(--pane-strong); }
.menu button { text-align: left; border-radius: 8px; }

.runs { list-style: none; margin: 10px 0 2px; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.run { display: flex; align-items: center; gap: 9px; padding: 7px 8px; border-radius: 10px; cursor: pointer; transition: background 0.15s; }
.run:hover { background: rgba(255, 255, 255, 0.6); }
.run-text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.run-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.packet { font-family: var(--mono); font-size: 10.5px; color: var(--lichen); }
.run-meta { font-size: 11.5px; color: var(--lichen); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.err-hint { color: var(--fault); }
.run.s-done .run-title, .run.s-cancelled .run-title { color: var(--lichen); font-weight: 400; }
.step { flex: none; padding: 3px 11px; font-size: 12px; }
.empty-runs { margin: 10px 2px 6px; }
.finished-toggle { font-size: 11.5px; margin: 0 0 2px; }
.cos-entry { width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: left; padding: 10px 14px; border-radius: var(--radius); font-weight: 400; }
.cos-entry:hover { background: var(--pane-strong); }
.cos-name { font-family: var(--serif); font-size: 16px; color: var(--moss); }
.cos-line { font-size: 12px; display: inline-flex; align-items: center; gap: 6px; }
button { white-space: nowrap; }
.seg button { white-space: normal; }
.seg.grid2 { display: grid; grid-template-columns: 1fr 1fr; }

.new-task { margin-top: 10px; padding-top: 4px; border-top: 1px solid var(--line); }
.form-card { padding: 14px; }
.form-card h2 { font-size: 17px; }
.lede { margin: 6px 0 2px; }
.input-row { display: flex; gap: 6px; }
.input-row input { flex: 1; min-width: 0; }
.form-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 12px; }
.notice { margin-top: 10px; }
.add-project { align-self: flex-start; background: transparent; border-style: dashed; border-color: rgba(47, 107, 79, 0.3); color: var(--fern); }

.agents { padding: 4px 6px; }
.agents-head { display: flex; justify-content: space-between; align-items: center; }
.agents h3 { font-size: 14px; }
.agents ul { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
.agents li { display: flex; align-items: center; gap: 8px; }
.agent-name { font-weight: 500; min-width: 58px; }
.agent-state { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.main-controls { display: inline-flex; gap: 6px; align-items: center; flex: none; }
.tag { display: inline-block; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--fern); background: rgba(47, 107, 79, 0.1); border-radius: 999px; padding: 1px 7px; margin-left: 6px; }
.main-controls .tag { margin-left: 0; }
select.mini { width: auto; padding: 1px 6px; font-size: 11.5px; border-radius: 8px; }
.make-main { padding: 1px 9px; font-size: 11.5px; opacity: 0; transition: opacity 0.15s; }
.agents li:hover .make-main, .make-main:focus-visible { opacity: 1; }
.choice-line { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 10px; background: rgba(255, 255, 255, 0.55); border: 1px solid var(--line); }
.choice-line strong { font-weight: 600; }
.picker-open .input-row select { flex: 1; min-width: 0; }
`;

export const WORKSPACE_CSS = scope(CSS, '.ws');
