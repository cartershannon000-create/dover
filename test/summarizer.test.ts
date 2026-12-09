import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentRun, StartOpts } from '../src/adapters/types';
import { appendJsonl, ensureDir } from '../src/core/fsutil';
import { parseFrontmatter } from '../src/core/packets';
import { repoPaths } from '../src/core/paths';
import { CONTEXT_TEMPLATE } from '../src/core/registry';
import { Summarizer, TOOL_OUTPUT_LIMIT, condenseTranscript, parseSummarizerOutput } from '../src/core/summarizer';
import type { AgentKind, HarnessEvent, HarnessEventBody, Project, RunRecord } from '../src/core/types';
import { makeRepo } from './helpers';

const now = new Date().toISOString();
const ev = (seq: number, body: HarnessEventBody): HarnessEvent => ({ ...body, seq, ts: now }) as HarnessEvent;

const GOOD = `<<<RESULT>>>
STATUS: partial
## Summary
Made token refresh single-flight; the retry test is still flaky.
## Changes
- src/auth/session.ts
## Tests / verification
npm test -- auth: 41 passed, 1 flaky
## Open questions
- Should refresh time out?
## Suggested next steps
- Fix the flaky test
<<<CONTEXT>>>
# Project Context

## Current state
Token refresh is single-flight.
<<<END>>>`;

/** An adapter whose every start answers with fixed events, recording the options it got. */
class Scripted implements AgentAdapter {
  readonly kind = 'claude' as const;
  readonly label = 'Scripted';
  readonly capabilities = { mcp: false, permissionRouting: false, multiTurnStdin: false, resume: true, verified: true };
  calls: StartOpts[] = [];
  constructor(private readonly answer: HarnessEventBody[]) {}
  async detect() {
    return { installed: true };
  }
  start(opts: StartOpts): AgentRun {
    this.calls.push(opts);
    const items = [...this.answer];
    return {
      pid: 1,
      kill: () => undefined,
      events: (async function* () {
        yield* items;
      })(),
    };
  }
  resume(_id: string, opts: StartOpts) {
    return this.start(opts);
  }
  async terminalCommand() {
    return { cmd: 'x', args: [] };
  }
  nativeSessionPath() {
    return undefined;
  }
}

