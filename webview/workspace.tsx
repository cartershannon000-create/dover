import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { AgentKind, FinishMode, Project, RunRecord, RunStatus } from '../src/core/types';
import type { RunCommand } from '../src/ui/chatPanel';
import type { AgentInfo, ToWorkspace, WorkspaceRequest, WorkspaceSnapshot } from '../src/ui/workspaceView';
import { channel, requester, scope } from './bridge';
import { OUTCOME_WORD, STATUS_LOOK } from './glass';
import { useCosName } from './appearance';
import { AgentModelMenu, Dropdown, modelLabel } from './menu';
import { Settings, SETTINGS_CSS } from './settings';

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
type ProjectWithRuns = WorkspaceSnapshot['projects'][number];

export function WorkspaceApp() {
  const [s, setS] = useState<WorkspaceSnapshot>();
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState(false);

  useEffect(() => {
    const off = ch.listen((m) => m.type === 'state' && setS(m.state));
    ch.post({ type: 'ready' });
    return off;
  }, []);

  // The Add Project command: open the form when it asks (or asked just before this page loaded).
  const seenAsk = useRef(Date.now() - 10_000);
  useEffect(() => {
    if (s?.addProjectAsk && s.addProjectAsk > seenAsk.current) {
      seenAsk.current = s.addProjectAsk;
      setAdding(true);
    }
  }, [s?.addProjectAsk]);
  // The Settings command, likewise.
  const seenSettingsAsk = useRef(Date.now() - 10_000);
  useEffect(() => {
    if (s?.settingsAsk && s.settingsAsk > seenSettingsAsk.current) {
      seenSettingsAsk.current = s.settingsAsk;
      setSettings(true);
    }
  }, [s?.settingsAsk]);

  if (!s) return null;
  if (settings && s.settings)
    return (
      <div className="ws">
        <Settings s={s.settings} agents={s.agents} req={req} onClose={() => setSettings(false)} />
      </div>
    );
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
        <div className="head-actions">
          {!s.readOnly && (
            <>
            <button className="quiet" title={s.paused ? 'Let queued agents start again' : 'Stop new agents from starting; running ones finish'} onClick={() => req({ action: 'togglePause' })}>
              {s.paused ? 'Resume dispatch' : 'Pause'}
            </button>
            {working > 0 && (
              <button className="quiet danger" title="Stop every agent and pause dispatch" onClick={() => req({ action: 'stopAll' })}>
                Stop all
              </button>
            )}
            </>
          )}
          {s.projectsFolder && (
            <button
              className="quiet icon-btn"
              title={s.projectsFolder.open ? 'Show the Explorer: every project is a folder there' : `See every project's files in the Explorer: opens ${s.projectsFolder.path}`}
              aria-label="Projects folder"
              onClick={() => req({ action: 'openProjectsFolder' })}
            >
              <FolderIcon />
            </button>
          )}
          {s.settings && (
            <button className="quiet icon-btn" title="Settings: theme, size, Chief of Staff, voice" aria-label="Settings" onClick={() => setSettings(true)}>
              <GearIcon />
            </button>
          )}
        </div>
      </header>

      {s.paused && !s.readOnly && <div className="notice info">Dispatch is paused. Queued agents wait until you resume.</div>}
      {s.readOnly && (
        <p className="connecting" role="status">
          <span className="dot waiting" aria-hidden="true" /> Connecting to the background process…
        </p>
      )}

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
  const name = useCosName();
  const running = cos?.status === 'running';
  return (
    <button className="cos-entry" onClick={openCos} title="Ask for work across your projects: it plans, then starts the agents">
      <span className="ico cos" aria-hidden="true">
        ✦
      </span>
      <span className="cos-name">{name}</span>
      {running ? (
        <span className="cos-state live-word">
          <span className="dot live" aria-hidden="true" /> Working
        </span>
      ) : cos?.dispatched ? (
        <span className="cos-count" title={`${cos.dispatched} task${cos.dispatched === 1 ? '' : 's'} it started are still open`}>
          {cos.dispatched} open
        </span>
      ) : null}
      <span className="cos-go" aria-hidden="true">
        ›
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
  const openCos = useContext(OpenCos);
  const cosName = useCosName();
  const working = !!p.cosDoing || open.some((r) => ['starting', 'running', 'queued'].includes(r.status));

  return (
    <section className={`glass project ${working ? 'live' : ''}`} aria-label={p.name} aria-busy={working}>
      <div className="project-head">
        <div
          className="project-title"
          role="button"
          tabIndex={0}
          title={`${p.repoPath}\nShow this project's summary and notes in Chat`}
          onClick={() => openProject(p.id)}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openProject(p.id))}
        >
          <h2>
            {p.name} <span className="info-hint" aria-hidden="true">›</span>
          </h2>
          <div className="project-meta">
            {agentLabel} · {p.finishMode === 'pr' ? 'Pull requests' : 'Merge here'}
            {p.permissionProfile === 'ask' ? ' · Asks first' : ''}
            {open.length ? ` · ${open.length} open` : ''}
          </div>
        </div>
        {!readOnly && (
          <div className="project-actions">
            {!composing && (
              <button className="quiet icon-btn new-task-btn" aria-label={`New task in ${p.name}`} title="New task" onClick={() => setComposing(true)}>
                <PlusIcon />
              </button>
            )}
            <button className="quiet icon-btn" aria-label="More project actions" aria-expanded={menu} onClick={() => setMenu(!menu)}>
              ⋯
            </button>
            {menu && (
              <div className="menu glass" role="menu" onMouseLeave={() => setMenu(false)}>
                <button role="menuitem" className="quiet" onClick={() => (setMenu(false), openProject(p.id))}>
                  Overview and history
                </button>
                <button role="menuitem" className="quiet" onClick={() => (setMenu(false), act({ action: 'revealProject', projectId: p.id }))}>
                  Show in Explorer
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

      {p.cosDoing && (
        <button type="button" className="live-line" title={`${cosName} is working on this project. Open its conversation`} onClick={openCos}>
          <span className="ico cos mini" aria-hidden="true">
            ✦
          </span>
          <span className="live-who">{cosName}</span>
          <span className="live-what shimmer">{p.cosDoing}</span>
        </button>
      )}
      {composing && <NewTask p={p} agents={agents} onDone={() => setComposing(false)} />}
      {error && (
        <div className="notice error" role="alert" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}

      {open.length > 0 && (
        <ul className="runs">
          {open.map((r) => (
            <RunRow key={r.runId} r={r} doing={p.activity?.[r.runId]} agents={agents} readOnly={readOnly} onError={setError} />
          ))}
        </ul>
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

function RunRow({ r, doing, agents, readOnly, onError }: { r: RunRecord; doing?: string; agents: AgentInfo[] | null; readOnly: boolean; onError: (m: string) => void }) {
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
          {doing ? <span className="shimmer" title={`${label} · ${agent}`}>{doing}</span> : <>{label} · {agent}</>}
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

const mainAgent = (agents: AgentInfo[] | null): AgentKind => agents?.find((a) => a.isDefault)?.kind ?? 'claude';

function firstUsable(agents: AgentInfo[] | null, preferred: AgentKind): AgentKind {
  const ok = (k: AgentKind) => agents?.some((a) => a.kind === k && a.installed && a.verified);
  if (!agents || ok(preferred)) return preferred;
  return agents.find((a) => a.installed && a.verified)?.kind ?? preferred;
}

const FINISH: Record<FinishMode, [string, string]> = {
  local: ['Review & merge', 'You check the diff, then merge into your checkout'],
  pr: ['Open a PR', 'The agent pushes and opens a pull request; cleaned up after it merges'],
};

function FinishMenu({ value, onChange }: { value: FinishMode; onChange: (m: FinishMode) => void }) {
  return (
    <Dropdown
      label="When a task is done"
      value={FINISH[value][0]}
      icon={<span className={`ico ${value}`} aria-hidden="true">{value === 'pr' ? '⇡' : '✓'}</span>}
      groups={[
        {
          key: 'finish',
          items: (Object.keys(FINISH) as FinishMode[]).map((m) => ({ key: m, label: FINISH[m][0], hint: FINISH[m][1], icon: <span className={`ico ${m}`} aria-hidden="true">{m === 'pr' ? '⇡' : '✓'}</span>, selected: value === m, onSelect: () => onChange(m) })),
        },
      ]}
    />
  );
}

function AddProject({ agents, first, onDone }: { agents: AgentInfo[] | null; first: boolean; onDone: () => void }) {
  const [folder, setFolder] = useState('');
  const [agent, setAgent] = useState<AgentKind>(mainAgent(agents));
  const [mode, setMode] = useState<FinishMode>('local');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const touched = useRef(false);
  const folderRef = useRef<HTMLInputElement>(null);
  useEffect(() => setAgent((a) => firstUsable(agents, touched.current ? a : mainAgent(agents))), [agents]);
  // Opened on purpose (not the first-run card): bring it into view, ready to type.
  useEffect(() => {
    if (first) return;
    folderRef.current?.scrollIntoView({ block: 'nearest' });
    folderRef.current?.focus();
  }, [first]);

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
      <p className="muted lede">{first ? 'Any folder kept in git. Each task runs on its own branch in its own folder, so your checkout stays untouched.' : 'Any folder kept in git.'}</p>
      <div className="folder-field">
        <input
          id="folder"
          ref={folderRef}
          className="mono"
          aria-label="Project folder"
          placeholder="/path/to/repo"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        <button type="button" className="quiet" onClick={browse}>
          Browse
        </button>
      </div>
      <div className="rows">
        <div className="row">
          <span className="row-label">Agent</span>
          <span className="row-control">
            <AgentModelMenu
              agents={agents}
              agent={agent}
              withModels={false}
              onChange={(k) => {
                touched.current = true;
                setAgent(k);
              }}
            />
          </span>
        </div>
        <div className="row">
          <span className="row-label">When done</span>
          <span className="row-control">
            <FinishMenu value={mode} onChange={setMode} />
          </span>
        </div>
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
    <div className="new-task" onKeyDown={(e) => e.key === 'Escape' && !e.defaultPrevented && onDone()}>
      <input
        id={`t-${p.id}`}
        ref={titleRef}
        className="task-title"
        aria-label="Task title"
        placeholder="Task title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={80}
      />
      <textarea
        id={`p-${p.id}`}
        aria-label="What should the agent do?"
        placeholder="What should the agent do? The goal, any constraints, and how to tell it's done."
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && submit()}
      />
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      <div className="task-foot">
        <AgentModelMenu
          agents={agents}
          agent={agent}
          model={model}
          align="left"
          onChange={(k, m) => {
            setAgent(k);
            setModel(m);
          }}
        />
        <span className="task-buttons">
          <button type="button" className="quiet icon-btn" aria-label="Cancel" title="Cancel (Esc)" onClick={onDone}>
            ✕
          </button>
          <button type="button" className="primary" disabled={busy} onClick={submit}>
            {busy ? 'Starting…' : 'Start'}
          </button>
        </span>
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
                    <span className="tag">Main</span>
                    {(a.models?.length ?? 0) > 0 && (
                      <Dropdown
                        label={`Default model for ${a.label}`}
                        value={a.defaultModel ? modelLabel(a, a.defaultModel) : 'CLI default'}
                        groups={[
                          {
                            key: 'm',
                            heading: 'Default model for new tasks',
                            items: [{ id: '', label: 'CLI default' }, ...a.models!].map((m) => ({
                              key: m.id,
                              label: m.label,
                              selected: (a.defaultModel ?? '') === m.id,
                              onSelect: () => void req({ action: 'setDefaultAgent', agent: a.kind, model: m.id }),
                            })),
                          },
                        ]}
                      />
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


const CSS = `
.ws { padding: 8px 8px 20px; display: flex; flex-direction: column; gap: 6px; max-width: 560px; }
/* Flat and list-like (D32): hairline slabs with a whisper of shadow, not raised tiles. */
.ws .glass { border-radius: 10px; border: 1px solid var(--line); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03); backdrop-filter: none; }
.ws-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 8px; padding: 0 2px 0 4px; min-height: 26px; }
.ws-head h1 { font-size: 22px; line-height: 1.15; }
.pulse-line { margin: 0; font-size: 11.5px; }
.pulse-line > span { white-space: nowrap; }
.live-word { color: var(--live); font-weight: 500; }
.needs { color: var(--waiting); font-weight: 500; }
.head-actions { display: flex; gap: 0; align-items: center; }
.head-actions button.quiet { padding: 3px 7px; font-size: 11.5px; }
.icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0 !important; border-radius: 7px; }
.small { font-size: 11.5px; }
.row-gap { margin-top: 8px; }

.project { padding: 7px 6px 5px 8px; }
.project-head { display: flex; justify-content: space-between; gap: 6px; align-items: center; }
.project-title { min-width: 0; flex: 1; cursor: pointer; border-radius: 7px; margin: -3px -4px; padding: 3px 4px; transition: background 0.15s; }
.project-title:hover { background: rgba(var(--ink-rgb), 0.035); }
.info-hint { font-family: var(--sans); font-size: 14px; color: var(--lichen); opacity: 0; transition: opacity 0.15s, transform 0.15s; display: inline-block; }
.project-title:hover .info-hint, .project-title:focus-visible .info-hint { opacity: 1; transform: translateX(2px); }
.project-title h2 { font-family: var(--sans); font-size: 13px; font-weight: 600; line-height: 1.3; letter-spacing: -0.01em; }
.project-meta { color: var(--lichen); font-size: 11px; margin-top: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project-actions { position: relative; display: flex; gap: 0; align-items: center; flex: none; }

.menu { position: absolute; right: 0; top: 28px; z-index: 5; padding: 4px; display: flex; flex-direction: column; min-width: 210px; background: rgba(var(--menu-rgb), 0.98); border-radius: 10px; box-shadow: 0 0 0 1px rgba(var(--ink-rgb), 0.06), 0 8px 24px -6px rgba(0, 0, 0, 0.22); }
.menu button { text-align: left; border-radius: 7px; font-size: 12.5px; padding: 5px 9px; background: transparent; box-shadow: none; font-weight: 450; }
.menu button:hover { background: rgba(var(--ink-rgb), 0.045); box-shadow: none; }

.runs { list-style: none; margin: 4px -2px 0; padding: 0; display: flex; flex-direction: column; gap: 0; }
.run { display: flex; align-items: center; gap: 8px; padding: 4px 4px 4px 6px; border-radius: 7px; cursor: pointer; transition: background 0.15s; }
.run:hover { background: rgba(var(--ink-rgb), 0.045); }
.run-text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.run-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; font-size: 12.5px; line-height: 1.35; }
.packet { font-family: var(--mono); font-size: 10px; color: var(--faint); }
.run-meta { font-size: 11px; line-height: 1.35; color: var(--lichen); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.err-hint { color: var(--fault); }
.run.s-done .run-title, .run.s-cancelled .run-title { color: var(--lichen); font-weight: 400; }
.step { flex: none; padding: 2px 10px; font-size: 11.5px; line-height: 18px; }
.finished-toggle { font-size: 11px; margin: 2px 0 0 -2px; padding: 2px 6px; }
.cos-entry { width: 100%; display: flex; align-items: center; gap: 8px; text-align: left; padding: 6px 8px; border-radius: 10px; font-weight: 400; border: 1px solid var(--line); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03); }
.cos-entry:hover { box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); }
.cos-name { flex: 1; min-width: 0; font-weight: 500; color: var(--moss); }
.cos-state { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
.cos-count { font-size: 11.5px; color: var(--lichen); background: rgba(var(--ink-rgb), 0.05); border-radius: 999px; padding: 0 8px; line-height: 19px; }
.cos-go { color: var(--faint); font-size: 16px; line-height: 1; }
.connecting { margin: 0 4px; font-size: 12px; color: var(--lichen); display: flex; align-items: center; gap: 7px; }
.connecting .dot { animation: mh-pulse 1.4s ease-in-out infinite; }

/* Live: a project someone is working on gets a green hairline and says what is happening. */
.project.live { border-color: rgba(31, 138, 85, 0.35); box-shadow: 0 0 0 1px rgba(31, 138, 85, 0.12), 0 6px 18px -12px rgba(31, 138, 85, 0.4); }
.live-line { width: 100%; display: flex; align-items: center; gap: 7px; margin: 5px 0 1px; padding: 4px 7px; border-radius: 7px; background: rgba(var(--ink-rgb), 0.035); box-shadow: none; font-weight: 400; font-size: 12px; text-align: left; min-width: 0; }
.live-line:hover { background: rgba(var(--ink-rgb), 0.06); box-shadow: none; }
.ico.cos.mini { width: 16px; height: 16px; font-size: 9px; border-radius: 5px; flex: none; }
.live-who { flex: none; font-weight: 500; color: var(--moss); }
.live-what { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shimmer { background: linear-gradient(90deg, var(--lichen) 0%, var(--lichen) 40%, var(--g3) 50%, var(--lichen) 60%, var(--lichen) 100%); background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: mh-shimmer 2.2s linear infinite; }
button { white-space: nowrap; }

.new-task { margin-top: 10px; padding: 10px 0 2px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px; }
.new-task .task-title { font-weight: 500; }
.new-task textarea { min-height: 72px; }
.task-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 2px; }
.task-foot .dd { flex: 0 1 auto; }
.task-foot .dd-trigger { font-size: 12.5px; }
.task-buttons { display: flex; gap: 2px; flex: none; }
.task-buttons .icon-btn { width: 28px; height: 28px; padding: 0; font-size: 12px; }
.form-card { padding: 16px 16px 14px; }
.form-card h2 { font-size: 18px; }
.lede { margin: 4px 0 12px; font-size: 12.5px; line-height: 1.5; }
.folder-field { display: flex; align-items: center; gap: 2px; padding: 3px 4px 3px 0; border: 1px solid var(--line); border-radius: 12px; background: rgba(var(--surface-rgb), 0.8); }
.folder-field:focus-within { border-color: rgba(var(--ink-rgb), 0.18); background: var(--surface); }
.folder-field input { flex: 1; min-width: 0; border: none; background: transparent; }
.folder-field input:focus-visible { outline: none; }
.folder-field button { flex: none; }
.form-card .rows { margin-top: 14px; }
.input-row { display: flex; gap: 6px; }
.input-row input { flex: 1; min-width: 0; }
.form-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 14px; }
.notice { margin-top: 10px; }
.add-project { align-self: flex-start; padding: 3px 8px; font-size: 11.5px; background: transparent; box-shadow: none; color: var(--lichen); }
.add-project:hover { background: rgba(var(--ink-rgb), 0.05); box-shadow: none; color: var(--moss); }

.agents { padding: 4px 4px; margin-top: 6px; font-size: 12px; }
.agents-head { display: flex; justify-content: space-between; align-items: center; }
.agents h3 { font-size: 11px; font-family: var(--sans); font-weight: 500; color: var(--lichen); letter-spacing: 0; }
.agents ul { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
.agents li { display: flex; align-items: center; gap: 8px; }
.agent-name { font-weight: 450; min-width: 58px; }
.agent-state { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.main-controls { display: inline-flex; gap: 2px; align-items: center; flex: none; }
.main-controls .dd-trigger { padding: 2px 9px; font-size: 12px; }
.main-controls .tag { margin-left: 0; }
.make-main { padding: 1px 9px; font-size: 11.5px; opacity: 0; transition: opacity 0.15s; }
.agents li:hover .make-main, .make-main:focus-visible { opacity: 1; }
`;

const MOTION = `
@keyframes mh-pulse { 50% { opacity: 0.35; } }
@keyframes mh-shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@media (prefers-reduced-motion: reduce) { .ws .connecting .dot, .ws .shimmer { animation: none; } .ws .shimmer { color: var(--lichen); background: none; } }
`;

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3l1.5 1.75h5c.83 0 1.5.67 1.5 1.5v5.75c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5z" />
      <path d="M1.75 7h12.5" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.6v1.6M8 12.8v1.6M1.6 8h1.6M12.8 8h1.6M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M3.5 12.5l1.1-1.1M11.4 4.6l1.1-1.1" />
    </svg>
  );
}

export const WORKSPACE_CSS = scope(CSS + SETTINGS_CSS, '.ws') + MOTION;
