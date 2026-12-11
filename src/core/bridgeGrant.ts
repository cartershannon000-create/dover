import { randomBytes, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ensureDir } from './fsutil';
import { HarnessPaths } from './paths';

// Scoped stdio bridges (D36). Cursor reads MCP servers only from a .cursor/mcp.json in the folder
// it runs in, a file the agent itself can read and edit. So that file holds no token and no URL:
// just the bridge command and a selector ("cos" or "run:<id>"). The proof that this launch may use
// that selector is a grant: a random value the harness puts in the CLI's own environment (Cursor
// interpolates `${env:MH_BRIDGE_GRANT}` into the bridge's env) and in a 0600 file per selector.
// The bridge refuses unless the two match, so a task that edits its config to say "cos" gets
// nothing: it holds its own run's grant, not the Chief of Staff's.

/** Environment variable that carries a grant from the harness, through Cursor, to the bridge. */
export const GRANT_ENV = 'MH_BRIDGE_GRANT';

export type BridgeScope = { kind: 'cos' } | { kind: 'run'; runId: string };

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** "cos" | "run:<runId>". Anything else (a path, an odd run id) is refused. */
export function parseScope(text: string | undefined): BridgeScope | undefined {
  if (text === 'cos') return { kind: 'cos' };
  const m = /^run:(.+)$/.exec(text ?? '');
  return m && RUN_ID.test(m[1]) ? { kind: 'run', runId: m[1] } : undefined;
}

export function scopeText(scope: BridgeScope): string {
  return scope.kind === 'cos' ? 'cos' : `run:${scope.runId}`;
}

export function grantFile(paths: HarnessPaths, scope: BridgeScope): string {
  return path.join(paths.tmpDir, 'bridge', scope.kind === 'cos' ? 'cos.grant' : `run-${scope.runId}.grant`);
}

/** The MCP config (URL + token, 0600) the bridge forwards to: the CoS's, or the run's own endpoint. */
export function scopeConfigFile(paths: HarnessPaths, scope: BridgeScope): string {
  return scope.kind === 'cos' ? path.join(paths.cosDir, 'mcp.json') : path.join(paths.tmpDir, 'approvals', `${scope.runId}.json`);
}

/** A fresh grant for one launch. Replaces any earlier one for the same selector; `release` removes it. */
export function issueGrant(paths: HarnessPaths, scope: BridgeScope): { env: string; value: string; release: () => void } {
  const value = randomBytes(24).toString('base64url');
  const file = grantFile(paths, scope);
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, value, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows: the home folder's ACL applies */
  }
  return {
    env: GRANT_ENV,
    value,
    release: () => {
      try {
        // Only our own: a later launch for the same selector may have replaced it.
        if (fs.readFileSync(file, 'utf8') === value) fs.unlinkSync(file);
      } catch {
        /* already gone */
      }
    },
  };
}

/** Does `value` match the selector's current grant? Missing grant or value → no. */
export function checkGrant(paths: HarnessPaths, scope: BridgeScope, value: string | undefined): boolean {
  if (!value) return false;
  let expected: string;
  try {
    expected = fs.readFileSync(grantFile(paths, scope), 'utf8');
  } catch {
    return false;
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(value);
  return a.length === b.length && timingSafeEqual(a, b);
}
