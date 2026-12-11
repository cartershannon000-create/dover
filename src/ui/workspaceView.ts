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
export const KNOWN_MODELS: Record<AgentKind, { id: string; label: string; cheapest?: boolean }[]> = {
  claude: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku', cheapest: true },
  ],
  codex: [],
  cursor: [],
  copilot: [],
};

/** The agent's cheapest known model ('' when none is known: the CLI's default). */
export const cheapestModel = (agent: AgentKind): string => KNOWN_MODELS[agent].find((m) => m.cheapest)?.id ?? '';

/** What the Settings view shows (D32). Values as stored; '' = the default described beside it. */
export interface SettingsView {
  theme: Appearance['theme'];
  size: Appearance['size'];
  cosName: string;
  /** '' = your main agent. */
  cosAgent: AgentKind | '';
  /** '' = the cheapest model of the Chief of Staff's agent. */
  cosModel: string;
  /** Whether it acts on its tasks' updates by itself (D35). */
  actOnUpdates: 'off' | 'important' | 'all';
  /** What the defaults resolve to now. */
  resolved: { cosAgent: AgentKind; cosModel: string };
  speakReplies: boolean;
  voice: string;
}

export type SettingKey = 'theme' | 'size' | 'cos.name' | 'cos.agent' | 'cos.model' | 'cos.actOnUpdates' | 'voice.speakReplies' | 'voice.voice';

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
  settings?: SettingsView;
  /** <home>/Projects, which links every project for the Explorer (D33); open = this window shows it. */
  projectsFolder?: { path: string; open: boolean };
  /** Set (to Date.now()) when the Settings command asks the Workspace to show Settings. */
  settingsAsk?: number;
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
  | { action: 'takeOver' }
  | { action: 'setSetting'; key: SettingKey; value: string | boolean }
  | { action: 'openProjectsFolder' }
  | { action: 'revealProject'; projectId: string }
  | { action: 'openSettings' };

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

/** Theme, size, the Chief of Staff's name and voice, from settings (D32). */
export interface Appearance {
  theme: 'neutral' | 'blue' | 'green' | 'night';
  size: 'small' | 'medium' | 'large';
  cosName: string;
  /** Read the Chief of Staff's replies aloud (voice.speakReplies). */
  speak: boolean;
  /** The system voice to read them with ('' = default). */
  voice: string;
}
export function appearance(): Appearance {
  const c = vscode.workspace.getConfiguration('metaharness');
  return {
    theme: (c.get<string>('theme') || 'neutral') as Appearance['theme'],
    size: (c.get<string>('size') || 'small') as Appearance['size'],
    cosName: c.get<string>('cos.name')?.trim() || 'Chief of Staff',
    speak: !!c.get<boolean>('voice.speakReplies'),
    voice: c.get<string>('voice.voice') ?? '',
  };
}

/** Every page drawn with html(), so a settings change can reach them all at once. */
const pages = new Set<vscode.Webview>();
export function broadcastAppearance(): void {
  const mhAppearance = appearance();
  for (const w of pages) {
    try {
      w.postMessage({ mhAppearance }).then(undefined, () => pages.delete(w));
    } catch {
      pages.delete(w); // disposed
    }
  }
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function html(webview: vscode.Webview, script: vscode.Uri, surface = 'view'): string {
  const nonce = randomBytes(16).toString('base64');
  pages.add(webview);
  const a = appearance();
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body data-surface="${surface}" data-theme="${a.theme}" data-size="${a.size}" data-cos-name="${attr(a.cosName)}" data-speak="${a.speak ? '1' : ''}" data-voice="${attr(a.voice)}">
<div class="field" aria-hidden="true"></div>
<div id="root"></div>
<script nonce="${nonce}" src="${webview.asWebviewUri(script.with({ query: `v=${Date.now()}` }))}"></script>
</body>
</html>`;
}
