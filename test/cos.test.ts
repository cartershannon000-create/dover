import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentRun, StartOpts } from '../src/adapters/types';
import { COS_INSTRUCTIONS, ChiefOfStaff } from '../src/core/cos';
import { HarnessPaths } from '../src/core/paths';
import type { AgentKind, HarnessEventBody } from '../src/core/types';
import { tmpDir, waitFor } from './helpers';

class Scripted implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Scripted';
  readonly capabilities = { mcp: true, permissionRouting: true, multiTurnStdin: false, resume: true, verified: true };
  calls: { opts: StartOpts; resumed?: string }[] = [];
  hold?: () => void;
  answer = (n: number): HarnessEventBody[] => [{ t: 'session', sessionId: `s${n}` }, { t: 'text', role: 'assistant', text: `answer ${n}` }, { t: 'turn_end', reason: 'done' }];
  async detect() {
    return { installed: true };
  }
  private run(opts: StartOpts, resumed?: string): AgentRun {
    this.calls.push({ opts, resumed });
    const evs = this.answer(this.calls.length);
    const self = this;
    let killed = false;
    return {
      pid: 1,
      kill: () => ((killed = true), self.hold?.()),
      events: (async function* () {
        if (self.hold !== undefined) await new Promise<void>((r) => (self.hold = r));
        if (killed) {
          yield { t: 'turn_end', reason: 'interrupted' } as HarnessEventBody;
          return;
        }
        yield* evs;
      })(),
    };
  }
  start(opts: StartOpts) {
    return this.run(opts);
  }
  resume(id: string, opts: StartOpts) {
    return this.run(opts, id);
  }
  async terminalCommand() {
    return { cmd: 'x', args: [] };
  }
  nativeSessionPath() {
    return undefined;
  }
}

function setup(mcp: string | null = '/tmp/mcp.json') {
  const paths = new HarnessPaths(tmpDir('mh-cos-'));
  const adapter = new Scripted();
  let day = '2026-12-07';
  const cos = new ChiefOfStaff({
    paths,
    adapters: { claude: adapter, codex: adapter } as unknown as Record<AgentKind, AgentAdapter>,
    settings: () => ({ agent: 'claude', model: 'sonnet' }),
    mcpConfigFile: () => mcp ?? undefined,
    projectDirs: () => ['/work/api', '/work/web'],
    today: () => day,
  });
  return { paths, adapter, cos, setDay: (d: string) => (day = d) };
}

