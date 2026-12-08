import * as vscode from 'vscode';
import { AdapterRegistry } from '../adapters';
import { ProjectRegistry } from '../core/registry';
import type { RemoteSupervisor } from '../daemon/client';
import { readTranscript } from '../core/transcript';
import { HarnessEvent, RunRecord } from '../core/types';
import type { Port } from './hub';
import { html } from './workspaceView';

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
  /** `runId`: the task a restored Meta-Harness tab was showing. */
  | { type: 'ready'; runId?: string }
  | { type: 'send'; text: string }
  | { type: 'command'; command: RunCommand }
  /** Docked chat only: show another run, or pop the current one out into an editor tab. */
  | { type: 'select'; runId: string }
  | { type: 'popOut' };

/** One entry in the docked chat's task picker. */
export interface RunChoice {
  runId: string;
  label: string;
  status: RunRecord['status'];
}

/** Messages the extension sends to the webview. */
export type ToWebview =
  | { type: 'init'; run: RunRecord; events: HarnessEvent[]; projectName: string; agentLabel: string; readOnly: boolean }
  | { type: 'empty' }
  | { type: 'choices'; runs: RunChoice[] }
  | { type: 'event'; ev: HarnessEvent }
  | { type: 'run'; run: RunRecord }
  | { type: 'error'; message: string };

const CLOSED: RunRecord['status'][] = ['done', 'cancelled'];

interface Surface {
  port: Port;
  runId?: string;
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
    });
    registry.on('change', () => this.postChoices());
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
    if (!this.sup.get(runId)) return;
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
    this.pushSurface(target);
    target.port.reveal?.();
    this.lastActive = target;
  }
  private pendingSidebarRun?: string;

  /** Open (or reveal) a run in its own editor tab. */
  popOut(runId: string): void {
    const existing = this.panels.get(runId);
    if (existing) {
      existing.reveal();
      return;
    }
    const run = this.sup.get(runId);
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
          } else if (msg.runId && this.sup.get(msg.runId)) surface.runId = msg.runId;
          this.postChoicesTo(surface);
          return this.pushSurface(surface);
        case 'select':
          surface.runId = msg.runId;
          return this.pushSurface(surface);
        case 'popOut':
          if (surface.runId) this.popOut(surface.runId);
          return;
        default:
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
        if (msg.text.trim()) await this.sup.send(runId, msg.text.trim());
        return;
      case 'command':
        // Same commands as the command palette, so dialogs and confirmations are shared.
        await vscode.commands.executeCommand(`metaharness.${msg.command}`, runId);
        return;
    }
  }

  private pushSurface(surface: Surface): void {
    const run = surface.runId ? this.sup.get(surface.runId) : undefined;
    if (!run) {
      surface.runId = undefined;
      surface.port.post({ type: 'empty' } satisfies ToWebview);
    } else this.postInit(run.runId, (m) => surface.port.post(m));
    if (this.sidebar?.surface === surface) this.sidebar.view.description = run?.title;
  }

  private postInit(runId: string, post: (m: ToWebview) => void): void {
    const run = this.sup.get(runId);
    if (!run) return;
    const project = this.registry.get(run.projectId);
    post({
      type: 'init',
      run,
      events: project ? readTranscript(project.repoPath, runId) : [],
      projectName: project?.name ?? run.projectId,
      agentLabel: this.adapters[run.agent].label,
      readOnly: !this.sup.connected,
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
    surface.port.post({ type: 'choices', runs: this.choices(surface.runId) } satisfies ToWebview);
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
