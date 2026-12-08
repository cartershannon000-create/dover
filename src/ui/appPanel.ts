import * as vscode from 'vscode';
import type { ChatPanels, FromWebview } from './chatPanel';
import type { Connection, StateHub } from './hub';
import type { RemindersRequest } from './remindersView';
import { html, type WorkspaceRequest } from './workspaceView';

type Channel = 'workspace' | 'chat' | 'reminders' | 'app';

/**
 * Meta-Harness tabs: Workspace, Chat and Reminders together in an editor tab, like the Claude
 * Code extension's own tab. Any number can be open and placed in any editor group; each has its
 * own Chat. VS Code restores them after a reload (the page keeps its layout and task in its state).
 */
export class AppPanels implements vscode.WebviewPanelSerializer {
  static readonly viewType = 'metaharness.app';
  private panels = new Set<vscode.WebviewPanel>();
  private last?: vscode.WebviewPanel;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly hubs: { workspace: StateHub<WorkspaceRequest>; reminders: StateHub<RemindersRequest>; chat: ChatPanels },
  ) {}

  get count(): number {
    return this.panels.size;
  }

  /** Reveal the Meta-Harness tab used last, or open one. */
  open(runId?: string): void {
    if (this.last && this.panels.has(this.last)) {
      this.last.reveal();
      return;
    }
    this.create(runId);
  }

  /** Always open another tab, beside the active editor when there is one. */
  create(runId?: string): void {
    const column = vscode.window.activeTextEditor || this.panels.size ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
    const panel = vscode.window.createWebviewPanel(AppPanels.viewType, 'Meta-Harness', column, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    });
    this.attach(panel, runId);
  }

  async deserializeWebviewPanel(panel: vscode.WebviewPanel): Promise<void> {
    this.attach(panel);
  }

  /** Re-load every tab's page (live reload); each restores its layout and task from its saved state. */
  reload(): void {
    for (const p of this.panels) p.webview.html = this.page(p.webview);
  }

  private attach(panel: vscode.WebviewPanel, runId?: string): void {
    panel.iconPath = { light: vscode.Uri.joinPath(this.extensionUri, 'media', 'icon-light.svg'), dark: vscode.Uri.joinPath(this.extensionUri, 'media', 'icon-dark.svg') };
    panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')] };
    panel.webview.html = this.page(panel.webview);
    this.panels.add(panel);
    this.last = panel;

    const send = (ch: Channel) => (msg: unknown) => void panel.webview.postMessage({ ch, msg });
    const conns: Partial<Record<Channel, Connection<never>>> = {};
    conns.workspace = this.hubs.workspace.attach({ kind: 'tab', post: send('workspace') }) as Connection<never>;
    conns.reminders = this.hubs.reminders.attach({ kind: 'tab', post: send('reminders') }) as Connection<never>;
    const chat = this.hubs.chat.attach(
      {
        kind: 'tab',
        post: send('chat'),
        reveal: () => {
          panel.reveal(undefined, false);
          send('app')({ type: 'show', pane: 'chat' });
        },
      },
      runId,
    );

    panel.webview.onDidReceiveMessage((m: { ch: Channel; msg: unknown }) => {
      if (m?.ch === 'chat') chat.receive(m.msg as FromWebview);
      else if (m?.ch === 'workspace' || m?.ch === 'reminders') conns[m.ch]?.receive(m.msg as never);
    });
    panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        this.last = panel;
        chat.focus();
      }
    });
    panel.onDidDispose(() => {
      conns.workspace?.dispose();
      conns.reminders?.dispose();
      chat.dispose();
      this.panels.delete(panel);
      if (this.last === panel) this.last = [...this.panels].pop();
    });
    chat.focus();
  }

  private page(webview: vscode.Webview): string {
    return html(webview, vscode.Uri.joinPath(this.extensionUri, 'dist', 'app.js'), 'app');
  }
}
