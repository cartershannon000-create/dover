import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ensureDir } from '../core/fsutil';
import { ensureExcluded, git, repoTopLevel } from '../core/git';
import { runCapture } from './process';
import { ScopedBridge } from './types';

// Giving a Cursor run the Meta-Harness tools (D36). cursor-agent has no --mcp-config flag: it reads
// MCP servers only from <folder>/.cursor/mcp.json or ~/.cursor/mcp.json. So, for one run:
//  1. write a `metaharness` entry (the bridge command + a selector; no token, no URL) into the
//     run's own folder's .cursor/mcp.json, merged into one the folder already has;
//  2. in runs without --force, allow just these tools in .cursor/cli.json (`Mcp(metaharness:*)`),
//     since Cursor rejects MCP calls that aren't allowed;
//  3. approve the server by name for that folder: `cursor-agent mcp enable metaharness`
//     (never --approve-mcps, which would approve whatever servers a cloned repo ships);
//  4. afterwards put both files back exactly as they were.
// Recorded in WP-28: Cursor skips a project server until it is approved; the approval is per
// folder and covers the server's command, args and env *after* `${env:…}` interpolation, so it is
// bound to this launch's grant and a task that edits the entry is no longer approved.

export const SERVER = 'metaharness';
export const ALLOW_TOOLS = `Mcp(${SERVER}:*)`;
const MCP_FILE = path.join('.cursor', 'mcp.json');
const CLI_FILE = path.join('.cursor', 'cli.json');
const EXCLUDE_NOTE = 'Meta-Harness: Cursor tool config written for a run (local only)';

interface FileRecord {
  rel: string;
  /** null: the file didn't exist. */
  original: string | null;
  written: string;
}

/** What to put back after a run. Kept on disk too, so a crash is undone before the folder's next run. */
export interface RestoreRecord {
  folder: string;
  createdDir: boolean;
  files: FileRecord[];
}

export interface CursorMcpInstall {
  /** Environment for cursor-agent: the grant, which Cursor passes on to the bridge. */
  env: Record<string, string>;
  /** Anything the user should know (tools withheld, approval failed), shown in the run. */
  notes: string[];
  /** Put the files back and drop the grant. Safe to call more than once. */
  cleanup(): void;
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function recordFile(stateDir: string, folder: string): string {
  return path.join(stateDir, `${createHash('sha256').update(path.resolve(folder)).digest('hex').slice(0, 16)}.json`);
}

function writePrivate(file: string, text: string): void {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, text, { mode: 0o600 });
}

/** The file as it was, keeping whatever else changed in it during the run (the agent's own edits). */
function unpatch(rel: string, current: string, original: string | null): string | undefined {
  let cur: any;
  let orig: any;
  try {
    cur = JSON.parse(current);
    orig = original === null ? {} : JSON.parse(original);
  } catch {
    return undefined;
  }
  if (rel === MCP_FILE) {
    if (!cur?.mcpServers?.[SERVER]) return undefined;
    if (orig?.mcpServers?.[SERVER]) cur.mcpServers[SERVER] = orig.mcpServers[SERVER];
    else delete cur.mcpServers[SERVER];
  } else {
    const allow: unknown[] | undefined = cur?.permissions?.allow;
    if (!Array.isArray(allow) || !allow.includes(ALLOW_TOOLS) || orig?.permissions?.allow?.includes?.(ALLOW_TOOLS)) return undefined;
    cur.permissions.allow = allow.filter((a) => a !== ALLOW_TOOLS);
  }
  return JSON.stringify(cur, null, 2) + '\n';
}

/** Put a folder's .cursor files back as they were before the run. */
export function restoreFiles(rec: RestoreRecord): void {
  for (const f of rec.files) {
    const file = path.join(rec.folder, f.rel);
    const current = readOrNull(file);
    try {
      if (current === null) {
        if (f.original !== null) fs.writeFileSync(file, f.original);
      } else if (current === f.written) {
        if (f.original === null) fs.unlinkSync(file);
        else fs.writeFileSync(file, f.original);
      } else {
        // Changed during the run: take out only what Meta-Harness added.
        const kept = unpatch(f.rel, current, f.original);
        if (kept !== undefined) fs.writeFileSync(file, kept);
      }
    } catch {
      /* best effort; the record stays for the next try */
    }
  }
  if (rec.createdDir) {
    try {
      fs.rmdirSync(path.join(rec.folder, '.cursor')); // only if empty
    } catch {
      /* not empty, or gone */
    }
  }
}

/** Undo what a crashed run left in `folder` (or in every folder, when none is given). */
export function recoverCursorMcp(stateDir: string, folder?: string): void {
  const files = folder ? [recordFile(stateDir, folder)] : (() => {
    try {
      return fs.readdirSync(stateDir).filter((f) => f.endsWith('.json')).map((f) => path.join(stateDir, f));
    } catch {
      return [];
    }
  })();
  for (const file of files) {
    const text = readOrNull(file);
    if (text === null) continue;
    try {
      restoreFiles(JSON.parse(text) as RestoreRecord);
    } catch {
      /* unreadable record: drop it */
    }
    fs.rmSync(file, { force: true });
  }
}

