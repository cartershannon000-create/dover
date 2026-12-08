import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * Live reload for working on Meta-Harness itself. Only active when the extension runs
 * straight from its source folder (the packaged VSIX has no src/), e.g. when
 * ~/.vscode/extensions/local.metaharness-* is a link to the checkout and `npm run watch`
 * is rebuilding dist/. Panel bundles reload in place; a changed extension.js needs a
 * window reload, which is left to the user because it also restarts other extensions.
 */
export function startLiveReload(
  ctx: vscode.ExtensionContext,
  hooks: { workspace: () => void; chat: () => void; reminders: () => void; app: () => void; daemon: () => void; log: (m: string) => void },
): void {
  const root = ctx.extensionUri.fsPath;
  if (!fs.existsSync(path.join(root, 'src'))) return;
  const dist = path.join(root, 'dist');
  hooks.log(`Live reload on: watching ${dist}`);

  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let askedReload = false;
  const hash = (f: string) => {
    try {
      return createHash('sha1').update(fs.readFileSync(path.join(dist, f))).digest('hex');
    } catch {
      return '';
    }
  };
  // Bundles are rewritten together; only react to ones whose bytes changed.
  const seen = new Map(['workspace.js', 'webview.js', 'reminders.js', 'app.js', 'daemon.js', 'extension.js'].map((f) => [f, hash(f)]));

  const flush = () => {
    const files = [...pending].filter((f) => {
      const h = hash(f);
      if (!h || h === seen.get(f)) return false;
      seen.set(f, h);
      return true;
    });
    pending.clear();
    if (files.includes('workspace.js')) hooks.workspace();
    if (files.includes('webview.js')) hooks.chat();
    if (files.includes('reminders.js')) hooks.reminders();
    if (files.includes('app.js')) hooks.app();
    // The background process restarts itself once no agent is working; windows reconnect.
    if (files.includes('daemon.js')) hooks.daemon();
    if (files.includes('extension.js') && !askedReload) {
      askedReload = true;
      void vscode.window
        .showInformationMessage('Meta-Harness changed behind the scenes. Reload the window to use the new version.', 'Reload Window')
        .then((pick) => {
          askedReload = false;
          if (pick) void vscode.commands.executeCommand('workbench.action.reloadWindow');
        });
    }
    if (files.length) hooks.log(`Live reload: ${files.join(', ')}`);
  };

  try {
    const watcher = fs.watch(dist, (_event, file) => {
      if (!file || !/^(workspace|webview|reminders|app|daemon|extension)\.js$/.test(file)) return;
      pending.add(file);
      clearTimeout(timer);
      timer = setTimeout(flush, 200);
    });
    ctx.subscriptions.push({ dispose: () => (watcher.close(), clearTimeout(timer)) });
  } catch (err) {
    hooks.log(`Live reload unavailable: ${(err as Error).message}`);
  }
}
