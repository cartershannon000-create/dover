import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AdapterRegistry } from '../adapters';
import { ProjectRegistry } from '../core/registry';
import type { RemoteSupervisor } from '../daemon/client';
import { readTranscript } from '../core/transcript';
import { HarnessEvent, RunRecord } from '../core/types';
import type { CosState } from '../core/cos';
import { historyRun, resultPacketOf } from '../core/history';
import { repoPaths } from '../core/paths';
import { projectOverview, type ProjectOverview } from '../core/projectInfo';
import type { Port } from './hub';
import { cheapestModel, html, KNOWN_MODELS } from './workspaceView';

/** Run commands the chat header can trigger; each is a `metaharness.<name>` command taking the run id. */
export type RunCommand =
  | 'interruptRun'
  | 'resumeRun'
  | 'openTerminal'
  | 'finishRun'
  | 'reviewDiff'
  | 'mergeRun'
  | 'discardRun'
  | 'cleanupRun'
  | 'markDone'
  | 'openPr'
  | 'checkPr'
  | 'cancelRun'
  | 'revealWorktree';

/** Messages the webview sends to the extension. */
export type FromWebview =
  /** What a restored Meta-Harness tab was showing: a task, or a project overview. */
  | { type: 'ready'; runId?: string; projectId?: string; cos?: boolean }
  /** Docked: show the Chief of Staff's conversation. */
  | { type: 'showCos' }
  | { type: 'cosAction'; action: 'interrupt' | 'newSession' }
  /** The Approval Drawer's answer to a permission prompt (spec §4.6). */
  | { type: 'approve'; id: string; decision: 'once' | 'session' | 'deny'; message?: string }
  /** Open a run in its own editor tab (dispatch cards). */
  | { type: 'popOutRun'; runId: string }
  /** `model` (runs) switches the agent's model from this message on; '' = its default. */
  | { type: 'send'; text: string; model?: string }
  /** The composer's + button: pick files to mention; answered with `picked`. */
  | { type: 'pickFiles' }
  /** The Chief of Staff's model ('' = its CLI's default). */
  | { type: 'cosModel'; model: string }
  /** Voice mode on or off: read the Chief of Staff's replies aloud (voice.speakReplies, D32). */
  | { type: 'speak'; on: boolean }
  | { type: 'command'; command: RunCommand }
  /** Docked chat only: show another run, or pop the current one out into an editor tab. */
  | { type: 'select'; runId: string }
  | { type: 'popOut' }
  /** Docked: show a project's overview (summary, notes, open tasks) instead of a task. */
  | { type: 'showProject'; projectId: string }
  /** From a project overview: start a task in that project with your default agent and model. */
  | { type: 'newTask'; text: string }
  | { type: 'projectAction'; action: 'editNotes' | 'openFolder' }
  /** A finished task: open its raw transcript.jsonl or its result packet. */
  | { type: 'openFile'; which: 'transcript' | 'result' }
  /** A link in a reply: web links open in the browser, paths open in an editor. */
  | { type: 'openLink'; href: string };

/** One entry in the docked chat's task picker. */
export interface RunChoice {
  runId: string;
  label: string;
  status: RunRecord['status'];
}

/** Messages the extension sends to the webview. */
export type ToWebview =
  | { type: 'init'; run: RunRecord; events: HarnessEvent[]; projectName: string; agentLabel: string; readOnly: boolean; hasResult?: boolean; approvalsInCli?: boolean; models?: ModelChoice[] }
  /** Files chosen with the composer's +, as paths to mention (relative to the task's folder when inside it). */
  | { type: 'picked'; paths: string[] }
  | { type: 'empty' }
  | { type: 'project'; info: ProjectOverview }
  | { type: 'choices'; runs: RunChoice[]; projects: { id: string; name: string }[] }
  | { type: 'event'; ev: HarnessEvent }
  | { type: 'run'; run: RunRecord }
  | { type: 'error'; message: string }
  /** The Chief of Staff: its whole conversation today, and the runs it has dispatched. */
  | { type: 'cos'; state: CosState; agentLabel: string; runs: CosRun[]; readOnly: boolean; model?: string; models?: ModelChoice[]; /** What '' resolves to: the agent's cheapest model (D32). */ autoModel?: string }
  | { type: 'cosEvent'; ev: HarnessEvent }
  | { type: 'cosState'; state: Omit<CosState, 'events'> }
  | { type: 'cosRuns'; runs: CosRun[] };

