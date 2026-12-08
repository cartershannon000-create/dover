import { execFile } from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { BranchSummary } from '../core/finish';
import { RunRecord } from '../core/types';

const SCHEME = 'metaharness-git';

/** Read-only file contents at a git ref: metaharness-git:/<path>?{"repo":…,"ref":…}. An empty ref is an empty file. */
class GitContentProvider implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const { repo, ref } = JSON.parse(uri.query) as { repo: string; ref: string };
    if (!ref) return Promise.resolve('');
    const file = uri.path.replace(/^\//, '');
    return new Promise((resolve) => {
      execFile('git', ['show', `${ref}:${file}`], { cwd: repo, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve(err ? '' : stdout));
    });
  }
}

export function registerGitContent(ctx: vscode.ExtensionContext): void {
  ctx.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, new GitContentProvider()));
}

function at(repo: string, ref: string, file: string): vscode.Uri {
  // Keep the real file name in the path so VS Code picks the right language mode.
  return vscode.Uri.from({ scheme: SCHEME, path: `/${file}`, query: JSON.stringify({ repo, ref }) });
}

/**
 * Diff Review (§4.9): every file the branch changed, from where it forked (merge-base) to the
 * branch tip, in VS Code's multi-file diff editor. Falls back to a file picker + single diffs.
 */
export async function openDiffReview(repo: string, run: RunRecord, s: BranchSummary): Promise<void> {
  if (!s.files.length) {
    void vscode.window.showInformationMessage(`${run.branch} has no changes against ${s.baseBranch}.`);
    return;
  }
  const tip = s.commits[0]?.sha ?? run.branch;
  const entries = s.files.map((f) => {
    const left = at(repo, f.status === 'A' ? '' : s.mergeBase, f.oldPath ?? f.path);
    const right = at(repo, f.status === 'D' ? '' : tip, f.path);
    return { f, label: vscode.Uri.file(path.join(repo, f.path)), left, right };
  });
  const title = `Review ${run.packetId}: ${run.title} (${s.baseBranch}…${run.branch})`;
  try {
    await vscode.commands.executeCommand(
      'vscode.changes',
      title,
      entries.map((e) => [e.label, e.left, e.right]),
    );
    return;
  } catch {
    /* older VS Code without the multi-file diff editor */
  }
  const pick = await vscode.window.showQuickPick(
    entries.map((e) => ({ label: e.f.path, description: e.f.oldPath ? `${e.f.status} from ${e.f.oldPath}` : e.f.status, e })),
    { placeHolder: title },
  );
  if (pick) await vscode.commands.executeCommand('vscode.diff', pick.e.left, pick.e.right, `${pick.e.f.path} (${s.baseBranch} ↔ ${run.branch})`);
}