async function isTracked(folder: string, rel: string, inRepo: boolean): Promise<boolean> {
  if (!inRepo) return false;
  try {
    return (await git(folder, ['ls-files', '--', rel.split(path.sep).join('/')])) !== '';
  } catch {
    return false;
  }
}

/**
 * Set up `folder` so the next cursor-agent there has the Meta-Harness tools. Never throws for a
 * folder it won't change (a tracked or broken .cursor/mcp.json): the run goes ahead without the
 * tools and `notes` says why.
 */
export async function installCursorMcp(folder: string, bridge: ScopedBridge, opts: { bin: string; allowTools: boolean }): Promise<CursorMcpInstall> {
  const none = (note: string): CursorMcpInstall => ({ env: {}, notes: [note], cleanup: () => undefined });
  recoverCursorMcp(bridge.stateDir, folder);

  const top = await repoTopLevel(folder);
  if (await isTracked(folder, MCP_FILE, !!top)) {
    return none("This repo tracks .cursor/mcp.json, and Meta-Harness won't change a tracked file (the change could end up in a commit), so this run has no Meta-Harness tools.");
  }
  const mcpOriginal = readOrNull(path.join(folder, MCP_FILE));
  let mcp: any;
  try {
    mcp = mcpOriginal === null ? {} : JSON.parse(mcpOriginal);
    if (typeof mcp !== 'object' || mcp === null || Array.isArray(mcp)) throw new Error('not an object');
  } catch {
    return none(".cursor/mcp.json here isn't valid JSON; Meta-Harness left it alone, so this run has no Meta-Harness tools.");
  }

  const notes: string[] = [];
  const grant = bridge.grant();
  const entry = { command: bridge.command, args: bridge.args, env: { ...(bridge.env ?? {}), [grant.env]: `\${env:${grant.env}}` } };
  const files: FileRecord[] = [{ rel: MCP_FILE, original: mcpOriginal, written: JSON.stringify({ ...mcp, mcpServers: { ...(mcp.mcpServers ?? {}), [SERVER]: entry } }, null, 2) + '\n' }];

  if (opts.allowTools) {
    const cliOriginal = readOrNull(path.join(folder, CLI_FILE));
    let cli: any;
    try {
      cli = cliOriginal === null ? {} : JSON.parse(cliOriginal);
    } catch {
      cli = undefined;
    }
    if (await isTracked(folder, CLI_FILE, !!top)) {
      notes.push("This repo tracks .cursor/cli.json, so Meta-Harness didn't allow its tools there; Cursor may reject their calls in this run.");
    } else if (!cli || typeof cli !== 'object' || Array.isArray(cli)) {
      notes.push(".cursor/cli.json here isn't valid JSON; Meta-Harness left it alone, so Cursor may reject its tools' calls in this run.");
    } else {
      const allow: string[] = Array.isArray(cli.permissions?.allow) ? cli.permissions.allow : [];
      if (!allow.includes(ALLOW_TOOLS)) {
        // Cursor refuses a cli.json whose permissions lack either list (WP-28).
        const next = { ...cli, permissions: { ...(cli.permissions ?? {}), allow: [...allow, ALLOW_TOOLS], deny: Array.isArray(cli.permissions?.deny) ? cli.permissions.deny : [] } };
        files.push({ rel: CLI_FILE, original: cliOriginal, written: JSON.stringify(next, null, 2) + '\n' });
      }
    }
  }

  const rec: RestoreRecord = { folder: path.resolve(folder), createdDir: !fs.existsSync(path.join(folder, '.cursor')), files };
  const recFile = recordFile(bridge.stateDir, folder);
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    restoreFiles(rec);
    fs.rmSync(recFile, { force: true });
    grant.release();
  };

  try {
    writePrivate(recFile, JSON.stringify(rec, null, 2)); // first, so a crash mid-way is still undone
    for (const f of files) {
      ensureDir(path.join(folder, '.cursor'));
      fs.writeFileSync(path.join(folder, f.rel), f.written);
    }
    if (top) {
      for (const f of files) {
        const rel = path.relative(top, path.join(path.resolve(folder), f.rel)).split(path.sep).join('/');
        await ensureExcluded(top, rel, EXCLUDE_NOTE).catch(() => undefined);
      }
    }
    // Approve this one server, for this folder, as configured for this launch.
    const r = await runCapture(opts.bin, ['mcp', 'enable', SERVER], 30_000, { cwd: folder, env: { ...process.env, [grant.env]: grant.value } });
    if (r.code !== 0) {
      notes.push(`Cursor didn't accept the Meta-Harness tools (cursor-agent mcp enable: ${(r.stderr || r.stdout).trim().split(/\r?\n/)[0] || `exit ${r.code}`}).`);
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  return { env: { [grant.env]: grant.value }, notes, cleanup };
}
