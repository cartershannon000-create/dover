import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { AgentKind, FinishMode, PermissionProfile, Project, RunRecord } from '../core/types';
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
  /** Your main agent (metaharness.defaultAgent). */
  isDefault?: boolean;
  /** Model used when a task doesn't pick one ('' = the CLI's own default). */
  defaultModel?: string;
  /** Models offered in the task form; any other name can be typed. */
  models?: { id: string; label: string }[];
}

/** Models the task form offers per agent (CLI aliases); "Other…" takes any name. */
export const KNOWN_MODELS: Record<AgentKind, { id: string; label: string }[]> = {
  claude: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' },
  ],
  codex: [],
  cursor: [],
  copilot: [],
};

export interface WorkspaceSnapshot {
  /** Ordered: being worked on, then waiting on you, then the rest (projectOrder.ts). */
  projects: (Project & {
    runs: RunRecord[];
    /** What each working run is doing right now, in words ("Read session.ts"), by run id. */
    activity?: Record<string, string>;
    /** What the Chief of Staff is doing in this project right now. */
    cosDoing?: string;
  })[];
  /** null while the CLIs are being detected. */
  agents: AgentInfo[] | null;
  paused: boolean;
  readOnly: boolean;
  /** Read-only window whose owner has gone away: it can take control by reloading. */
  canTakeOver: boolean;
  /** The Chief of Staff: whether it's answering, and how many tasks it has started that are still open. */
  cos?: { status: 'idle' | 'running'; dispatched: number };
  /** Set (to Date.now()) when the Add Project command asks the panes to open their inline form. */
  addProjectAsk?: number;
}

export type WorkspaceRequest =
  | { action: 'browse' }
  | { action: 'addProject'; folder: string; agent: AgentKind; finishMode: FinishMode }
  | { action: 'removeProject'; projectId: string }
  | { action: 'newRun'; projectId: string; title: string; prompt: string; agent: AgentKind; model?: string }
  | { action: 'openRun'; runId: string }
  /** Show the project's overview (summary, notes, open tasks) in the Chat area. */
  | { action: 'openProject'; projectId: string }
  | { action: 'openCos' }
  /** auto: agents run freely in their worktree; ask: each tool use waits for your OK (spec §4.6). */
  | { action: 'setPermission'; projectId: string; profile: PermissionProfile }
  | { action: 'runCommand'; command: RunCommand; runId: string }
  | { action: 'openContext'; projectId: string }
  | { action: 'stopAll' }
  | { action: 'togglePause' }
  | { action: 'refreshAgents' }
  /** Make this your main agent, and optionally set its default model. */
  | { action: 'setDefaultAgent'; agent: AgentKind; model?: string }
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
