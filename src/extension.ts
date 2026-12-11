import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { createAdapters } from './adapters';
import { clearResolveCache } from './adapters/process';
import { ensureDir } from './core/fsutil';
import { lockHolder } from './core/lock';
import { getLongPaths, initRepo, repoTopLevel, setLongPaths } from './core/git';
import { HarnessPaths, repoPaths } from './core/paths';
import { CONTEXT_TEMPLATE, ProjectRegistry } from './core/registry';
import { AuditLog } from './core/state';
import { RemoteSupervisor } from './daemon/client';
import { DaemonSettings, SharedFile, daemonSocketPath, fileHash } from './daemon/protocol';
import { describeCron } from './core/cron';
import { ACTIVE_STATUSES, AGENT_KINDS, AgentKind, FinishMode, HarnessEvent, Project, RunRecord } from './core/types';
import { orderProjects } from './core/projectOrder';
import type { ActOnUpdates } from './core/cos';
import { syncProjectLinks, throughLink } from './core/projectLinks';
import { harnessToolProject, stepWords } from './core/stepWords';
import { ChatPanels } from './ui/chatPanel';
import { registerGitContent } from './ui/diffReview';
import { finishCommands } from './ui/finishFlow';
import { startLiveReload } from './ui/liveReload';
import { RemindersRequest, RemindersView } from './ui/remindersView';
import { AppPanels } from './ui/appPanel';
import { Port, StateHub } from './ui/hub';
import { ScheduleStore } from './core/schedules';
import { TodoStore } from './core/todos';
import { resultDone, todoIntake, todoUpdates } from './core/intake';
import { compareVersions, latestRelease, repoSlug } from './core/updates';
import { SignInState, signInAfter } from './core/signin';
import { AgentInfo, appearance, broadcastAppearance, cheapestModel, KNOWN_MODELS, SettingKey, WorkspaceRequest, WorkspaceView } from './ui/workspaceView';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const out = vscode.window.createOutputChannel('Meta-Harness', { log: true });
  const cfg = () => vscode.workspace.getConfiguration('metaharness');
  const defaultAgent = (): AgentKind => cfg().get<AgentKind>('defaultAgent') ?? 'claude';
  /** The Chief of Staff runs on your main agent unless set otherwise, on its cheapest model (D32). */
  const cosAgent = (): AgentKind => (cfg().get<string>('cos.agent') || defaultAgent()) as AgentKind;

  const paths = new HarnessPaths(cfg().get<string>('home') || '~/MetaHarness');
  ensureDir(paths.home);
  ensureDir(paths.cosDir);
  const registry = new ProjectRegistry(paths);
  const audit = new AuditLog(paths);
  const todos = new TodoStore(paths);
  const schedules = new ScheduleStore(paths);

  const adapters = createAdapters((kind) => ({
    path: cfg().get<string>(`agents.${kind}.path`) || undefined,
    useWsl: cfg().get<boolean>(`agents.${kind}.useWsl`) ?? false,
  }));

  // Agents run in the Meta-Harness background process (D25): every window is an equal client,
  // and agents keep working when a window reloads or closes.
  const daemonJs = vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'daemon.js').fsPath;
  const daemonLog = path.join(paths.home, 'daemon.log');
  // VS Code's GitHub sign-in, read silently (never prompts); without it the background process uses `gh`.
  let githubToken: string | undefined;
  const readGithubToken = async () => {
    try {
      const session = await vscode.authentication.getSession('github', ['repo'], { silent: true });
      if (session?.accessToken === githubToken) return;
      githubToken = session?.accessToken;
      sup.pushSettings();
    } catch {
      /* no GitHub auth provider */
    }
  };
  const sup = new RemoteSupervisor({
    socketPath: daemonSocketPath(paths.home),
    client: `${vscode.env.sessionId.slice(0, 8)}:${process.pid}`,
    build: () => fileHash(daemonJs),
    settings: (): DaemonSettings => ({
      maxRunning: cfg().get<number>('limits.maxRunning') ?? 4,
      maxPerProject: cfg().get<number>('limits.maxPerProject') ?? 2,
      maxResumeAttempts: cfg().get<number>('resume.maxAttempts') ?? 3,
      prPollMinutes: cfg().get<number>('pr.pollMinutes') ?? 10,
      cos: {
        agent: cosAgent(),
        model: cfg().get<string>('cos.model') || cheapestModel(cosAgent()),
        name: appearance().cosName,
        actOnUpdates: (cfg().get<string>('cos.actOnUpdates') || 'important') as ActOnUpdates,
      },
      issues: { pollMinutes: cfg().get<number>('issues.pollMinutes') ?? 15, githubToken },
      daily: { time: cfg().get<string>('daily.time') || '18:00' },
      summarizer: {
        enabled: cfg().get<boolean>('summarizer.enabled') ?? true,
        agent: (cfg().get<string>('summarizer.agent') ?? '') as AgentKind | '',
        model: cfg().get<string>('summarizer.model') ?? '',
      },
      agents: Object.fromEntries(
        AGENT_KINDS.map((k) => [k, { path: cfg().get<string>(`agents.${k}.path`) || undefined, useWsl: cfg().get<boolean>(`agents.${k}.useWsl`) ?? false }]),
      ),
    }),
    start: () => {
      // An older window still runs agents itself and holds the lock: a new process would only wait and give up.
      if (lockHolder(paths.lockFile)?.kind === 'window') return;
      const fd = fs.openSync(daemonLog, 'a');
      const child = spawn(process.execPath, [daemonJs, '--home', paths.home], {
        detached: true,
        stdio: ['ignore', fd, fd],
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      child.unref();
      fs.closeSync(fd);
      out.info(`Started the Meta-Harness background process (pid ${child.pid}); log: ${daemonLog}`);
    },
    log: (m) => out.info(m),
  });
  ctx.subscriptions.push({ dispose: () => sup.dispose() });
  out.info(`Meta-Harness home: ${paths.home}`);

  // This window's own writes reach the daemon and the other windows; theirs reach us.
  registry.on('saved', () => void sup.notifyChanged('projects').catch(() => undefined));
  todos.on('saved', () => void sup.notifyChanged('todos').catch(() => undefined));
  schedules.on('saved', () => void sup.notifyChanged('schedules').catch(() => undefined));
  sup.on('changed', (what: SharedFile) => (what === 'projects' ? registry : what === 'todos' ? todos : schedules).reloadIfChanged());
  ctx.subscriptions.push(
    vscode.window.onDidChangeWindowState((w) => sup.setFocused(w.focused)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('metaharness')) return;
      sup.pushSettings();
      if (['theme', 'size', 'cos.name', 'voice'].some((k) => e.affectsConfiguration(`metaharness.${k}`))) broadcastAppearance();
      if (e.affectsConfiguration('metaharness.cos') || e.affectsConfiguration('metaharness.defaultAgent')) panels.refreshCos();
      workspaceHub.refresh();
    }),
  );
  sup.on('connection', (up: boolean) => up && sup.setFocused(vscode.window.state.focused));
  void readGithubToken();
  ctx.subscriptions.push(vscode.authentication.onDidChangeSessions((e) => e.provider.id === 'github' && void readGithubToken()));
  // Reach the background process. If it can't start, say why once, and keep trying every 30 s: the
  // usual cause is another window still on a Meta-Harness older than D25, and once that window
  // reloads it starts the background process itself.
  let connectTold = false;
  const connectLoop = () =>
    void sup.connect().catch((e: Error) => {
      out.error(e.message);
      if (!connectTold) {
        connectTold = true;
        const holder = lockHolder(paths.lockFile);
        if (holder?.kind === 'window') {
          void vscode.window.showWarningMessage(
            'Another VS Code window is running an older Meta-Harness that runs agents inside that window, so this one can\'t start the shared background process. In that window, run Developer: Reload Window. This window connects by itself afterwards.',
          );
        } else void vscode.window.showErrorMessage(`${e.message}. Details: ${daemonLog}`);
      }
      const retry = setTimeout(connectLoop, 30_000);
      ctx.subscriptions.push({ dispose: () => clearTimeout(retry) });
    });
  connectLoop();

  // ----- terminal mode (D18)
  const terminals = new Map<vscode.Terminal, string>();
  const openTerminal = async (runId: string) => {
    const run = sup.get(runId);
    if (!run) return;
    const { cmd, args, cwd } = await sup.enterInteractive(runId);
    // On Windows, npm-installed CLIs are .cmd shims, which a terminal can't launch directly.
    const isCmd = process.platform === 'win32' && /\.cmd$/i.test(cmd);
    const term = vscode.window.createTerminal({
      name: `MH ${run.packetId} · ${adapters[run.agent].label}`,
      shellPath: isCmd ? 'cmd.exe' : cmd,
      shellArgs: isCmd ? ['/d', '/c', cmd, ...args] : args,
      cwd,
      location: vscode.TerminalLocation.Editor,
      iconPath: new vscode.ThemeIcon('terminal'),
    });
    terminals.set(term, runId);
    term.show();
  };
  ctx.subscriptions.push(
    vscode.window.onDidCloseTerminal((t) => {
      const runId = terminals.get(t);
      if (!runId) return;
      terminals.delete(t);
      void sup.exitInteractive(runId).catch(() => undefined);
    }),
  );

  // ----- UI
  const panels = new ChatPanels(ctx.extensionUri, sup, registry, adapters);

  // ----- the projects folder (D33): <home>/Projects links every project, for the Explorer
  let links = new Map<string, string>();
  const syncLinks = () => {
    try {
      links = syncProjectLinks(paths.projectsDir, registry.list());
    } catch (e) {
      out.warn(`Couldn't update the projects folder ${paths.projectsDir}: ${(e as Error).message}`);
    }
  };
  syncLinks();
  registry.on('change', syncLinks);
  const samePath = (a: string, b: string) => {
    const n = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'linux' ? n(a) === n(b) : n(a).toLowerCase() === n(b).toLowerCase();
  };
  const projectsFolderOpen = () => (vscode.workspace.workspaceFolders ?? []).some((f) => samePath(f.uri.fsPath, paths.projectsDir));
  ctx.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => workspaceHub.refresh()));
  // Chat links and picks go through the links when that folder is open, so a file has one tab.
  panels.viaLinks = {
    file: (f) => (projectsFolderOpen() ? throughLink(f, links, registry.list()) : undefined),
    folder: (projectId) => (projectsFolderOpen() ? links.get(projectId) : undefined),
  };
  // VS Code's file watcher may not follow links: refresh the Explorer a moment after agents write.
  let explorerTimer: NodeJS.Timeout | undefined;
  sup.on('event', (_runId: string, ev: HarnessEvent) => {
    if (ev.t !== 'tool_result' || explorerTimer || !projectsFolderOpen()) return;
    explorerTimer = setTimeout(() => {
      explorerTimer = undefined;
      void vscode.commands.executeCommand('workbench.files.action.refreshFilesExplorer').then(undefined, () => undefined);
    }, 2_000);
  });
  const openProjectsFolder = async () => {
    syncLinks();
    if (projectsFolderOpen()) return void vscode.commands.executeCommand('workbench.view.explorer');
    // An empty window becomes the projects window; one with a folder keeps it, and a new one opens.
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(paths.projectsDir), { forceNewWindow: !!vscode.workspace.workspaceFolders?.length });
  };
  panels.cosModel = {
    get: () => cfg().get<string>('cos.model') ?? '',
    set: async (model) => {
      await cfg().update('cos.model', model, vscode.ConfigurationTarget.Global);
      sup.pushSettings();
    },
  };
  registerGitContent(ctx);
  const flows = finishCommands({ sup, registry, openChat: (id) => panels.open(id) });

  // Agent CLI detection is slow (it runs each CLI), so it is cached and refreshed on request.
  let agentInfo: AgentInfo[] | null = null;
  const detectAgents = async (): Promise<AgentInfo[]> => {
    clearResolveCache();
    const found = await Promise.all(
      AGENT_KINDS.map(async (kind): Promise<AgentInfo> => {
        const a = adapters[kind];
        const d = await a.detect().catch((e: Error) => ({ installed: false, note: e.message }) as Awaited<ReturnType<typeof a.detect>>);
        return { kind, label: a.label, installed: d.installed, version: d.version, loggedIn: d.loggedIn, verified: a.capabilities.verified, note: d.note };
      }),
    );
    for (const f of found) out.info(`${f.kind}: ${JSON.stringify(f)}`);
    detected = found;
    return withSignIn();
  };
  // What the CLIs report, corrected by what their runs said (a CLI can claim to be signed in and still fail).
  let detected: AgentInfo[] = [];
  let signIn: SignInState = ctx.globalState.get<SignInState>('signIn') ?? {};
  const withSignIn = (): AgentInfo[] => {
    const found = detected.map((f) => {
      const failed = signIn[f.kind];
      return failed ? { ...f, loggedIn: false, note: `Its last run couldn't sign in: ${failed.message}` } : f;
    });
    agentInfo = found;
    workspaceHub.refresh();
    return found;
  };
  const noteSignIn = (agent: AgentKind | undefined, ev: HarnessEvent) => {
    const next = agent && signInAfter(signIn, agent, ev);
    if (!next) return;
    signIn = next;
    void ctx.globalState.update('signIn', signIn);
    if (agentInfo) withSignIn();
  };
  sup.on('event', (runId: string, ev: HarnessEvent) => noteSignIn(sup.get(runId)?.agent, ev));
  sup.on('cos-event', (ev: HarnessEvent) => noteSignIn(cosAgent(), ev));


  // Workspace and Reminders state, shared by the side-bar sections and every Meta-Harness tab.
  let cosStatus: 'idle' | 'running' = 'idle';
  // Live lines for the Workspace: each working run's latest step, and the project the Chief of Staff is on.
  const activity = new Map<string, string>();
  let cosFocus: { projectId: string; doing: string } | undefined;
  const projectIdFor = (ref: string) => (registry.get(ref) ?? registry.list().find((p) => p.name === ref))?.id;
  sup.on('event', (runId: string, ev: HarnessEvent) => {
    const before = activity.get(runId);
    if (ev.t === 'tool_call') activity.set(runId, stepWords(ev.name, ev.input).text);
    else if (ev.t === 'thinking') activity.set(runId, 'Thinking');
    else if (ev.t === 'text' && ev.role === 'assistant') activity.set(runId, 'Writing');
    else if (ev.t === 'turn_end' || ev.t === 'approval_request') activity.delete(runId);
    if (activity.get(runId) !== before) workspaceHub.refresh();
  });
  sup.on('cos-event', (ev: HarnessEvent) => {
    if (ev.t !== 'tool_call') return;
    const ref = harnessToolProject(ev.name, ev.input);
    const projectId = ref ? projectIdFor(ref) : undefined;
    if (projectId) cosFocus = { projectId, doing: stepWords(ev.name, ev.input).text };
    workspaceHub.refresh();
  });
  /** When the Add Project command last asked the panes to open their inline form. */
  let addProjectAsk: number | undefined;
  /** When the Settings command last asked the Workspace to show Settings. */
  let settingsAsk: number | undefined;
  const workspaceHub = new StateHub<WorkspaceRequest>(
    () => ({
      projects: orderProjects(
        registry.list().map((p) => {
          const runs = sup.runs(p.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          const live = runs.filter((r) => activity.has(r.runId) && ACTIVE_STATUSES.includes(r.status));
          return {
            ...p,
            runs,
            activity: live.length ? Object.fromEntries(live.map((r) => [r.runId, activity.get(r.runId)!])) : undefined,
            cosDoing: cosStatus === 'running' && cosFocus?.projectId === p.id ? cosFocus.doing : undefined,
          };
        }),
        cosStatus === 'running' ? cosFocus?.projectId : undefined,
      ),
      agents:
        agentInfo?.map((a) => ({
          ...a,
          isDefault: a.kind === defaultAgent(),
          defaultModel: cfg().get<string>(`agents.${a.kind}.model`) ?? '',
          models: KNOWN_MODELS[a.kind],
        })) ?? null,
      paused: sup.paused,
      // "readOnly" now means: not connected to the background process (yet, or right now).
      readOnly: !sup.connected,
      canTakeOver: false,
      cos: { status: cosStatus, dispatched: sup.runs().filter((r) => r.source === 'chat' && r.status !== 'done' && r.status !== 'cancelled').length },
      addProjectAsk,
      settingsAsk,
      projectsFolder: { path: paths.projectsDir, open: projectsFolderOpen() },
      settings: {
        ...(({ theme, size, cosName }) => ({ theme, size, cosName }))(appearance()),
        cosAgent: (cfg().get<string>('cos.agent') ?? '') as AgentKind | '',
        cosModel: cfg().get<string>('cos.model') ?? '',
        actOnUpdates: (cfg().get<string>('cos.actOnUpdates') || 'important') as ActOnUpdates,
        resolved: { cosAgent: cosAgent(), cosModel: cfg().get<string>('cos.model') || cheapestModel(cosAgent()) },
        speakReplies: cfg().get<boolean>('voice.speakReplies') ?? false,
        voice: cfg().get<string>('voice.voice') ?? '',
      },
    }),
    (r, from) => handleWorkspace(r, from),
  );
  const workspace = new WorkspaceView(ctx.extensionUri, workspaceHub);
  sup.on('cos-state', (st: { status: 'idle' | 'running' }) => {
    if (st.status !== 'running') cosFocus = undefined;
    cosStatus = st.status;
    workspaceHub.refresh();
  });
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(WorkspaceView.id, workspace, { webviewOptions: { retainContextWhenHidden: true } }));
  registry.on('change', () => workspaceHub.refresh());
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(ChatPanels.viewId, panels, { webviewOptions: { retainContextWhenHidden: true } }));

  const remindersHub = new StateHub<RemindersRequest>(
    () => ({
      todos: todos.list().map((t) => {
        const run = t.runId ? sup.get(t.runId) : undefined;
        const from = t.by?.startsWith('run:') ? sup.get(t.by.slice(4)) : undefined;
        return { ...t, runStatus: run?.status, packetId: run?.packetId, byPacket: from?.packetId };
      }),
      projects: registry.list().map((p) => ({ id: p.id, name: p.name, agent: p.defaultAgent })),
      schedules: schedules.list().map((s) => ({
        ...s,
        when: describeCron(s.cron),
        next: s.enabled ? schedules.next(s)?.toISOString() : undefined,
        lastRunStatus: s.lastRunId ? sup.get(s.lastRunId)?.status : undefined,
      })),
      readOnly: !sup.connected,
      dailyTime: cfg().get<string>('daily.time') || '18:00',
    }),
    (r) => handleReminders(r),
  );
  const reminders = new RemindersView(ctx.extensionUri, remindersHub);
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(RemindersView.id, reminders, { webviewOptions: { retainContextWhenHidden: true } }));
  const updateReminderBadge = () => reminders.setBadge(todos.list().filter((t) => !t.done && t.due && Date.parse(t.due) <= Date.now()).length);
  todos.on('change', () => (remindersHub.refresh(), updateReminderBadge()));
  schedules.on('change', () => remindersHub.refresh());
  registry.on('change', () => remindersHub.refresh());
  sup.on('change', () => remindersHub.refresh());

  // Meta-Harness tabs (any number, in any editor group; restored after a reload).
  const tabs = new AppPanels(ctx.extensionUri, { workspace: workspaceHub, reminders: remindersHub, chat: panels });
  panels.openTab = (runId) => tabs.create(runId);
  // A task typed into a project's overview: that project's agent with its default model.
  panels.startTask = async (projectId, text) => {
    const project = registry.get(projectId);
    if (!project) throw new Error('That project is no longer registered.');
    const firstLine = text.trim().split('\n')[0].replace(/^#+\s*/, '');
    const title = firstLine.length > 60 ? `${firstLine.slice(0, 57)}…` : firstLine;
    const model = cfg().get<string>(`agents.${project.defaultAgent}.model`) || undefined;
    const run = await sup.createRun({ projectId, agent: project.defaultAgent, title, prompt: text.trim(), model });
    return run.runId;
  };
  ctx.subscriptions.push(vscode.window.registerWebviewPanelSerializer(AppPanels.viewType, tabs));

  startLiveReload(ctx, {
    workspace: () => workspace.reload(),
    chat: () => panels.reload(),
    reminders: () => reminders.reload(),
    app: () => tabs.reload(),
    daemon: () => void sup.restartWhenIdle().catch(() => undefined),
    log: (m) => out.info(m),
  });
  sup.on('change', () => workspaceHub.refresh());
  void detectAgents();
  sup.on('connection', () => (workspaceHub.refresh(), remindersHub.refresh()));

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'metaharness.focus';
  const updateStatus = () => {
    const runs = sup.runs();
    const running = runs.filter((r) => ACTIVE_STATUSES.includes(r.status)).length;
    const queued = runs.filter((r) => r.status === 'queued').length;
    const approvals = runs.filter((r) => r.status === 'awaiting_approval').length;
    status.text = !sup.connected ? '$(debug-disconnect) Meta-Harness' : `$(hubot) ${running}${queued ? ` · ${queued} queued` : ''}${approvals ? ` · $(bell-dot) ${approvals}` : ''}${sup.paused ? ' · paused' : ''}`;
    status.tooltip = `Meta-Harness: ${running} working, ${queued} queued${sup.paused ? ', dispatch paused' : ''}${sup.connected ? '' : ' (connecting to the background process…)'}`;
    status.backgroundColor = sup.paused ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    workspace.setBadge(running);
  };
  sup.on('change', updateStatus);
  sup.on('connection', updateStatus);
  updateStatus();
  status.show();

  /** Register a repo (shared by the sidebar form and the Add Project command). */
  const addProject = async (folder: string, agent: AgentKind, finishMode: FinishMode): Promise<Project | undefined> => {
    if (!fs.existsSync(folder)) throw new Error(`There's no folder at ${folder}.`);
    // Not a repo yet: offer to make it one (agents need git for their own branches and worktrees).
    if (!(await repoTopLevel(folder))) {
      const name = path.basename(folder);
      const ok = await vscode.window.showWarningMessage(
        `Turn "${name}" into a git repository?`,
        {
          modal: true,
          detail:
            `Meta-Harness gives every task its own git branch, so a project has to be a git repository. ` +
            `This runs "git init" in ${folder} and makes a first commit of the files that are there now` +
            `${fs.existsSync(path.join(folder, '.gitignore')) ? ' (respecting its .gitignore)' : ', after adding a starter .gitignore that leaves out node_modules, .env files and logs'}. Nothing is pushed anywhere.`,
        },
        'Initialize Git and Add',
      );
      if (!ok) return undefined;
      const r = await initRepo(folder);
      out.info(`git init in ${folder}: first commit with ${r.files} file(s)${r.wroteGitignore ? ', starter .gitignore written' : ''}`);
    }
    const project = await registry.add({
      folder,
      defaultAgent: agent,
      finishMode,
      permissionProfile: cfg().get<'auto' | 'ask'>('permissions.defaultProfile') ?? 'auto',
    });
    audit.write('project_added', { project: project.id, repo: project.repoPath });
    if (process.platform === 'win32' && !(await getLongPaths(project.repoPath))) {
      const ok = await vscode.window.showInformationMessage(
        'Enable git core.longpaths for this repo? Worktrees can exceed the Windows 260-character path limit otherwise.',
        'Enable',
        'Not now',
      );
      if (ok === 'Enable') await setLongPaths(project.repoPath);
    }
    return project;
  };

  /** ▶: the to-do goes to the Chief of Staff as intake; the run it dispatches links back (US-13). */
  const sendTodo = async (id: string) => {
    const todo = todos.get(id);
    if (!todo) throw new Error('That to-do no longer exists.');
    const project = todo.projectId ? registry.get(todo.projectId) : undefined;
    if (!project) throw new Error('Pick a project for this to-do first, so the Chief of Staff knows where the work goes.');
    await sup.cos('intake', todoIntake(todo, project));
    todos.update(id, { sentAt: new Date().toISOString() });
    panels.openCos();
  };

  // Link to-dos to the runs dispatched for them, and tick them off when the result is done.
  let syncing = false;
  const syncTodos = () => {
    if (syncing || !sup.connected) return;
    syncing = true;
    try {
      todos.reloadIfChanged();
      const done = (run: RunRecord) => {
        const repo = registry.get(run.projectId)?.repoPath;
        return !!repo && resultDone(repo, run);
      };
      for (const u of todoUpdates(todos.list(), sup.runs(), done)) todos.update(u.id, u.patch);
    } catch (err) {
      out.appendLine(`to-do sync: ${(err as Error).message}`);
    } finally {
      syncing = false;
    }
  };
  sup.on('change', syncTodos);

  const startTodo = async (id: string) => {
    const todo = todos.get(id);
    if (!todo) throw new Error('That to-do no longer exists.');
    const project = todo.projectId ? registry.get(todo.projectId) : undefined;
    if (!project) throw new Error('Pick a project for this to-do first, so an agent knows where to work.');
    const title = todo.text.length > 60 ? `${todo.text.slice(0, 57)}…` : todo.text;
    const model = cfg().get<string>(`agents.${project.defaultAgent}.model`) || undefined;
    const run = await sup.createRun({ projectId: project.id, agent: project.defaultAgent, title, prompt: todo.text, model });
    todos.update(id, { runId: run.runId });
    return run.runId;
  };

  const handleReminders = async (r: RemindersRequest): Promise<unknown> => {
    switch (r.action) {
      case 'add':
        return todos.add({ text: r.text, projectId: r.projectId, due: r.due, kind: r.kind, end: r.end });
      case 'update':
        return todos.update(r.id, r.patch);
      case 'remove':
        return todos.remove(r.id);
      case 'start':
        return sendTodo(r.id);
      case 'startDirect':
        return startTodo(r.id);
      case 'openRun':
        return panels.open(r.runId);
      case 'addSchedule':
        return schedules.add({ ...r.schedule, model: r.schedule.model || undefined });
      case 'updateSchedule':
        return schedules.update(r.id, r.patch);
      case 'removeSchedule':
        return schedules.remove(r.id);
      case 'closeDay': {
        const closed = await sup.closeDay();
        if (closed.digest) await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(closed.digest));
        return closed;
      }
      case 'runSchedule': {
        const s = schedules.get(r.id);
        if (!s) throw new Error('That schedule no longer exists.');
        const run = await sup.createRun({ projectId: s.projectId, title: s.title, prompt: s.intent, agent: s.agent, model: s.model, source: 'schedule', sourceRef: s.id });
        schedules.markRun(s.id, run.runId);
        return run.runId;
      }
    }
  };

  // Reminders pop up as notifications in the window that runs agents (one window, so once).
  // Ones that came due while VS Code was closed are summed up in one message (spec §4.13).
  const SNOOZE_MS = 10 * 60_000;
  const notify = async (id: string) => {
    const todo = todos.get(id);
    if (!todo) return;
    const actions = ['Done', 'Snooze 10 min', ...(todo.projectId && !todo.runId ? ['Start task'] : [])];
    const pick = await vscode.window.showInformationMessage(`Reminder: ${todo.text}`, ...actions);
    try {
      if (pick === 'Done') todos.update(id, { done: true });
      else if (pick === 'Snooze 10 min') todos.update(id, { due: new Date(Date.now() + SNOOZE_MS).toISOString() });
      else if (pick === 'Start task') await sendTodo(id);
    } catch (err) {
      void vscode.window.showErrorMessage((err as Error).message);
    }
  };
  // The daemon decides when a reminder is due and sends it to the window used last (D25), so it
  // pops up once. Several that came due while VS Code was closed are summed up in one message.
  let missedBatch: string[] = [];
  let missedTimer: NodeJS.Timeout | undefined;
  sup.on('reminder', (todoId: string, missed: boolean) => {
    todos.reloadIfChanged();
    if (!missed) return void notify(todoId);
    missedBatch.push(todoId);
    clearTimeout(missedTimer);
    missedTimer = setTimeout(() => {
      const batch = missedBatch;
      missedBatch = [];
      if (batch.length === 1) return void notify(batch[0]);
      void vscode.window
        .showInformationMessage(`${batch.length} reminders came due while VS Code was closed.`, 'Show reminders')
        .then((pick) => pick && tabs.open());
    }, 400);
  });
  // Backstop for a lost daemon connection; normally the daemon announces changes.
  const reminderTimer = setInterval(() => (registry.reloadIfChanged(), todos.reloadIfChanged(), schedules.reloadIfChanged(), remindersHub.refresh(), updateReminderBadge()), 30_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(reminderTimer) });

  const handleWorkspace = async (r: WorkspaceRequest, from?: Port): Promise<unknown> => {
    switch (r.action) {
      case 'browse': {
        const picked = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          openLabel: 'Choose Repository',
          defaultUri: projectsFolderOpen() ? undefined : vscode.workspace.workspaceFolders?.[0]?.uri,
        });
        return picked?.[0]?.fsPath;
      }
      case 'addProject':
        // undefined = the user declined to turn the folder into a repo; the form stays open.
        return (await addProject(realFolder(expandHomePath(r.folder), paths.projectsDir), r.agent, r.finishMode))?.id;
      case 'removeProject':
        return vscode.commands.executeCommand('metaharness.removeProject', r.projectId);
      case 'setPermission':
        registry.update(r.projectId, { permissionProfile: r.profile });
        return;
      case 'newRun': {
        // The page opens the new task itself (in its own Chat pane, or via openRun from the side bar).
        const run = await sup.createRun({ projectId: r.projectId, agent: r.agent, title: r.title, prompt: r.prompt, model: r.model || undefined });
        return run.runId;
      }
      case 'openRun':
        panels.open(r.runId, from?.kind === 'sidebar' ? 'sidebar' : undefined);
        return;
      case 'openProject':
        panels.openProject(r.projectId, from?.kind === 'sidebar' ? 'sidebar' : undefined);
        return;
      case 'openCos':
        panels.openCos(from?.kind === 'sidebar' ? 'sidebar' : undefined);
        return;
      case 'runCommand':
        return vscode.commands.executeCommand(`metaharness.${r.command}`, r.runId);
      case 'openContext':
        return vscode.commands.executeCommand('metaharness.openContext', r.projectId);
      case 'stopAll':
        return vscode.commands.executeCommand('metaharness.stopAll');
      case 'togglePause':
        await sup.setPaused(!sup.paused);
        return;
      case 'refreshAgents':
        // You asked to check again, probably after signing in: forget what failed runs said.
        signIn = {};
        void ctx.globalState.update('signIn', signIn);
        await detectAgents();
        return;
      case 'setDefaultAgent':
        await cfg().update('defaultAgent', r.agent, vscode.ConfigurationTarget.Global);
        if (r.model !== undefined) await cfg().update(`agents.${r.agent}.model`, r.model, vscode.ConfigurationTarget.Global);
        workspaceHub.refresh();
        return;
      case 'takeOver':
        return vscode.commands.executeCommand('workbench.action.reloadWindow');
      case 'setSetting': {
        const allowed: Record<SettingKey, (v: unknown) => boolean> = {
          theme: (v) => ['neutral', 'blue', 'green', 'night'].includes(String(v)),
          size: (v) => ['small', 'medium', 'large'].includes(String(v)),
          'cos.name': (v) => typeof v === 'string' && v.trim().length <= 40,
          'cos.agent': (v) => v === '' || AGENT_KINDS.includes(v as AgentKind),
          'cos.model': (v) => typeof v === 'string' && v.length <= 80,
          'cos.actOnUpdates': (v) => ['off', 'important', 'all'].includes(String(v)),
          'voice.speakReplies': (v) => typeof v === 'boolean',
          'voice.voice': (v) => typeof v === 'string' && v.length <= 120,
        };
        if (!allowed[r.key]?.(r.value)) throw new Error(`Not a valid value for ${r.key}.`);
        await cfg().update(r.key, typeof r.value === 'string' ? r.value.trim() : r.value, vscode.ConfigurationTarget.Global);
        return;
      }
      case 'openProjectsFolder':
        return openProjectsFolder();
      case 'revealProject': {
        const at = links.get(r.projectId);
        if (at && projectsFolderOpen()) return vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(at));
        return openProjectsFolder();
      }
      case 'openSettings':
        settingsAsk = Date.now();
        workspaceHub.refresh();
        return;
    }
  };

  // ----- command helpers
  const pickProject = async (arg?: unknown): Promise<Project | undefined> => {
    if (typeof arg === 'string') return registry.get(arg);
    const projects = registry.list();
    if (!projects.length) {
      void vscode.window.showInformationMessage('Add a project first.');
      return undefined;
    }
    if (projects.length === 1) return projects[0];
    const pick = await vscode.window.showQuickPick(
      projects.map((p) => ({ label: p.name, description: p.repoPath, p })),
      { placeHolder: 'Project' },
    );
    return pick?.p;
  };

  const pickRun = async (arg?: unknown): Promise<RunRecord | undefined> => {
    if (typeof arg === 'string') return sup.get(arg);
    const runs = sup.runs().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const pick = await vscode.window.showQuickPick(
      runs.map((r) => ({ label: `${r.packetId} ${r.title}`, description: `${registry.get(r.projectId)?.name ?? r.projectId} · ${r.status}`, r })),
      { placeHolder: 'Run' },
    );
    return pick?.r;
  };

  const pickAgent = async (preferred: AgentKind): Promise<AgentKind | undefined> => {
    const detected = await Promise.all(AGENT_KINDS.map(async (k) => ({ k, d: await adapters[k].detect() })));
    const items = detected
      .sort((a, b) => (a.k === preferred ? -1 : b.k === preferred ? 1 : 0))
      .map(({ k, d }) => ({
        label: `${adapters[k].label}${k === preferred ? ' (default)' : ''}`,
        description: !d.installed ? 'not installed' : !adapters[k].capabilities.verified ? 'not verified yet (M2)' : d.version,
        k,
      }));
    return (await vscode.window.showQuickPick(items, { placeHolder: 'Agent' }))?.k;
  };

  const guard = (fn: (...args: unknown[]) => unknown) => async (...args: unknown[]) => {
    try {
      await fn(...args);
    } catch (err) {
      out.error(err as Error);
      void vscode.window.showErrorMessage((err as Error).message);
    }
  };

  const reg = (id: string, fn: (...args: unknown[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, guard(fn)));

  // ----- commands
  // Opens the inline Add Project form in the side bar's Workspace (no chain of pop-ups).
  reg('metaharness.addProject', async () => {
    await vscode.commands.executeCommand(`${WorkspaceView.id}.focus`);
    addProjectAsk = Date.now();
    workspaceHub.refresh();
  });

  reg('metaharness.removeProject', async (arg) => {
    const p = await pickProject(arg);
    if (!p) return;
    if (sup.activeCount(p.id) > 0) throw new Error('Stop this project’s running agents first.');
    const ok = await vscode.window.showWarningMessage(
      `Remove ${p.name} from Meta-Harness? Its .metaharness/ history and worktrees stay on disk.`,
      { modal: true },
      'Remove',
    );
    if (ok) registry.remove(p.id);
  });

  reg('metaharness.newRun', async (arg) => {
    const p = await pickProject(arg);
    if (!p) return;
    const agent = await pickAgent(p.defaultAgent);
    if (!agent) return;
    const title = await vscode.window.showInputBox({ prompt: `Short title for this task in ${p.name}`, placeHolder: 'e.g. Fix token refresh race' });
    if (!title?.trim()) return;
    const prompt = await vscode.window.showInputBox({ prompt: 'What should the agent do?', placeHolder: 'Goal, constraints, how to know it is done' });
    if (!prompt?.trim()) return;
    const run = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Creating worktree for "${title.trim()}"…` },
      () => sup.createRun({ projectId: p.id, agent, title: title.trim(), prompt: prompt.trim() }),
    );
    panels.open(run.runId);
  });

  reg('metaharness.openRun', async (arg) => {
    const r = await pickRun(arg);
    if (r) panels.open(r.runId);
  });
  reg('metaharness.interruptRun', async (arg) => {
    const r = await pickRun(arg);
    if (r) await sup.interrupt(r.runId);
  });
  reg('metaharness.resumeRun', async (arg) => {
    const r = await pickRun(arg);
    if (r) await sup.resume(r.runId);
  });
  reg('metaharness.cancelRun', async (arg) => {
    const r = await pickRun(arg);
    if (!r) return;
    const ok = await vscode.window.showWarningMessage(`Cancel "${r.title}"? It cannot be resumed afterwards.`, { modal: true }, 'Cancel Run');
    if (ok) await sup.cancel(r.runId);
  });
  const runCmd = (id: string, fn: (r: RunRecord) => unknown) =>
    reg(id, async (arg) => {
      const r = await pickRun(arg);
      if (r) await fn(r);
    });
  runCmd('metaharness.finishRun', flows.finish);
  runCmd('metaharness.reviewDiff', flows.reviewDiff);
  runCmd('metaharness.mergeRun', flows.merge);
  runCmd('metaharness.discardRun', flows.discard);
  runCmd('metaharness.cleanupRun', flows.cleanup);
  runCmd('metaharness.openPr', flows.openPr);
  runCmd('metaharness.checkPr', flows.checkPr);
  runCmd('metaharness.markDone', async (r) => {
    const ok = await vscode.window.showWarningMessage(
      `Mark "${r.title}" done without merging?`,
      { modal: true, detail: `The branch ${r.branch} and its worktree are kept.` },
      'Mark Done',
    );
    if (ok) await sup.markDone(r.runId);
  });
  reg('metaharness.openTerminal', async (arg) => {
    const r = await pickRun(arg);
    if (r) await openTerminal(r.runId);
  });
  reg('metaharness.revealWorktree', async (arg) => {
    const r = await pickRun(arg);
    if (!r) return;
    const pick = await vscode.window.showQuickPick(['Open in New Window', process.platform === 'darwin' ? 'Reveal in Finder' : 'Reveal in File Explorer'], {
      placeHolder: r.worktree,
    });
    if (pick === 'Open in New Window') await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(r.worktree), { forceNewWindow: true });
    else if (pick) await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(r.worktree));
  });
  reg('metaharness.openContext', async (arg) => {
    const p = await pickProject(arg);
    if (!p) return;
    const file = repoPaths.context(p.repoPath);
    if (!fs.existsSync(file)) {
      ensureDir(repoPaths.meta(p.repoPath));
      fs.writeFileSync(file, CONTEXT_TEMPLATE);
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  });
  reg('metaharness.openTranscript', async (arg) => {
    const r = await pickRun(arg);
    if (!r) return;
    const p = registry.get(r.projectId);
    if (p) await vscode.window.showTextDocument(vscode.Uri.file(repoPaths.transcript(p.repoPath, r.runId)));
  });
  reg('metaharness.stopAll', async () => {
    const ok = await vscode.window.showWarningMessage('Stop every running agent and pause dispatch?', { modal: true }, 'Stop All');
    if (ok) await sup.stopAll();
  });
  reg('metaharness.togglePause', () => sup.setPaused(!sup.paused));
  reg('metaharness.refresh', async () => {
    registry.reload();
    todos.reload();
    if (!sup.connected) await sup.connect();
    await detectAgents();
  });
  reg('metaharness.focus', () => tabs.open());
  reg('metaharness.open', () => tabs.open());
  reg('metaharness.openNewTab', () => tabs.create());
  reg('metaharness.openSidebar', () => vscode.commands.executeCommand(`${WorkspaceView.id}.focus`));
  reg('metaharness.openProjectsFolder', openProjectsFolder);
  reg('metaharness.openSettings', async () => {
    await vscode.commands.executeCommand(`${WorkspaceView.id}.focus`);
    settingsAsk = Date.now();
    workspaceHub.refresh();
  });
  reg('metaharness.checkForUpdates', async () => {
    const pkg = ctx.extension.packageJSON as { version: string; repository?: unknown };
    const slug = repoSlug(pkg.repository);
    if (!slug) throw new Error("This build of Meta-Harness doesn't say which GitHub repo it comes from.");
    const latest = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking for a newer Meta-Harness…' }, () => latestRelease(slug));
    if (!latest || compareVersions(latest.version, pkg.version) <= 0) {
      void vscode.window.showInformationMessage(`Meta-Harness ${pkg.version} is the latest version.`);
      return;
    }
    const pick = await vscode.window.showInformationMessage(`Meta-Harness ${latest.version} is available (you have ${pkg.version}).`, ...(latest.vsix ? ['Install'] : []), 'Release notes');
    if (pick === 'Release notes') void vscode.env.openExternal(vscode.Uri.parse(latest.url));
    if (pick !== 'Install' || !latest.vsix) return;
    const vsix = latest.vsix;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing Meta-Harness ${latest.version}…` }, async () => {
      const res = await fetch(vsix.url, { headers: { 'User-Agent': 'meta-harness' } });
      if (!res.ok) throw new Error(`Download failed: GitHub answered ${res.status}.`);
      const dir = ctx.globalStorageUri.fsPath;
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, vsix.name);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(file));
    });
    const again = await vscode.window.showInformationMessage(`Meta-Harness ${latest.version} is installed. Reload to use it; running agents keep working in the background.`, 'Reload Window');
    if (again === 'Reload Window') void vscode.commands.executeCommand('workbench.action.reloadWindow');
  });
  reg('metaharness.closeDay', () =>
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Writing today's summaries…" }, async () => {
      const closed = (await handleReminders({ action: 'closeDay' })) as { digest?: string };
      if (!closed.digest) void vscode.window.showInformationMessage('Nothing finished today, so there is nothing to sum up yet.');
    }),
  );
  reg('metaharness.chiefOfStaff', () => (tabs.count ? undefined : tabs.open(), setTimeout(() => panels.openCos(), tabs.count ? 0 : 600)));
  // After VS Code has restored any Meta-Harness tabs, so a restored tab isn't doubled.
  if (cfg().get<boolean>('revealOnStartup')) setTimeout(() => tabs.count === 0 && tabs.open(), 1500);
  reg('metaharness.showAuth', async () => {
    clearResolveCache();
    const results = await Promise.all(AGENT_KINDS.map(async (k) => ({ k, d: await adapters[k].detect() })));
    for (const { k, d } of results) out.info(`${k}: ${JSON.stringify(d)}`);
    await vscode.window.showQuickPick(
      results.map(({ k, d }) => ({
        label: `${d.installed ? (d.loggedIn === false ? '$(warning)' : '$(check)') : '$(circle-slash)'} ${adapters[k].label}`,
        description: d.installed ? d.version ?? '' : 'not installed',
        detail: [d.binPath, d.loggedIn === false ? 'Not logged in' : undefined, !adapters[k].capabilities.verified ? 'Adapter not verified yet (M2)' : undefined, d.note]
          .filter(Boolean)
          .join(' · '),
      })),
      { placeHolder: 'Agent CLI status (details in the Meta-Harness output channel)', canPickMany: false },
    );
  });

  // Closing the window leaves the agents running in the background process.
  ctx.subscriptions.push(status, out);
}

/** A folder picked through the projects folder (D33) is the folder its link points to. */
function realFolder(p: string, projectsDir: string): string {
  const rel = path.relative(projectsDir, p);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return p;
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

function expandHomePath(p: string): string {
  return p.replace(/^~(?=$|[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? '~');
}

export function deactivate(): void {
  /* cleanup runs through ctx.subscriptions */
}
