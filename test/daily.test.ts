import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DailySummaries, digestFile, projectDailyFile } from '../src/core/daily';
import { HarnessPaths, repoPaths } from '../src/core/paths';
import type { Project, RunRecord } from '../src/core/types';
import { tmpDir } from './helpers';

const at = (day: number, hour: number, min = 0) => new Date(2026, 11, day, hour, min).getTime();

function project(id: string): Project {
  const repo = tmpDir(`mh-daily-${id}-`);
  fs.mkdirSync(repoPaths.packets(repo), { recursive: true });
  return { id, name: id, repoPath: repo, defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto', issueLabel: 'agent-ready' } as Project;
}

function result(p: Project, id: string, title: string, finished: number, status = 'done') {
  const text = `---\nid: "${id}"\ntitle: "${title}"\nstatus: ${status}\nfinished: "${new Date(finished).toISOString()}"\n---\n\n# ${title}\n\n## Summary\n${title} landed.\n`;
  fs.writeFileSync(path.join(repoPaths.packets(p.repoPath), `${id}-x.result.md`), text);
}

function setup(answer: (prompt: string) => Promise<string> = async (p) => `<<<DAILY>>>\n## Done\n- answer ${p.includes('cross-project') ? 'digest' : 'project'}`) {
  const paths = new HarnessPaths(tmpDir('mh-daily-home-'));
  const api = project('api');
  const web = project('web');
  let now = at(8, 12);
  const prompts: string[] = [];
  const daily = new DailySummaries({
    paths,
    projects: () => [api, web],
    runs: () => [{ runId: 'r', projectId: 'web', title: 'Still going', status: 'review' } as RunRecord],
    time: () => '18:00',
    now: () => now,
    ask: (p) => (prompts.push(p), answer(p)),
  });
  return { paths, api, web, daily, prompts, setNow: (t: number) => (now = t) };
}

describe('daily summaries and Close Day (WP-10)', () => {
  it('writes a file per project with work that day, then the digest; re-running overwrites', async () => {
    const { paths, api, web, daily, prompts } = setup();
    result(api, '0001', 'Fix refresh', at(8, 10));
    result(api, '0002', 'Old work', at(7, 10));
    const first = await daily.closeDay('2026-12-08');
    expect(first.files).toEqual([projectDailyFile(api.repoPath, '2026-12-08')]);
    expect(first.digest).toBe(digestFile(paths, '2026-12-08'));
    expect(fs.readFileSync(first.files[0], 'utf8')).toBe('# api · Tuesday, December 8, 2026\n\n## Done\n- answer project\n');
    expect(fs.readFileSync(first.digest!, 'utf8')).toContain('- answer digest');
    expect(prompts[0]).toContain('Fix refresh landed.');
    expect(prompts[0]).not.toContain('Old work');
    expect(prompts[1]).toContain('- web: Still going (review)');

    // Idempotent: the same day again replaces its files, and nothing else appears.
    result(web, '0001', 'Add page', at(8, 11));
    const again = await daily.closeDay('2026-12-08');
    expect(again.files).toHaveLength(2);
    expect(fs.readdirSync(repoPaths.daily(api.repoPath))).toEqual(['2026-12-08.md']);
    expect(fs.readdirSync(path.join(paths.cosDir, 'daily')).filter((f) => f.endsWith('.md'))).toEqual(['2026-12-08.md']);
  });

  it('a day with nothing finished writes nothing', async () => {
    const { daily, api } = setup();
    expect(await daily.closeDay('2026-12-08')).toEqual({ day: '2026-12-08', files: [], digest: undefined });
    expect(fs.existsSync(repoPaths.daily(api.repoPath))).toBe(false);
  });

  it('runs at the daily time, and catches up to 7 missed days', async () => {
    const { api, daily, setNow } = setup();
    result(api, '0001', 'Nine days ago', new Date(2026, 10, 29, 10).getTime()); // beyond the 7-day catch-up
    result(api, '0002', 'Last week', at(3, 10));
    result(api, '0003', 'Yesterday', at(7, 15));
    result(api, '0004', 'Today', at(8, 9));

    setNow(at(8, 12));
    expect(daily.due()).toEqual(['2026-12-03', '2026-12-07']);
    const caught = await daily.catchUp();
    expect(caught.map((c) => c.day)).toEqual(['2026-12-03', '2026-12-07']);
    expect(daily.due()).toEqual([]);

    setNow(at(8, 18, 1));
    expect(daily.due()).toEqual(['2026-12-08']);
    await daily.catchUp();
    expect(daily.due()).toEqual([]);

    // Late work today waits for tomorrow's catch-up instead of rewriting every few minutes.
    result(api, '0005', 'Late today', at(8, 22));
    setNow(at(8, 23));
    expect(daily.due()).toEqual([]);
    setNow(at(9, 8));
    expect(daily.due()).toEqual(['2026-12-08']);
  });

  it('Close Day earlier in the day does not stop the evening run when more work finished', async () => {
    const { api, daily, setNow } = setup();
    result(api, '0001', 'Morning', at(8, 9));
    setNow(at(8, 13));
    await daily.closeDay();
    setNow(at(8, 18, 5));
    expect(daily.due()).toEqual([]); // nothing new since Close Day
    result(api, '0002', 'Afternoon', at(8, 16));
    expect(daily.due()).toEqual(['2026-12-08']);
  });

  it('lists the facts when no model can write the summary', async () => {
    const { api, daily } = setup(async () => {
      throw new Error('offline');
    });
    result(api, '0001', 'Fix refresh', at(8, 10));
    result(api, '0002', 'Try cache', at(8, 11), 'failed');
    const r = await daily.closeDay('2026-12-08');
    const text = fs.readFileSync(r.files[0], 'utf8');
    expect(text).toContain('## Done\n- **Fix refresh** (0001, done): Fix refresh landed.');
    expect(text).toContain('## Not finished\n- **Try cache** (0002, failed)');
    expect(fs.readFileSync(r.digest!, 'utf8')).toContain('2 tasks finished across 1 project.');
  });
});
