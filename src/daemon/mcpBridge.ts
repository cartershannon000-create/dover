// stdio → HTTP bridge for CLIs that only speak stdio MCP (spec §4.7, V5). Two ways to run it:
//   node mcp-bridge.js --config <home>/cos/mcp.json             (Codex: the config path is on its command line)
//   node mcp-bridge.js --home <home> --scope cos|run:<runId>     (Cursor, D36: the launch line sits in a
//        .cursor/mcp.json the agent can edit, so the selector must be backed by the grant in MH_BRIDGE_GRANT)
// It reads newline-delimited JSON-RPC on stdin, posts each message to the Meta-Harness MCP server,
// and writes the replies to stdout. The config is re-read for every message, so the bridge keeps
// working after the background process restarts with a new port and token.

import * as fs from 'fs';
import * as readline from 'readline';
import { BridgeScope, GRANT_ENV, checkGrant, parseScope, scopeConfigFile } from '../core/bridgeGrant';
import { HarnessPaths } from '../core/paths';

export interface BridgeTarget {
  /** The 0600 MCP config holding the server URL and token. */
  configFile: string;
  /** Run scope: the URL must be this run's own endpoint (never the Chief of Staff's /mcp). */
  runId?: string;
}

/** Work out where to forward from the command line, or say why not (the bridge then exits 1). */
export function resolveTarget(argv: string[], env: NodeJS.ProcessEnv): BridgeTarget | { error: string } {
  const arg = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const config = arg('--config');
  const home = arg('--home');
  const scopeArg = arg('--scope');
  if (config && !home && !scopeArg) return { configFile: config };
  if (!home || !scopeArg) return { error: 'usage: mcp-bridge --config <home>/cos/mcp.json | --home <home> --scope cos|run:<runId>' };
  const scope: BridgeScope | undefined = parseScope(scopeArg);
  if (!scope) return { error: `Meta-Harness bridge: "${scopeArg}" isn't a scope (expected cos or run:<id>).` };
  const paths = new HarnessPaths(home);
  if (!checkGrant(paths, scope, env[GRANT_ENV])) {
    return { error: `Meta-Harness bridge: this launch has no grant for "${scopeArg}". Only Meta-Harness starts this bridge, for the run it was set up for.` };
  }
  const configFile = scopeConfigFile(paths, scope);
  if (!fs.existsSync(configFile)) return { error: "Meta-Harness isn't running (no tool server config). Start VS Code with Meta-Harness, then try again." };
  return scope.kind === 'run' ? { configFile, runId: scope.runId } : { configFile };
}

function readTarget(t: BridgeTarget): { url: string; auth: string } {
  const cfg = JSON.parse(fs.readFileSync(t.configFile, 'utf8'));
  const s = cfg.mcpServers?.metaharness;
  const url = String(s?.url ?? '');
  if (t.runId !== undefined && new URL(url).pathname !== `/mcp/run/${encodeURIComponent(t.runId)}`) {
    throw new Error('the run config points somewhere other than its own endpoint');
  }
  return { url, auth: s?.headers?.Authorization ?? '' };
}

/** Methods that answer at once; tools/call may wait on the user (approve), so it has no limit. */
const QUICK_MS = 15_000;

/** Forward one JSON-RPC line; the reply (if any) as a line for stdout. */
export async function forward(target: BridgeTarget, line: string): Promise<string | undefined> {
  let msg: { id?: unknown; method?: unknown };
  try {
    msg = JSON.parse(line);
  } catch {
    return undefined;
  }
  try {
    const { url, auth } = readTarget(target);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: auth },
      body: line,
      signal: msg.method === 'tools/call' ? undefined : AbortSignal.timeout(QUICK_MS),
    });
    if (res.status === 202) return undefined;
    if (res.status === 401) throw new Error('the token is out of date (Meta-Harness restarted); start the run again');
    const text = (await res.text()).trim();
    if (!res.ok) throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
    return text || undefined;
  } catch (err) {
    if (msg.id === undefined || msg.id === null) return undefined;
    const e = err as Error & { cause?: { code?: string } };
    const why = e.cause?.code === 'ECONNREFUSED' || (err as NodeJS.ErrnoException).code === 'ENOENT' ? "it isn't running" : e.message;
    return JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `Meta-Harness isn't reachable: ${why}` } });
  }
}

/** Run the bridge over the given streams. Resolves with the exit code. */
export function runBridge(argv: string[], env: NodeJS.ProcessEnv, input: NodeJS.ReadableStream, output: NodeJS.WritableStream, errors: NodeJS.WritableStream): Promise<number> {
  const target = resolveTarget(argv, env);
  if ('error' in target) {
    errors.write(target.error + '\n');
    return Promise.resolve(1);
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input });
    let chain = Promise.resolve();
    rl.on('line', (line) => {
      if (!line.trim()) return;
      chain = chain.then(async () => {
        const reply = await forward(target, line);
        if (reply) output.write(reply + '\n');
      });
    });
    rl.on('close', () => void chain.then(() => resolve(0)));
  });
}

if (require.main === module) {
  void runBridge(process.argv.slice(2), process.env, process.stdin, process.stdout, process.stderr).then((code) => {
    // Let stderr/stdout drain before exiting.
    process.stdout.write('', () => process.exit(code));
  });
}
