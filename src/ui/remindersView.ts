import * as vscode from 'vscode';
import type { Todo, TodoPatch } from '../core/todos';
import type { Schedule, ScheduleInput, SchedulePatch } from '../core/schedules';
import type { AgentKind, RunStatus } from '../core/types';
import type { StateHub } from './hub';
import { html } from './workspaceView';

// Reminders section of the Meta-Harness side bar: local to-dos and timed reminders
// (spec §3.3, §4.13). Calendars come later (M6).

export interface ScheduleView extends Schedule {
  /** Plain words for the cron ("Weekdays at 9:00"). */
  when: string;
  /** Next time it fires (enabled schedules only). */
  next?: string;
  lastRunStatus?: RunStatus;
}

export interface RemindersSnapshot {
  todos: (Todo & { runStatus?: RunStatus; packetId?: string; /** The packet of the run whose agent added it (by: run:<id>). */ byPacket?: string })[];
  projects: { id: string; name: string; agent?: AgentKind }[];
  schedules: ScheduleView[];
  readOnly: boolean;
  /** When the day's summaries are written, HH:MM. */
  dailyTime?: string;
}

export type RemindersRequest =
  | { action: 'add'; text: string; projectId?: string; due?: string; kind?: 'focus'; end?: string }
  | { action: 'update'; id: string; patch: TodoPatch }
  | { action: 'remove'; id: string }
  /** Hand the to-do to the Chief of Staff, which plans it and dispatches it (spec §4.12). */
  | { action: 'start'; id: string }
  /** Skip the Chief of Staff: start the to-do as a task for its project's default agent. */
  | { action: 'startDirect'; id: string }
  | { action: 'openRun'; runId: string }
  | { action: 'addSchedule'; schedule: ScheduleInput }
  | { action: 'updateSchedule'; id: string; patch: SchedulePatch }
  | { action: 'removeSchedule'; id: string }
  /** Start the schedule's task now, outside its times. */
  | { action: 'runSchedule'; id: string }
  /** Write today's summaries now (Close Day, D15). */
  | { action: 'closeDay' };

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
