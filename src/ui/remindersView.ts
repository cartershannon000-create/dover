import * as vscode from 'vscode';
import type { Todo, TodoPatch } from '../core/todos';
import type { RunStatus } from '../core/types';
import type { StateHub } from './hub';
import { html } from './workspaceView';

// Reminders section of the Meta-Harness side bar: local to-dos and timed reminders
// (spec §3.3, §4.13). Calendars come later (M6).

export interface RemindersSnapshot {
  todos: (Todo & { runStatus?: RunStatus })[];
  projects: { id: string; name: string }[];
  readOnly: boolean;
}

export type RemindersRequest =
  | { action: 'add'; text: string; projectId?: string; due?: string; kind?: 'focus'; end?: string }
  | { action: 'update'; id: string; patch: TodoPatch }
  | { action: 'remove'; id: string }
  /** Hand the to-do to its project's default agent as a new task. */
  | { action: 'start'; id: string }
  | { action: 'openRun'; runId: string };

export type ToReminders = { type: 'state'; state: RemindersSnapshot } | { type: 'res'; id: number; ok: boolean; value?: unknown; error?: string };

/** The side-bar Reminders section; the state and requests live in the shared hub. */
export class RemindersView implements vscode.WebviewViewProvider {
  static readonly id = 'metaharness.reminders';
  private view?: vscode.WebviewView;
  private badge?: vscode.ViewBadge;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly hub: StateHub<RemindersRequest>,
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

  reload(): void {
    if (this.view) this.view.webview.html = this.page(this.view.webview);
  }

  setBadge(overdue: number): void {
    this.badge = overdue ? { value: overdue, tooltip: `${overdue} reminder${overdue === 1 ? '' : 's'} due` } : undefined;
    if (this.view) this.view.badge = this.badge;
  }

  private page(webview: vscode.Webview): string {
    return html(webview, vscode.Uri.joinPath(this.extensionUri, 'dist', 'reminders.js'));
  }
}