function setup(answer: HarnessEventBody[]) {
  const repo = makeRepo('api');
  const project: Project = { id: 'api', name: 'api', repoPath: repo, defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto', issueLabel: 'x', addedAt: now };
  const run: RunRecord = {
    runId: 'r1', projectId: 'api', packetId: '0003', title: 'Fix refresh race', agent: 'claude', sessionId: 's1', worktree: `${repo}.wt/0003`,
    branch: 'mh/0003-fix-refresh-race', baseBranch: 'main', status: 'done', outcome: 'merged', source: 'user', priority: 40, gitDir: path.join(repo, '.git'),
    firstTurn: false, resumeAttempts: 0, createdAt: now, updatedAt: now,
  };
  ensureDir(repoPaths.packets(repo));
  fs.writeFileSync(path.join(repoPaths.packets(repo), '0003-fix-refresh-race.intent.md'), '---\nid: "0003"\n---\n# Fix refresh race\n\n## Goal\nMake refresh single-flight.\n');
  fs.writeFileSync(repoPaths.context(repo), CONTEXT_TEMPLATE);
  appendJsonl(repoPaths.transcript(repo, 'r1'), ev(0, { t: 'text', role: 'user', text: 'Make refresh single-flight.' }));
  appendJsonl(repoPaths.transcript(repo, 'r1'), ev(1, { t: 'tool_call', id: 't', name: 'Bash', input: { command: 'npm test' } }));
  appendJsonl(repoPaths.transcript(repo, 'r1'), ev(2, { t: 'tool_result', id: 't', ok: true, output: 'ok' }));
  const adapter = new Scripted(answer);
  const summarizer = new Summarizer({
    adapters: { claude: adapter } as unknown as Record<AgentKind, AgentAdapter>,
    project: () => project,
    choose: () => ({ agent: 'claude', model: 'haiku' }),
  });
  return { repo, run, adapter, summarizer };
}

describe('summarizer (WP-09)', () => {
  it('condenses a transcript, cutting tool output to 2 KB', () => {
    const big = 'x'.repeat(10_000);
    const text = condenseTranscript([
      ev(0, { t: 'text', role: 'user', text: 'Do it' }),
      ev(1, { t: 'tool_call', id: 'a', name: 'Bash', input: { command: 'cat big.log' } }),
      ev(2, { t: 'tool_result', id: 'a', ok: false, output: big }),
      ev(3, { t: 'error', message: 'boom' }),
      ev(4, { t: 'usage', inputTokens: 5 }),
    ]);
    expect(text).toContain('USER: Do it');
    expect(text).toContain('TOOL Bash: {"command":"cat big.log"}');
    expect(text).toContain('RESULT (failed): ');
    expect(text).toContain(`[${10_000 - TOOL_OUTPUT_LIMIT} more chars]`);
    expect(text).toContain('ERROR: boom');
    expect(text).not.toContain('x'.repeat(TOOL_OUTPUT_LIMIT + 1));
    expect(text).not.toContain('usage');
  });

  it('parses the result and CONTEXT.md, and rejects answers in the wrong shape', () => {
    const out = parseSummarizerOutput(`Sure, here it is.\n${GOOD}`);
    expect(out.status).toBe('partial');
    expect(out.result.startsWith('## Summary')).toBe(true);
    expect(out.result).not.toContain('STATUS');
    expect(out.context).toContain('single-flight');
    expect(() => parseSummarizerOutput('Here is a summary of the work.')).toThrow(/expected format/);
    expect(() => parseSummarizerOutput('<<<RESULT>>>\nIt went fine.\n<<<CONTEXT>>>\n# Project Context\n\nAll good here, nothing to add.\n<<<END>>>')).toThrow(/Summary/);
  });

  it('writes the result packet and CONTEXT.md itself; the agent gets no tools and a scratch folder', async () => {
    const { repo, run, adapter, summarizer } = setup([{ t: 'text', role: 'assistant', text: GOOD }, { t: 'turn_end', reason: 'done' }]);
    const res = await summarizer.summarize(run);
    expect(res.summarized).toBe(true);
    expect(path.basename(res.file)).toBe('0003-fix-refresh-race.result.md');
    const text = fs.readFileSync(res.file, 'utf8');
    const fm = parseFrontmatter(text);
    expect(fm.status).toBe('partial');
    expect(fm.sessions).toEqual(['s1']);
    expect(fm.needs_summary).toBeUndefined();
    expect(text).toContain('## Suggested next steps');
    expect(fs.readFileSync(repoPaths.context(repo), 'utf8')).toContain('Token refresh is single-flight.');

    const opts = adapter.calls[0];
    expect(opts.toolless).toBe(true);
    expect(opts.model).toBe('haiku');
    expect(opts.cwd.startsWith(repo)).toBe(false);
    expect(fs.existsSync(opts.cwd)).toBe(false); // scratch folder removed
    expect(opts.prompt).toContain('Make refresh single-flight.');
    expect(opts.prompt).toContain('TOOL Bash');
  });

  it('falls back to a metadata packet, flags it, and leaves CONTEXT.md alone when the summarizer fails', async () => {
    const { repo, run, summarizer } = setup([{ t: 'error', message: 'rate limited' }, { t: 'turn_end', reason: 'error' }]);
    const res = await summarizer.summarize({ ...run, status: 'failed', outcome: undefined, lastError: 'Tests failed' });
    expect(res.summarized).toBe(false);
    const text = fs.readFileSync(res.file, 'utf8');
    const fm = parseFrontmatter(text);
    expect(fm.status).toBe('failed');
    expect(fm.needs_summary).toBe(true);
    expect(text).toContain('rate limited');
    expect(text).toContain('Last error: Tests failed');
    expect(fs.readFileSync(repoPaths.context(repo), 'utf8')).toBe(CONTEXT_TEMPLATE);
    expect(Summarizer.needsSummary(repo, ['r1', 'r2'])).toEqual(['r1']);
  });

  it('finds the commits of a branch that was merged and deleted', async () => {
    const { repo, run, summarizer } = setup([{ t: 'turn_end', reason: 'error' }]);
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, stdio: 'pipe' }).toString();
    g('checkout', '-q', '-b', run.branch);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    g('add', 'a.txt');
    g('commit', '-q', '-m', 'Single-flight refresh');
    g('checkout', '-q', 'main');
    g('merge', '-q', '--no-ff', '-m', `Merge ${run.branch}: Fix refresh race`, run.branch);
    g('branch', '-q', '-D', run.branch);

    const res = await summarizer.summarize(run);
    const fm = parseFrontmatter(fs.readFileSync(res.file, 'utf8'));
    expect((fm.commits as string[]).length).toBe(1);
    expect(fs.readFileSync(res.file, 'utf8')).toContain('Single-flight refresh');
  });

  it('queues summaries one at a time', async () => {
    const { run, adapter, summarizer } = setup([{ t: 'text', role: 'assistant', text: GOOD }, { t: 'turn_end', reason: 'done' }]);
    summarizer.enqueue(run);
    summarizer.enqueue(run); // duplicate ignored while queued
    summarizer.enqueue({ ...run, runId: 'r2' });
    await summarizer.idle();
    expect(adapter.calls.length).toBe(2);
  });
});
