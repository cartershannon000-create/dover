import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { CursorAdapter } from '../src/adapters/cursor';
import { ALLOW_TOOLS, installCursorMcp, recoverCursorMcp } from '../src/adapters/cursorMcp';
import type { ScopedBridge, StartOpts } from '../src/adapters/types';
import type { HarnessEventBody } from '../src/core/types';
import { makeRepo, tmpDir } from './helpers';

// The per-run .cursor/mcp.json (WP-28, D36). Cursor's side of it (approval by name, ${env:}
// interpolation, the approval covering the entry) is recorded in fixtures/cursor-mcp-bridge.capture.json;
// here a fake cursor-agent stands in, recording what it was asked to do.

const posix = process.platform !== 'win32';

/** A fake cursor-agent: logs each call (args, cwd, grant, the mcp.json it saw), streams a tiny turn for -p. */
function fakeCursor(opts: { enableExit?: number; sleepMs?: number } = {}): { bin: string; calls: () => { args: string[]; cwd: string; grant?: string; mcp?: string; cli?: string }[] } {
  const dir = tmpDir('mh-fakecursor-');
  const log = path.join(dir, 'calls.jsonl');
  const bin = path.join(dir, 'cursor-agent');
  fs.writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('fs'), path = require('path');
const read = (f) => { try { return fs.readFileSync(path.join(process.cwd(), '.cursor', f), 'utf8'); } catch { return undefined; } };
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), grant: process.env.MH_BRIDGE_GRANT, mcp: read('mcp.json'), cli: read('cli.json') }) + '\\n');
if (process.argv[2] === 'mcp') process.exit(${opts.enableExit ?? 0});
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 'S1', model: 'Auto' });
setTimeout(() => {
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, usage: { inputTokens: 1, outputTokens: 1 } });
}, ${opts.sleepMs ?? 0});
`,
  );
  fs.chmodSync(bin, 0o755);
  return { bin, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

function bridge(stateDir = tmpDir('mh-cursorstate-')): ScopedBridge & { released: string[] } {
  const released: string[] = [];
  let n = 0;
  return {
    command: '/opt/node',
    args: ['/opt/mh/mcp-bridge.js', '--home', '/home/u/MetaHarness', '--scope', 'run:R1'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    grant: () => {
      const value = `grant-${++n}`;
      return { env: 'MH_BRIDGE_GRANT', value, release: () => released.push(value) };
    },
    stateDir,
    released,
  };
}

const read = (dir: string, f: string) => fs.readFileSync(path.join(dir, '.cursor', f), 'utf8');
const exists = (dir: string, f = '') => fs.existsSync(path.join(dir, '.cursor', f));
const gitStatus = (dir: string) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir }).toString();

describe.runIf(posix)('per-run .cursor/mcp.json', { timeout: 30_000 }, () => {
  it('writes only the bridge command, a selector and an env placeholder; approves the server by name; removes it all after', async () => {
    const repo = makeRepo();
    const fake = fakeCursor();
    const b = bridge();
    const inst = await installCursorMcp(repo, b, { bin: fake.bin, allowTools: false });

    const cfg = JSON.parse(read(repo, 'mcp.json'));
    expect(cfg).toEqual({
      mcpServers: {
        metaharness: {
          command: '/opt/node',
          args: ['/opt/mh/mcp-bridge.js', '--home', '/home/u/MetaHarness', '--scope', 'run:R1'],
          env: { ELECTRON_RUN_AS_NODE: '1', MH_BRIDGE_GRANT: '${env:MH_BRIDGE_GRANT}' },
        },
      },
    });
    expect(read(repo, 'mcp.json')).not.toContain('grant-1'); // the secret lives only in the environment
    expect(inst.env).toEqual({ MH_BRIDGE_GRANT: 'grant-1' });
    expect(fake.calls()).toEqual([expect.objectContaining({ args: ['mcp', 'enable', 'metaharness'], grant: 'grant-1' })]);
    expect(fake.calls()[0].args).not.toContain('--approve-mcps');
    expect(exists(repo, 'cli.json')).toBe(false); // --force runs need no allow list
    expect(gitStatus(repo)).toBe(''); // excluded from git while it's there

    inst.cleanup();
    expect(exists(repo)).toBe(false);
    expect(b.released).toEqual(['grant-1']);
    expect(gitStatus(repo)).toBe('');
    expect(fs.readdirSync(b.stateDir)).toEqual([]);
  });

  it('merges into a .cursor/mcp.json the folder already has, and puts it back byte for byte', async () => {
    const repo = makeRepo();
    const original = '{\n  "mcpServers": { "theirs": { "command": "x" }, "metaharness": { "url": "http://theirs" } }\n}\n';
    fs.mkdirSync(path.join(repo, '.cursor'));
    fs.writeFileSync(path.join(repo, '.cursor', 'mcp.json'), original);
    fs.writeFileSync(path.join(repo, '.cursor', 'rules.md'), 'rules\n');
    const inst = await installCursorMcp(repo, bridge(), { bin: fakeCursor().bin, allowTools: false });
    const merged = JSON.parse(read(repo, 'mcp.json'));
    expect(Object.keys(merged.mcpServers)).toEqual(['theirs', 'metaharness']);
    expect(merged.mcpServers.metaharness.command).toBe('/opt/node');
    inst.cleanup();
    expect(read(repo, 'mcp.json')).toBe(original);
    expect(read(repo, 'rules.md')).toBe('rules\n');
  });

  it("keeps the agent's own edits made during the run, taking out only its entry", async () => {
    const dir = tmpDir(); // not a git repo, like the Chief of Staff's folder
    const inst = await installCursorMcp(dir, bridge(), { bin: fakeCursor().bin, allowTools: false });
    const cfg = JSON.parse(read(dir, 'mcp.json'));
    cfg.mcpServers.added = { command: 'y' };
    fs.writeFileSync(path.join(dir, '.cursor', 'mcp.json'), JSON.stringify(cfg));
    inst.cleanup();
    expect(JSON.parse(read(dir, 'mcp.json'))).toEqual({ mcpServers: { added: { command: 'y' } } });
  });

  it('refuses to touch a tracked .cursor/mcp.json: the run goes ahead without the tools and says why', async () => {
    const repo = makeRepo();
    fs.mkdirSync(path.join(repo, '.cursor'));
    fs.writeFileSync(path.join(repo, '.cursor', 'mcp.json'), '{"mcpServers":{}}\n');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'x', '--allow-empty'], { cwd: repo });
    execFileSync('git', ['add', '.cursor/mcp.json'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'cursor'], { cwd: repo });
    const fake = fakeCursor();
    const b = bridge();
    const inst = await installCursorMcp(repo, b, { bin: fake.bin, allowTools: true });
    expect(inst.env).toEqual({});
    expect(inst.notes[0]).toMatch(/tracks \.cursor\/mcp\.json/);
    expect(read(repo, 'mcp.json')).toBe('{"mcpServers":{}}\n');
    expect(fs.existsSync(path.join(path.dirname(fake.bin), 'calls.jsonl'))).toBe(false); // nothing approved
    inst.cleanup();
    expect(b.released).toEqual([]);
  });

  it('leaves a broken .cursor/mcp.json alone', async () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, '.cursor'));
    fs.writeFileSync(path.join(dir, '.cursor', 'mcp.json'), '{ not json');
    const inst = await installCursorMcp(dir, bridge(), { bin: fakeCursor().bin, allowTools: false });
    expect(inst.notes[0]).toMatch(/isn't valid JSON/);
    expect(read(dir, 'mcp.json')).toBe('{ not json');
  });

  it('without --force, allows just its own tools in .cursor/cli.json (merged), and restores it', async () => {
    const repo = makeRepo();
    const inst = await installCursorMcp(repo, bridge(), { bin: fakeCursor().bin, allowTools: true });
    expect(JSON.parse(read(repo, 'cli.json'))).toEqual({ permissions: { allow: [ALLOW_TOOLS], deny: [] } });
    expect(gitStatus(repo)).toBe('');
    inst.cleanup();
    expect(exists(repo)).toBe(false);

    const own = '{"permissions":{"allow":["Shell(ls)"]},"editor":{"vimMode":true}}';
    fs.mkdirSync(path.join(repo, '.cursor'));
    fs.writeFileSync(path.join(repo, '.cursor', 'cli.json'), own);
    const again = await installCursorMcp(repo, bridge(), { bin: fakeCursor().bin, allowTools: true });
    // Cursor rejects a cli.json without both lists, so deny is filled in.
    expect(JSON.parse(read(repo, 'cli.json'))).toEqual({ permissions: { allow: ['Shell(ls)', ALLOW_TOOLS], deny: [] }, editor: { vimMode: true } });
    again.cleanup();
    expect(read(repo, 'cli.json')).toBe(own);
  });

  it('undoes what a crashed run left before the next one, and on demand for every folder', async () => {
    const dir = tmpDir();
    const original = '{"mcpServers":{"theirs":{"command":"x"}}}';
    fs.mkdirSync(path.join(dir, '.cursor'));
    fs.writeFileSync(path.join(dir, '.cursor', 'mcp.json'), original);
    const b = bridge();
    await installCursorMcp(dir, b, { bin: fakeCursor().bin, allowTools: false }); // never cleaned up: a crash
    expect(read(dir, 'mcp.json')).not.toBe(original);

    const next = await installCursorMcp(dir, b, { bin: fakeCursor().bin, allowTools: false });
    next.cleanup();
    expect(read(dir, 'mcp.json')).toBe(original); // not the crashed run's merged file

    await installCursorMcp(dir, b, { bin: fakeCursor().bin, allowTools: false }); // crash again
    recoverCursorMcp(b.stateDir); // the daemon starting up
    expect(read(dir, 'mcp.json')).toBe(original);
    expect(fs.readdirSync(b.stateDir)).toEqual([]);
  });

  it("says so when Cursor won't approve the server", async () => {
    const inst = await installCursorMcp(tmpDir(), bridge(), { bin: fakeCursor({ enableExit: 1 }).bin, allowTools: false });
    expect(inst.notes[0]).toMatch(/didn't accept the Meta-Harness tools/);
    inst.cleanup();
  });
});

describe.runIf(posix)('Cursor adapter with a scoped bridge', { timeout: 30_000 }, () => {
  const opts = (cwd: string, scopedBridge: ScopedBridge, more: Partial<StartOpts> = {}): StartOpts => ({ cwd, prompt: 'hi', permissionProfile: 'auto', tmpDir: tmpDir(), scopedBridge, ...more });
  const drain = async (events: AsyncIterable<HarnessEventBody>) => {
    const out: HarnessEventBody[] = [];
    for await (const e of events) out.push(e);
    return out;
  };

  it('sets the folder up, gives the turn its grant, and cleans up when the turn ends', async () => {
    const repo = makeRepo();
    const fake = fakeCursor();
    const b = bridge();
    const evs = await drain(new CursorAdapter(() => ({ path: fake.bin })).start(opts(repo, b)).events);
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'done' });
    const [enable, turn] = fake.calls();
    expect(enable.args).toEqual(['mcp', 'enable', 'metaharness']);
    expect(turn.args).toContain('-p');
    expect(turn.grant).toBe(enable.grant); // the grant the approval was made with
    expect(JSON.parse(turn.mcp!).mcpServers.metaharness).toBeTruthy();
    expect(turn.cli).toBeUndefined(); // "auto" passes --force
    expect(exists(repo)).toBe(false);
    expect(b.released).toEqual(['grant-1']);
  });

  it('"ask" runs get the allow list; killed mid-turn it still cleans up', async () => {
    const repo = makeRepo();
    const fake = fakeCursor({ sleepMs: 20_000 });
    const b = bridge();
    const run = new CursorAdapter(() => ({ path: fake.bin })).start(opts(repo, b, { permissionProfile: 'ask' }));
    const done = drain(run.events);
    for (let i = 0; i < 200 && !(fs.existsSync(path.join(path.dirname(fake.bin), 'calls.jsonl')) && fake.calls().length === 2); i++) await new Promise((r) => setTimeout(r, 25));
    expect(fake.calls()[1].cli).toContain(ALLOW_TOOLS);
    run.kill();
    const evs = await done;
    expect(evs.at(-1)).toEqual({ t: 'turn_end', reason: 'interrupted' });
    expect(exists(repo)).toBe(false);
    expect(b.released).toEqual(['grant-1']);
  });

  it('no tools for the summarizer, and nothing written', async () => {
    const dir = tmpDir();
    const fake = fakeCursor();
    await drain(new CursorAdapter(() => ({ path: fake.bin })).start(opts(dir, bridge(), { toolless: true })).events);
    expect(fake.calls().map((c) => c.args[0])).toEqual(['-p']);
    expect(exists(dir)).toBe(false);
  });
});
