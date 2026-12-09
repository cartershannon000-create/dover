// stdio → HTTP bridge for CLIs that only speak stdio MCP (spec §4.7, V5). Run as
//   node mcp-bridge.js --config <home>/cos/mcp.json
// It reads newline-delimited JSON-RPC on stdin, posts each message to the Meta-Harness MCP
// server, and writes the replies to stdout. The config is re-read for every message, so the
// bridge keeps working after the background process restarts with a new port and token.

import * as fs from 'fs';
import * as readline from 'readline';

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const configFile = arg('--config');
if (!configFile) {
  process.stderr.write('usage: mcp-bridge --config <MetaHarness home>/cos/mcp.json\n');
  process.exit(2);
}

function target(): { url: string; auth: string } {
  const cfg = JSON.parse(fs.readFileSync(configFile!, 'utf8'));
  const s = cfg.mcpServers?.metaharness;
  return { url: s.url, auth: s.headers?.Authorization ?? '' };
}

async function forward(line: string): Promise<void> {
  let msg: { id?: unknown };
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  try {
    const { url, auth } = target();
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: auth }, body: line });
    if (res.status === 202) return;
    const text = await res.text();
    if (text) process.stdout.write(text.trim() + '\n');
  } catch (err) {
    if (msg.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `Meta-Harness isn't reachable: ${(err as Error).message}` } }) + '\n');
    }
  }
}

const rl = readline.createInterface({ input: process.stdin });
let chain = Promise.resolve();
rl.on('line', (line) => {
  if (line.trim()) chain = chain.then(() => forward(line));
});
rl.on('close', () => void chain.then(() => process.exit(0)));
