import * as vscode from 'vscode';
import { AdapterRegistry } from '../adapters';
import { ProjectRegistry } from '../core/registry';
import { Supervisor } from '../core/supervisor';
import { readTranscript } from '../core/transcript';
import { HarnessEvent, RunRecord } from '../core/types';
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
export type FromWebview = { type: 'ready' } | { type: 'send'; text: string } | { type: 'command'; command: RunCommand };

/** Messages the extension sends to the webview. */
export type ToWebview =
  | { type: 'init'; run: RunRecord; events: HarnessEvent[]; projectName: string; agentLabel: string; readOnly: boolean }
  | { type: 'event'; ev: HarnessEvent }
  | { type: 'run'; run: RunRecord }
  | { type: 'error'; message: string };

/** Center pane, project mode: one WebviewPanel per run (spec §3.2). */
export class ChatPanels {
  private panels = new Map<string, vscode.WebviewPanel>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly sup: Supervisor,
    private readonly registry: ProjectRegistry,
    private readonly adapters: AdapterRegistry,
  ) {
    sup.on('event', (runId: string, ev: HarnessEvent) => this.post(runId, { type: 'event', ev }));
    sup.on('change', () => {
      for (const runId of this.panels.keys()) {
        const run = sup.get(runId);
        if (run) this.post(runId, { type: 'run', run });
      }
    });
  }

  open(runId: string): void {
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
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.svg');
    panel.webview.html = this.html(panel.webview);
    this.panels.set(runId, panel);
    panel.onDidDispose(() => this.panels.delete(runId));
    panel.webview.onDidReceiveMessage(async (msg: FromWebview) => {
      try {
        await this.handle(runId, msg);
      } catch (err) {
        const message = (err as Error).message;
        this.post(runId, { type: 'error', message });
        void vscode.window.showErrorMessage(message);
      }
    });
  }

  private async handle(runId: string, msg: FromWebview): Promise<void> {
    switch (msg.type) {
      case 'ready': {
        const run = this.sup.get(runId);
        if (!run) return;
        const project = this.registry.get(run.projectId);
        this.post(runId, {
          type: 'init',
          run,
          events: project ? readTranscript(project.repoPath, runId) : [],
          projectName: project?.name ?? run.projectId,
          agentLabel: this.adapters[run.agent].label,
          readOnly: this.sup.readOnly,
        });
        return;
      }
      case 'send':
        if (msg.text.trim()) this.sup.send(runId, msg.text.trim());
        return;
      case 'command':
        // Same commands as the tree's context menu, so dialogs and confirmations are shared.
        await vscode.commands.executeCommand(`metaharness.${msg.command}`, runId);
        return;
    }
  }

  private post(runId: string, msg: ToWebview): void {
    void this.panels.get(runId)?.webview.postMessage(msg);
  }

  private html(webview: vscode.Webview): string {
    return html(webview, vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
  }
}