export interface ModelChoice {
  id: string;
  label: string;
}

/** What a dispatch card shows for a run. */
export interface CosRun {
  runId: string;
  packetId: string;
  title: string;
  project: string;
  agent: string;
  status: RunRecord['status'];
  outcome?: RunRecord['outcome'];
}

const CLOSED: RunRecord['status'][] = ['done', 'cancelled'];

interface Surface {
  port: Port;
  /** Showing the Chief of Staff (then runId and projectId are unset). */
  cos?: boolean;
  runId?: string;
  /** Showing this project's overview (then runId is unset). */
  projectId?: string;
}

/**
 * Chat with one run, wherever it's shown:
 *  - docked surfaces follow whichever task you open: the side bar's Chat section and the Chat
 *    pane of every Meta-Harness tab, each with its own task and a picker;
 *  - on request (↗), an editor tab for a single run (spec §3.2 project mode).
 */
export class ChatPanels implements vscode.WebviewViewProvider {
  static readonly viewId = 'metaharness.chat';
  private panels = new Map<string, vscode.WebviewPanel>();
  private surfaces = new Set<Surface>();
  private sidebar?: { view: vscode.WebviewView; surface: Surface };
  /** Where "open this task" goes when no particular surface asked: the one used last. */
  private lastActive?: Surface;
  /** Opens a new Meta-Harness tab showing a run, when there's nowhere docked to show it. */
  openTab?: (runId: string) => void;
  /** The Chief of Staff's model setting ('' = the CLI's default). */
  cosModel?: { get(): string; set(model: string): Promise<void> };
  /** The projects folder (D33), while this window has it open: a file or project seen through its link. */
  viaLinks?: { file(f: string): string | undefined; folder(projectId: string): string | undefined };
  /** Starts a task from a project overview (default agent and model); returns the run id. */
  startTask?: (projectId: string, text: string) => Promise<string>;
  private projectTimer?: NodeJS.Timeout;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly sup: RemoteSupervisor,
    private readonly registry: ProjectRegistry,
    private readonly adapters: AdapterRegistry,
  ) {
    sup.on('event', (runId: string, ev: HarnessEvent) => this.post(runId, { type: 'event', ev }));
    sup.on('change', () => {
      const ids = new Set([...this.panels.keys(), ...[...this.surfaces].map((x) => x.runId).filter((x): x is string => !!x)]);
      for (const runId of ids) {
        const run = sup.get(runId);
        if (run) this.post(runId, { type: 'run', run });
      }
      this.postChoices();
      this.refreshProjects();
      // Every page, not only those showing the Chief of Staff: a task opened from its strip keeps the strip live (D34).
      const cosRuns = this.cosRuns();
      for (const surface of this.surfaces) surface.port.post({ type: 'cosRuns', runs: cosRuns } satisfies ToWebview);
    });
    sup.on('cos-event', (ev: HarnessEvent) => this.postCos({ type: 'cosEvent', ev }));
    sup.on('cos-state', (state: Omit<CosState, 'events'>) => this.postCos({ type: 'cosState', state }));
    registry.on('change', () => (this.postChoices(), this.refreshProjects()));
    // After (re)connecting to the background process, reload every chat from its transcript so
    // nothing said while disconnected is missing, and the "connecting" notice clears.
    sup.on('connection', () => {
      for (const surface of this.surfaces) this.pushSurface(surface);
      for (const runId of this.panels.keys()) this.postInit(runId, (m) => void this.panels.get(runId)?.webview.postMessage(m));
    });
  }

  /** The side bar's Chat section. */
  resolveWebviewView(view: vscode.WebviewView): void {
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')] };
    view.webview.html = this.html(view.webview, 'docked');
    const port: Port = { kind: 'sidebar', post: (m) => void view.webview.postMessage(m), reveal: () => view.show(true) };
    const conn = this.attach(port, this.sidebar?.surface.runId);
    this.sidebar = { view, surface: conn.surface };
    view.webview.onDidReceiveMessage((m: FromWebview) => conn.receive(m));
    view.onDidChangeVisibility(() => view.visible && conn.focus());
    view.onDidDispose(() => (conn.dispose(), (this.sidebar = undefined)));
  }

  /** Connect a docked chat (side bar or a Meta-Harness tab's Chat pane). */
  attach(port: Port, runId?: string) {
    const surface: Surface = { port, runId };
    this.surfaces.add(surface);
    return {
      surface,
      receive: (msg: FromWebview) => {
        this.lastActive = surface;
        void this.receive(surface, msg);
      },
      focus: () => (this.lastActive = surface),
      dispose: () => {
        this.surfaces.delete(surface);
        if (this.lastActive === surface) this.lastActive = undefined;
      },
    };
  }

  /**
   * Show a run: in the docked chat used last (a Meta-Harness tab or the side bar), else in a new
   * Meta-Harness tab. Used by the command palette, the finish flow and side-bar clicks.
   */
  open(runId: string, prefer?: 'sidebar'): void {
    if (!this.findRun(runId)) return;
    const target =
      prefer === 'sidebar' && this.sidebar
        ? this.sidebar.surface
        : this.lastActive && this.surfaces.has(this.lastActive)
          ? this.lastActive
          : [...this.surfaces].pop();
    if (prefer === 'sidebar' && !this.sidebar) {
      // The side bar's Chat section hasn't been opened yet: open it, then it picks this run up.
      this.pendingSidebarRun = runId;
      void vscode.commands.executeCommand(`${ChatPanels.viewId}.focus`).then(undefined, () => this.popOut(runId));
      return;
    }
    if (!target) {
      if (this.openTab) this.openTab(runId);
      else this.popOut(runId);
      return;
    }
    target.runId = runId;
    target.projectId = undefined;
    target.cos = false;
    this.pushSurface(target);
    target.port.reveal?.();
    this.lastActive = target;
  }

  /** Show a project's overview in a docked chat (the side bar's when asked from the side bar). */
  openProject(projectId: string, prefer?: 'sidebar'): void {
    if (!this.registry.get(projectId)) return;
    const target = prefer === 'sidebar' ? this.sidebar?.surface : this.lastActive && this.surfaces.has(this.lastActive) ? this.lastActive : [...this.surfaces].pop();
    if (!target) {
      if (prefer === 'sidebar') {
        this.pendingSidebarProject = projectId;
        void vscode.commands.executeCommand(`${ChatPanels.viewId}.focus`);
      }
      return;
    }
    target.projectId = projectId;
    target.runId = undefined;
    target.cos = false;
    this.pushSurface(target);
    target.port.reveal?.();
    this.lastActive = target;
  }
  /** Show the Chief of Staff in a docked chat (the one used last, or the side bar's). */
  openCos(prefer?: 'sidebar'): void {
    const target = prefer === 'sidebar' ? this.sidebar?.surface : this.lastActive && this.surfaces.has(this.lastActive) ? this.lastActive : [...this.surfaces].pop();
    if (!target) {
      this.pendingSidebarCos = true;
      void vscode.commands.executeCommand(`${ChatPanels.viewId}.focus`);
      return;
    }
    Object.assign(target, { cos: true, runId: undefined, projectId: undefined });
    this.pushSurface(target);
    target.port.reveal?.();
    this.lastActive = target;
  }
  private pendingSidebarCos = false;

  private cosRuns(): CosRun[] {
    return this.sup
      .runs()
      .filter((r) => r.createdBy === 'cos' || r.source === 'chat')
      .map((r) => ({ runId: r.runId, packetId: r.packetId, title: r.title, project: this.registry.get(r.projectId)?.name ?? r.projectId, agent: r.agent, status: r.status, outcome: r.outcome }));
  }

  private postCos(msg: ToWebview): void {
    for (const s of this.surfaces) if (s.cos) s.port.post(msg);
  }

  /** Settings changed (the Chief of Staff's agent or model): redraw every page showing it. */
  refreshCos(): void {
    for (const surface of this.surfaces) if (surface.cos) void this.pushCos(surface);
  }

  private async pushCos(surface: Surface): Promise<void> {
    try {
      const state = await this.sup.cos('state');
      const label = this.adapters[state.agent]?.label ?? state.agent;
      if (surface.cos)
        surface.port.post({ type: 'cos', state, agentLabel: label, runs: this.cosRuns(), readOnly: !this.sup.connected, model: this.cosModel?.get() ?? '', models: KNOWN_MODELS[state.agent] ?? [], autoModel: cheapestModel(state.agent) } satisfies ToWebview);
      if (this.sidebar?.surface === surface) this.sidebar.view.description = 'Chief of Staff';
    } catch (err) {
      surface.port.post({ type: 'error', message: (err as Error).message } satisfies ToWebview);
    }
  }

  private pendingSidebarProject?: string;
  private pendingSidebarRun?: string;

  /** Open (or reveal) a run in its own editor tab. */
  popOut(runId: string): void {
    const existing = this.panels.get(runId);
    if (existing) {
      existing.reveal();
      return;
    }
    const run = this.findRun(runId);
    if (!run) return;
    const panel = vscode.window.createWebviewPanel('metaharness.chat', `${run.packetId} ${run.title}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    });
    panel.iconPath = { light: vscode.Uri.joinPath(this.extensionUri, 'media', 'icon-light.svg'), dark: vscode.Uri.joinPath(this.extensionUri, 'media', 'icon-dark.svg') };
    panel.webview.html = this.html(panel.webview, 'editor');
    this.panels.set(runId, panel);
    panel.onDidDispose(() => this.panels.delete(runId));
    panel.webview.onDidReceiveMessage((msg: FromWebview) => this.receiveEditor(runId, msg));
  }

  /** Re-load the side bar's and the single-run tabs' pages (live reload). Meta-Harness tabs reload themselves. */
  reload(): void {
    for (const panel of this.panels.values()) panel.webview.html = this.html(panel.webview, 'editor');
    if (this.sidebar) this.sidebar.view.webview.html = this.html(this.sidebar.view.webview, 'docked');
  }

  private async receive(surface: Surface, msg: FromWebview): Promise<void> {
    try {
      switch (msg.type) {
        case 'ready':
          if (surface.port.kind === 'sidebar' && this.pendingSidebarRun) {
            surface.runId = this.pendingSidebarRun;
            this.pendingSidebarRun = undefined;
          } else if (surface.port.kind === 'sidebar' && this.pendingSidebarCos) {
            surface.cos = true;
            this.pendingSidebarCos = false;
          } else if (msg.cos) {
            surface.cos = true;
          } else if (surface.port.kind === 'sidebar' && this.pendingSidebarProject) {
            surface.projectId = this.pendingSidebarProject;
            this.pendingSidebarProject = undefined;
          } else if (msg.runId && this.findRun(msg.runId)) surface.runId = msg.runId;
          else if (msg.projectId && this.registry.get(msg.projectId)) surface.projectId = msg.projectId;
          this.postChoicesTo(surface);
          return this.pushSurface(surface);
        case 'select':
          surface.runId = msg.runId;
          surface.projectId = undefined;
          surface.cos = false;
          return this.pushSurface(surface);
        case 'showProject':
          surface.projectId = msg.projectId;
          surface.runId = undefined;
          surface.cos = false;
          return this.pushSurface(surface);
        case 'showCos':
          Object.assign(surface, { cos: true, runId: undefined, projectId: undefined });
          return this.pushSurface(surface);
        case 'cosAction':
          await this.sup.cos(msg.action);
          if (msg.action === 'newSession') await this.pushCos(surface);
          return;
        case 'newTask': {
          if (!surface.projectId || !this.startTask) return;
          const runId = await this.startTask(surface.projectId, msg.text);
          surface.runId = runId;
          surface.projectId = undefined;
          surface.cos = false;
          return this.pushSurface(surface);
        }
        case 'projectAction':
          if (!surface.projectId) return;
          if (msg.action === 'editNotes') await vscode.commands.executeCommand('metaharness.openContext', surface.projectId);
          else await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(this.registry.get(surface.projectId)!.repoPath));
          return;
        case 'popOut':
          if (surface.runId) this.popOut(surface.runId);
          return;
        case 'popOutRun':
          this.popOut(msg.runId);
          return;
        case 'openLink':
          return this.openLink(msg.href, surface.runId ? this.findRun(surface.runId) : undefined, surface.projectId);
        case 'pickFiles': {
          const paths = await this.pickFiles(surface.runId ? this.findRun(surface.runId) : undefined, surface.projectId);
          if (paths.length) surface.port.post({ type: 'picked', paths } satisfies ToWebview);
          return;
        }
        case 'cosModel':
          await this.cosModel?.set(msg.model);
          return this.pushCos(surface);
        case 'speak':
          await vscode.workspace.getConfiguration('metaharness').update('voice.speakReplies', msg.on, vscode.ConfigurationTarget.Global);
          return;
        default:
          if (surface.cos && msg.type === 'send') {
            if (msg.text.trim()) await this.sup.cos('send', msg.text.trim());
            return;
          }
          if (surface.runId) await this.handle(surface.runId, msg);
      }
    } catch (err) {
      const message = (err as Error).message;
      surface.port.post({ type: 'error', message } satisfies ToWebview);
      void vscode.window.showErrorMessage(message);
    }
  }

  private async receiveEditor(runId: string, msg: FromWebview): Promise<void> {
    try {
      if (msg.type === 'ready') return this.postInit(runId, (m) => void this.panels.get(runId)?.webview.postMessage(m));
      if (msg.type === 'pickFiles') {
        const paths = await this.pickFiles(this.findRun(runId));
        if (paths.length) void this.panels.get(runId)?.webview.postMessage({ type: 'picked', paths } satisfies ToWebview);
        return;
      }
      await this.handle(runId, msg);
    } catch (err) {
      const message = (err as Error).message;
      void this.panels.get(runId)?.webview.postMessage({ type: 'error', message } satisfies ToWebview);
      void vscode.window.showErrorMessage(message);
    }
  }

  private async handle(runId: string, msg: FromWebview): Promise<void> {
    switch (msg.type) {
      case 'send':
        if (msg.text.trim()) await this.sup.send(runId, msg.text.trim(), msg.model);
        return;
      case 'command':
        // Same commands as the command palette, so dialogs and confirmations are shared.
        await vscode.commands.executeCommand(`metaharness.${msg.command}`, runId);
        return;
      case 'openFile':
        return this.openFile(runId, msg.which);
      case 'openLink':
        return this.openLink(msg.href, this.findRun(runId));
      case 'approve':
        await this.sup.answerApproval(runId, msg.id, msg.decision, msg.message);
        return;
    }
  }

  private pushSurface(surface: Surface): void {
    if (surface.cos) return void this.pushCos(surface);
    if (surface.projectId) return void this.postProject(surface);
    const run = surface.runId ? this.findRun(surface.runId) : undefined;
    if (!run) {
      surface.runId = undefined;
      surface.port.post({ type: 'empty' } satisfies ToWebview);
    } else this.postInit(run.runId, (m) => surface.port.post(m));
    if (this.sidebar?.surface === surface) this.sidebar.view.description = run?.title;
  }

  private async postProject(surface: Surface): Promise<void> {
    const project = surface.projectId ? this.registry.get(surface.projectId) : undefined;
    if (!project) {
      surface.projectId = undefined;
      return this.pushSurface(surface);
    }
    const info = await projectOverview(project, this.sup.runs(project.id));
    if (surface.projectId === project.id) surface.port.post({ type: 'project', info } satisfies ToWebview);
    if (this.sidebar?.surface === surface) this.sidebar.view.description = project.name;
  }

  /** Project overviews follow their tasks and git state; debounced because git is asked each time. */
  private refreshProjects(): void {
    if (this.projectTimer) return;
    this.projectTimer = setTimeout(() => {
      this.projectTimer = undefined;
      for (const s of this.surfaces) if (s.projectId) void this.postProject(s);
    }, 400);
  }

  /**
   * Open a link from a reply. Web and mail links go to the browser; anything else is taken as a
   * file path (an optional #L12 or :12 line is dropped), relative to the task's worktree, else its
   * project. Paths that don't exist are ignored rather than guessed at.
   */
  private async openLink(href: string, run?: RunRecord, projectId?: string): Promise<void> {
    if (/^(https?|mailto):/i.test(href)) return void vscode.env.openExternal(vscode.Uri.parse(href));
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href) && !/^file:/i.test(href)) return;
    let raw = href.replace(/^file:\/\//i, '');
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // not %-encoded; use as is
    }
    raw = raw.replace(/(#L?\d+.*|:\d+(:\d+)?)$/, '');
    const project = this.registry.get(run?.projectId ?? projectId ?? '');
    const bases = [run && !run.worktreeRemoved ? run.worktree : undefined, project?.repoPath].filter((b): b is string => !!b);
    const candidates = path.isAbsolute(raw) ? [raw] : bases.map((b) => path.join(b, raw));
    const hit = candidates.find((c) => fs.existsSync(c));
    if (hit) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(this.viaLinks?.file(hit) ?? hit));
  }

  /**
   * The composer's +: an open dialog starting in the task's folder (or the project's). A file in
   * the task's worktree or its project's checkout comes back relative, since the agent works
   * from that folder; anything else stays absolute.
   */
  private async pickFiles(run?: RunRecord, projectId?: string): Promise<string[]> {
    const project = this.registry.get(run?.projectId ?? projectId ?? '');
    const linked = project ? this.viaLinks?.folder(project.id) : undefined;
    const bases = [run && !run.worktreeRemoved ? run.worktree : undefined, project?.repoPath, linked].filter((b): b is string => !!b);
    const picked = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFolders: true, openLabel: 'Add to message', defaultUri: bases[0] ? vscode.Uri.file(bases[0]) : undefined });
    return (picked ?? []).map((u) => {
      for (const b of bases) {
        const rel = path.relative(b, u.fsPath);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
      }
      return u.fsPath;
    });
  }

  /** A run the supervisor knows, or a finished one found only in a project's session folders (History). */
  private findRun(runId: string): RunRecord | undefined {
    const live = this.sup.get(runId);
    if (live) return live;
    for (const p of this.registry.list()) {
      const r = historyRun(p.repoPath, p.id, runId);
      if (r) return r;
    }
    return undefined;
  }

  private async openFile(runId: string, which: 'transcript' | 'result'): Promise<void> {
    const run = this.findRun(runId);
    const project = run && this.registry.get(run.projectId);
    if (!run || !project) return;
    const file = which === 'transcript' ? repoPaths.transcript(project.repoPath, runId) : resultPacketOf(project.repoPath, run);
    if (!file) throw new Error('This task has no result packet yet.');
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), { preview: true });
  }

  private postInit(runId: string, post: (m: ToWebview) => void): void {
    const run = this.findRun(runId);
    if (!run) return;
    const project = this.registry.get(run.projectId);
    post({
      hasResult: !!project && !!resultPacketOf(project.repoPath, run),
      approvalsInCli: project?.permissionProfile === 'ask' && !this.adapters[run.agent]?.capabilities.permissionRouting,
      type: 'init',
      run,
      events: project ? readTranscript(project.repoPath, runId) : [],
      projectName: project?.name ?? run.projectId,
      agentLabel: this.adapters[run.agent].label,
      readOnly: !this.sup.connected,
      models: KNOWN_MODELS[run.agent] ?? [],
    });
  }

  /** The picker lists open tasks, plus the one being shown even if it has finished. */
  private choices(current?: string): RunChoice[] {
    return this.sup
      .runs()
      .filter((r) => !CLOSED.includes(r.status) || r.runId === current)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((r) => ({ runId: r.runId, label: `${this.registry.get(r.projectId)?.name ?? r.projectId} · ${r.title}`, status: r.status }));
  }

  private postChoicesTo(surface: Surface): void {
    surface.port.post({
      type: 'choices',
      runs: this.choices(surface.runId),
      projects: this.registry.list().map((p) => ({ id: p.id, name: p.name })),
    } satisfies ToWebview);
  }

  private postChoices(): void {
    for (const s of this.surfaces) this.postChoicesTo(s);
  }

  private post(runId: string, msg: ToWebview): void {
    void this.panels.get(runId)?.webview.postMessage(msg);
    for (const s of this.surfaces) if (s.runId === runId) s.port.post(msg);
  }

  private html(webview: vscode.Webview, surface: 'docked' | 'editor'): string {
    return html(webview, vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'), surface);
  }
}