describe('Chief of Staff (WP-08)', () => {
  it('runs in cos/ with the full tool set and every project open, keeps one session per day, and records the conversation', async () => {
    const { paths, adapter, cos, setDay } = setup();
    cos.send('Fix X in api and Y in web');
    await waitFor(() => cos.state().status === 'idle' && adapter.calls.length === 1);
    const first = adapter.calls[0].opts;
    expect(first.cwd).toBe(paths.cosDir);
    expect(first.toolless).toBeUndefined(); // pass-through (D28): nothing switched off
    expect(first.permissionProfile).toBe('auto');
    expect(first.writableDirs).toEqual(['/work/api', '/work/web']);
    expect(first.mcpConfigFile).toBe('/tmp/mcp.json');
    expect(first.model).toBe('sonnet');
    expect(first.prompt).toContain('Today is 2026-12-07.');
    expect(first.prompt).toContain('Fix X in api and Y in web');
    expect(cos.state().sessionId).toBe('s1');
    expect(cos.state().events.map((e) => (e.t === 'text' ? `${e.role}:${e.text}` : e.t))).toEqual(['user:Fix X in api and Y in web', 'assistant:answer 1', 'turn_end']);

    cos.send('And Z?');
    await waitFor(() => adapter.calls.length === 2 && cos.state().status === 'idle');
    expect(adapter.calls[1].resumed).toBe('s1'); // same day, same session
    expect(adapter.calls[1].opts.prompt).toBe('And Z?');

    // The next day: a new session, primed with yesterday's digest.
    fs.mkdirSync(path.join(paths.cosDir, 'daily'), { recursive: true });
    fs.writeFileSync(path.join(paths.cosDir, 'daily', '2026-12-07.md'), '# Monday\nShipped X.');
    setDay('2026-12-08');
    expect(cos.state().events).toEqual([]);
    cos.send('Morning');
    await waitFor(() => adapter.calls.length === 3 && cos.state().status === 'idle');
    expect(adapter.calls[2].resumed).toBeUndefined();
    expect(adapter.calls[2].opts.prompt).toContain('<previous-digest day="2026-12-07">');
    expect(adapter.calls[2].opts.prompt).toContain('Shipped X.');
    expect(cos.events('2026-12-07').length).toBe(6); // yesterday's conversation is kept
  });

  it('one turn at a time; Stop ends the turn; New conversation starts a fresh session', async () => {
    const { adapter, cos } = setup();
    adapter.hold = () => undefined;
    cos.send('long job');
    expect(cos.state().status).toBe('running');
    cos.interrupt();
    await waitFor(() => cos.state().status === 'idle');
    expect(cos.state().events.some((e) => e.t === 'text' && e.text === 'Stopped.')).toBe(true);

    adapter.hold = undefined;
    cos.send('again');
    await waitFor(() => cos.state().status === 'idle' && adapter.calls.length === 2);
    cos.newSession();
    cos.send('fresh');
    await waitFor(() => adapter.calls.length === 3 && cos.state().status === 'idle');
    expect(adapter.calls[2].resumed).toBeUndefined();
  });

  it("refuses to start without the tool server, and doesn't overwrite instructions the user has made their own", () => {
    const { paths, cos } = setup(null);
    expect(() => cos.send('hi')).toThrow(/tool server isn't running/);
    const agents = path.join(paths.cosDir, 'AGENTS.md');
    expect(fs.readFileSync(agents, 'utf8')).toBe(COS_INSTRUCTIONS);
    expect(fs.readFileSync(path.join(paths.cosDir, 'CLAUDE.md'), 'utf8')).toBe(COS_INSTRUCTIONS);
    fs.writeFileSync(agents, '# My own rules\n');
    cos.writeInstructions();
    expect(fs.readFileSync(agents, 'utf8')).toBe('# My own rules\n');
  });

  it('queues intake (to-dos, issues) while it is answering, and sends each in turn (WP-13)', async () => {
    const { adapter, cos } = setup();
    adapter.hold = () => undefined;
    cos.send('What is running?');
    await waitFor(() => adapter.calls.length === 1 && !!adapter.hold);
    cos.intake('Intent for api: fix A');
    cos.intake('Intent for web: fix B');
    expect(cos.state().queued).toBe(2);
    const release = adapter.hold!;
    adapter.hold = undefined;
    release();
    await waitFor(() => adapter.calls.length === 3 && cos.state().status === 'idle');
    expect(adapter.calls[1].opts.prompt).toBe('Intent for api: fix A');
    expect(adapter.calls[2].opts.prompt).toBe('Intent for web: fix B');
    expect(cos.state().queued).toBe(0);
  });

  it("takes the user's messages while it answers: they wait their turn and show as queued (D34)", async () => {
    const { adapter, cos } = setup();
    adapter.hold = () => undefined;
    cos.send('Work on api');
    await waitFor(() => adapter.calls.length === 1 && !!adapter.hold);
    cos.send('Also start web');
    expect(cos.state().pending).toEqual(['Also start web']);
    expect(cos.state().events.filter((e) => e.t === 'text' && e.role === 'user').length).toBe(1);
    const release = adapter.hold!;
    adapter.hold = undefined;
    release();
    await waitFor(() => adapter.calls.length === 2 && cos.state().status === 'idle');
    expect(adapter.calls[1].opts.prompt).toBe('Also start web');
    expect(cos.state().pending).toEqual([]);
  });

  it('shows task updates in its thread and tells it, in one line each, with its next message (D34)', async () => {
    const { adapter, cos } = setup();
    cos.send('hi');
    await waitFor(() => cos.state().status === 'idle' && adapter.calls.length === 1);
    cos.note({ t: 'update', runId: 'r1', project: 'api', packetId: '0007', title: 'Fix race', status: 'review', text: 'Done.\n\nAll 212 tests pass.' }, true);
    cos.note({ t: 'update', runId: 'r2', project: 'web', packetId: '0002', title: 'Tokens', status: 'idle', text: 'Only internals.', answer: true }, false);
    expect(cos.state().events.filter((e) => e.t === 'update').length).toBe(2);
    cos.send('status?');
    await waitFor(() => cos.state().status === 'idle' && adapter.calls.length === 2);
    const prompt = adapter.calls[1].opts.prompt;
    expect(prompt).toContain('<task-updates>');
    expect(prompt).toContain('api/0007 "Fix race" (run r1) is ready for review: Done. All 212 tests pass.');
    expect(prompt).not.toContain('Only internals'); // it already had that answer
    expect(prompt.endsWith('status?')).toBe(true);
    cos.send('again');
    await waitFor(() => cos.state().status === 'idle' && adapter.calls.length === 3);
    expect(adapter.calls[2].opts.prompt).toBe('again');
  });
});
