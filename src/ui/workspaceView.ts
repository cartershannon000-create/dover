import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { AgentKind, FinishMode, Project, RunRecord } from '../core/types';
import type { RunCommand } from './chatPanel';
import type { StateHub } from './hub';

// Left pane (spec §3.1), drawn as a webview so it can carry the Meta-Harness look and inline
// forms instead of a chain of quick-pick pop-ups.

export interface AgentInfo {
  kind: AgentKind;
  label: string;
  installed: boolean;
  version?: string;
  loggedIn?: boolean;
  /** Adapter verified end to end; unverified agents can't be dispatched yet (M2). */
  verified: boolean;
  note?: string;
}

export interface WorkspaceSnapshot {
  projects: (Project & { runs: RunRecord[] })[];
  /** null while the CLIs are being detected. */
  agents: AgentInfo[] | null;
  paused: boolean;
  readOnly: boolean;
  /** Read-only window whose owner has gone away: it can take control by reloading. */
  canTakeOver: boolean;
}

export type WorkspaceRequest =
  | { action: 'browse' }
  | { action: 'addProject'; folder: string; agent: AgentKind; finishMode: FinishMode }
  | { action: 'removeProject'; projectId: string }
  | { action: 'newRun'; projectId: string; title: string; prompt: string; agent: AgentKind }
  | { action: 'openRun'; runId: string }
  | { action: 'runCommand'; command: RunCommand; runId: string }
  | { action: 'openContext'; projectId: string }
  | { action: 'stopAll' }
  | { action: 'togglePause' }
  | { action: 'refreshAgents' }
  | { action: 'takeOver' };

export type ToWorkspace = { type: 'state'; state: WorkspaceSnapshot } | { type: 'res'; id: number; ok: boolean; value?: unknown; error?: string };

/** The side-bar Workspace section; the state and requests live in the shared hub. */
export class WorkspaceView implements vscode.WebviewViewProvider {
  static readonly id = 'metaharness.workspace';
  private view?: vscode.WebviewView;
  private badge?: vscode.ViewBadge;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly hub: StateHub<WorkspaceRequest>,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')] };
    view.webview.html = this.page(view.webview);
    view.badge = this.badge;
    const conn = this.hub.attach({ kind: 'sidebar', post: (m) => void view.webview.postMessage(m) });
    view.webview.onDidReceiveMessage((m) => conn.receive(m));
    view.onDidDispose(() => (conn.dispose(), (this.view = undefined)));
  }

  /** Re-load the page (live reload when the bundle is rebuilt); it asks for state again on start. */
  reload(): void {
    if (this.view) this.view.webview.html = this.page(this.view.webview);
  }

  setBadge(running: number): void {
    this.badge = running ? { value: running, tooltip: `${running} agent${running === 1 ? '' : 's'} working` } : undefined;
    if (this.view) this.view.badge = this.badge;
  }

  private page(webview: vscode.Webview): string {
    return html(webview, vscode.Uri.joinPath(this.extensionUri, 'dist', 'workspace.js'));
  }
}

export function html(webview: vscode.Webview, script: vscode.Uri, surface = 'view'): string {
  const nonce = randomBytes(16).toString('base64');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body data-surface="${surface}">
<div class="field" aria-hidden="true"></div>
<div id="root"></div>
<script nonce="${nonce}" src="${webview.asWebviewUri(script.with({ query: `v=${Date.now()}` }))}"></script>
</body>
</html>`;
}
