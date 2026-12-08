import * as fs from 'fs';
import * as vscode from 'vscode';
import { createAdapters } from './adapters';
import { clearResolveCache } from './adapters/process';
import { ensureDir } from './core/fsutil';
import { getLongPaths, setLongPaths } from './core/git';
import { SupervisorLock } from './core/lock';
import { HarnessPaths, repoPaths } from './core/paths';
import { CONTEXT_TEMPLATE, ProjectRegistry } from './core/registry';
import { AuditLog, StateStore } from './core/state';
import { Supervisor } from './core/supervisor';
import { ACTIVE_STATUSES, AGENT_KINDS, AgentKind, FinishMode, Project, RunRecord } from './core/types';
import { ChatPanels } from './ui/chatPanel';
import { registerGitContent } from './ui/diffReview';
import { finishCommands } from './ui/finishFlow';
import { startLiveReload } from './ui/liveReload';
import { RemindersRequest, RemindersView } from './ui/remindersView';
import { AppPanels } from './ui/appPanel';
import { Port, StateHub } from './ui/hub';
import { TodoStore } from './core/todos';
import { AgentInfo, WorkspaceRequest, WorkspaceView } from './ui/workspaceView';

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const out = vscode.window.createOutputChannel('Meta-Harness', { log: true });
  const cfg = () => vscode.workspace.getConfiguration('metaharness');

  const paths = new HarnessPaths(cfg().get<string>('home') || '~/MetaHarness');
  ensureDir(paths.home);
  ensureDir(paths.cosDir);
  const registry = new ProjectRegistry(paths);
  const state = new StateStore(paths);
  const audit = new AuditLog(paths);
  const todos = new TodoStore(paths);

  // One window owns the supervisor; others are read-only (spec §4.4).
  const lock = new SupervisorLock(paths.lockFile, `${vscode.env.sessionId}:${process.pid}`);
  const owner = lock.tryAcquire();

  const adapters = createAdapters((kind) => ({
    path: cfg().get<string>(`agents.${kind}.path`) || undefined,
    useWsl: cfg().get<boolean>(`agents.${kind}.useWsl`) ?? false,
  }));

  const sup = new Supervisor(
    {
      paths,
      registry,
      state,
      audit,
      adapters,
      settings: () => ({
        maxRunning: cfg().get<number>('limits.maxRunning') ?? 4,
        maxPerProject: cfg().get<number>('limits.maxPerProject') ?? 2,
        maxResumeAttempts: cfg().get<number>('resume.maxAttempts') ?? 3,
      }),
      log: (m) => out.info(m),
    },
    !owner,
  );

  out.info(`Meta-Harness home: ${paths.home} — ${owner ? 'supervisor owner' : 'read-only (another window owns the supervisor)'}`);
  if (owner) {
    sup.recoverOnActivation();
    // §4.9: open PRs are checked every 10 minutes; merged/closed ones get their worktree removed.
    sup.startPrPolling(Math.max(1, cfg().get<number>('pr.pollMinutes') ?? 10) * 60_000);
  } else {
    // Follow the owner's state and registry from disk.
    const watch = (file: string, reload: () => void) => {
      fs.watchFile(file, { interval: 1000 }, reload);
      ctx.subscriptions.push({ dispose: () => fs.unwatchFile(file) });
    };
    watch(paths.stateFile, () => state.reload());
    watch(paths.projectsFile, () => registry.reload());
    void vscode.window.showInformationMessage('Meta-Harness is controlled from another VS Code window. This window is read-only.');
  }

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
      sup.exitInteractive(runId);
    }),
  );

  // ----- UI
  const panels = new ChatPanels(ctx.extensionUri, sup, registry, adapters);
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
    agentInfo = found;
    workspaceHub.refresh();
    return found;
  };

  // A read-only window may take over once the owner window has gone (its lock released or stale).
  const ownerGone = () => {
    try {
      const cur = JSON.parse(fs.readFileSync(paths.lockFile, 'utf8')) as { heartbeat: number };
      return Date.now() - cur.heartbeat > 30_000;
    } catch {
      return true;
    }
  };

  // Workspace and Reminders state, shared by the side-bar sections and every Meta-Harness tab.
  const workspaceHub = new StateHub<WorkspaceRequest>(
    () => ({
      projects: registry.list().map((p) => ({ ...p, runs: sup.runs(p.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) })),
      agents: agentInfo,
      paused: sup.paused,
      readOnly: sup.readOnly,
      canTakeOver: sup.readOnly && ownerGone(),
    }),
    (r, from) => handleWorkspace(r, from),
  );
  const workspace = new WorkspaceView(ctx.extensionUri, workspaceHub);
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(WorkspaceView.id, workspace, { webviewOptions: { retainContextWhenHidden: true } }));
  registry.on('change', () => workspaceHub.refresh());
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(ChatPanels.viewId, panels, { webviewOptions: { retainContextWhenHidden: true } }));

  const remindersHub = new StateHub<RemindersRequest>(
    () => ({
      todos: todos.list().map((t) => ({ ...t, runStatus: t.runId ? sup.get(t.runId)?.status : undefined })),
      projects: registry.list().map((p) => ({ id: p.id, name: p.name })),
      readOnly: sup.readOnly,
    }),
    (r) => handleReminders(r),
  );
  const reminders = new RemindersView(ctx.extensionUri, remindersHub);
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(RemindersView.id, reminders, { webviewOptions: { retainContextWhenHidden: true } }));
  const updateReminderBadge = () => reminders.setBadge(todos.list().filter((t) => !t.done && t.due && Date.parse(t.due) <= Date.now()).length);
  todos.on('change', () => (remindersHub.refresh(), updateReminderBadge()));
  registry.on('change', () => remindersHub.refresh());
  sup.on('change', () => remindersHub.refresh());

  // Meta-Harness tabs (any number, in any editor group; restored after a reload).
  const tabs = new AppPanels(ctx.extensionUri, { workspace: workspaceHub, reminders: remindersHub, chat: panels });
  panels.openTab = (runId) => tabs.create(runId);
  ctx.subscriptions.push(vscode.window.registerWebviewPanelSerializer(AppPanels.viewType, tabs));

  startLiveReload(ctx, {
    workspace: () => workspace.reload(),
    chat: () => panels.reload(),
    reminders: () => reminders.reload(),
    app: () => tabs.reload(),
    log: (m) => out.info(m),
  });
  sup.on('change', () => workspaceHub.refresh());
  void detectAgents();
  if (sup.readOnly) {
    const t = setInterval(() => workspaceHub.refresh(), 5000);
    ctx.subscriptions.push({ dispose: () => clearInterval(t) });
  }

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'metaharness.focus';
  const updateStatus = () => {
    const runs = sup.runs();
    const running = runs.filter((r) => ACTIVE_STATUSES.includes(r.status)).length;
    const queued = runs.filter((r) => r.status === 'queued').length;
    const approvals = runs.filter((r) => r.status === 'awaiting_approval').length;
    status.text = `$(hubot) ${running}${queued ? ` · ${queued} queued` : ''}${approvals ? ` · $(bell-dot) ${approvals}` : ''}${sup.paused ? ' · paused' : ''}`;
    status.tooltip = `Meta-Harness: ${running} working, ${queued} queued${sup.paused ? ', dispatch paused' : ''}${sup.readOnly ? ' (view-only window)' : ''}`;
    status.backgroundColor = sup.paused ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    workspace.setBadge(running);
  };
  sup.on('change', updateStatus);
  updateStatus();
  status.show();

  /** Register a repo (shared by the sidebar form and the Add Project command). */
  const addProject = async (folder: string, agent: AgentKind, finishMode: FinishMode): Promise<Project> => {
    if (sup.readOnly) throw new Error('Add projects from the window that is running your agents.');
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

  const startTodo = async (id: string) => {
    const todo = todos.get(id);
    if (!todo) throw new Error('That to-do no longer exists.');
    const project = todo.projectId ? registry.get(todo.projectId) : undefined;
    if (!project) throw new Error('Pick a project for this to-do first, so an agent knows where to work.');
    const title = todo.text.length > 60 ? `${todo.text.slice(0, 57)}…` : todo.text;
    const run = await sup.createRun({ projectId: project.id, agent: project.defaultAgent, title, prompt: todo.text });
    todos.update(id, { runId: run.runId });
    return run.runId;
  };

  const handleReminders = async (r: RemindersRequest): Promise<unknown> => {
    switch (r.action) {
      case 'add':
        return todos.add({ text: r.text, projectId: r.projectId, due: r.due });
      case 'update':
        return todos.update(r.id, r.patch);
      case 'remove':
        return todos.remove(r.id);
      case 'start':
        return startTodo(r.id);
      case 'openRun':
        return panels.open(r.runId);
    }
  };

  // Reminders pop up as notifications in the window that runs agents (one window, so once).
  // Ones that came due while VS Code was closed are summed up in one message (spec §4.13).
  const SNOOZE_MS = 10 * 60_000;
  const notify = async (id: string) => {
    const todo = todos.get(id);
    if (!todo) return;
    const actions = ['Done', 'Snooze 10 min', ...(todo.projectId && !todo.runId && !sup.readOnly ? ['Start task'] : [])];
    const pick = await vscode.window.showInformationMessage(`Reminder: ${todo.text}`, ...actions);
    try {
      if (pick === 'Done') todos.update(id, { done: true });
      else if (pick === 'Snooze 10 min') todos.update(id, { due: new Date(Date.now() + SNOOZE_MS).toISOString() });
      else if (pick === 'Start task') panels.open(await startTodo(id));
    } catch (err) {
      void vscode.window.showErrorMessage((err as Error).message);
    }
  };
  const tickReminders = (startup: boolean) => {
    todos.reloadIfChanged();
    updateReminderBadge();
    if (sup.readOnly) return;
    const due = todos.due();
    if (!due.length) return;
    todos.markNotified(due.map((t) => t.id));
    const missed = startup ? due.filter((t) => Date.parse(t.due!) < Date.now() - 2 * 60_000) : [];
    if (missed.length > 1) {
      void vscode.window
        .showInformationMessage(`${missed.length} reminders came due while VS Code was closed.`, 'Show reminders')
        .then((pick) => pick && vscode.commands.executeCommand(`${RemindersView.id}.focus`));
    }
    for (const t of due) if (!(missed.length > 1 && missed.includes(t))) void notify(t.id);
  };
  tickReminders(true);
  const reminderTimer = setInterval(() => tickReminders(false), 30_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(reminderTimer) });

  const handleWorkspace = async (r: WorkspaceRequest, from?: Port): Promise<unknown> => {
    switch (r.action) {
      case 'browse': {
        const picked = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          openLabel: 'Choose Repository',
          defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
        });
        return picked?.[0]?.fsPath;
      }
      case 'addProject':
        await addProject(expandHomePath(r.folder), r.agent, r.finishMode);
        return;
      case 'removeProject':
        return vscode.commands.executeCommand('metaharness.removeProject', r.projectId);
      case 'newRun': {
        // The page opens the new task itself (in its own Chat pane, or via openRun from the side bar).
        const run = await sup.createRun({ projectId: r.projectId, agent: r.agent, title: r.title, prompt: r.prompt });
        return run.runId;
      }
      case 'openRun':
        panels.open(r.runId, from?.kind === 'sidebar' ? 'sidebar' : undefined);
        return;
      case 'runCommand':
        return vscode.commands.executeCommand(`metaharness.${r.command}`, r.runId);
      case 'openContext':
        return vscode.commands.executeCommand('metaharness.openContext', r.projectId);
      case 'stopAll':
        return vscode.commands.executeCommand('metaharness.stopAll');
      case 'togglePause':
        sup.setPaused(!sup.paused);
        return;
      case 'refreshAgents':
        await detectAgents();
        return;
      case 'takeOver':
        return vscode.commands.executeCommand('workbench.action.reloadWindow');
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
  reg('metaharness.addProject', async () => {
    if (sup.readOnly) throw new Error('Add projects from the window that is running your agents.');
    const folder = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      openLabel: 'Add Project',
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    });
    if (!folder?.[0]) return;
    const agent = await pickAgent('claude');
    if (!agent) return;
    const finish = await vscode.window.showQuickPick(
      [
        { label: 'Review & merge here', description: 'You check the diff, then merge', mode: 'local' as FinishMode },
        { label: 'Open a pull request', description: 'Cleaned up after it merges', mode: 'pr' as FinishMode },
      ],
      { placeHolder: 'When a task is finished' },
    );
    if (!finish) return;
    const project = await addProject(folder[0].fsPath, agent, finish.mode);
    void vscode.window.showInformationMessage(`Added ${project.name}.`);
  });

  reg('metaharness.removeProject', async (arg) => {
    const p = await pickProject(arg);
    if (!p) return;
    if (sup.readOnly) throw new Error('Remove projects from the window that owns the supervisor.');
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
    if (r) sup.interrupt(r.runId);
  });
  reg('metaharness.resumeRun', async (arg) => {
    const r = await pickRun(arg);
    if (r) sup.resume(r.runId);
  });
  reg('metaharness.cancelRun', async (arg) => {
    const r = await pickRun(arg);
    if (!r) return;
    const ok = await vscode.window.showWarningMessage(`Cancel "${r.title}"? It cannot be resumed afterwards.`, { modal: true }, 'Cancel Run');
    if (ok) sup.cancel(r.runId);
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
    if (ok) sup.markDone(r.runId);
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
    if (ok) sup.stopAll();
  });
  reg('metaharness.togglePause', () => sup.setPaused(!sup.paused));
  reg('metaharness.refresh', async () => {
    registry.reload();
    state.reload();
    await detectAgents();
  });
  reg('metaharness.focus', () => tabs.open());
  reg('metaharness.open', () => tabs.open());
  reg('metaharness.openNewTab', () => tabs.create());
  reg('metaharness.openSidebar', () => vscode.commands.executeCommand(`${WorkspaceView.id}.focus`));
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

  ctx.subscriptions.push(status, out, {
    dispose: () => {
      sup.shutdown();
      lock.release();
    },
  });
}

function expandHomePath(p: string): string {
  return p.replace(/^~(?=$|[\\/])/, process.env.HOME ?? process.env.USERPROFILE ?? '~');
}

export function deactivate(): void {
  /* cleanup runs through ctx.subscriptions */
}
