import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { describeCron, matches, nextRun, parseCron } from '../src/core/cron';
import { HarnessPaths } from '../src/core/paths';
import { ScheduleStore } from '../src/core/schedules';

const at = (s: string) => new Date(s); // local time
const fmt = (d?: Date) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : 'none');

describe('cron (WP-15)', () => {
  it('parses fields: lists, ranges, steps, names, and 7 as Sunday', () => {
    const c = parseCron('*/15 9-17 * jan,jul mon-fri');
    expect([...c.minute]).toEqual([0, 15, 30, 45]);
    expect([...c.hour]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect([...c.month]).toEqual([1, 7]);
    expect([...c.dow]).toEqual([1, 2, 3, 4, 5]);
    expect([...parseCron('0 0 * * 7').dow]).toEqual([0]);
    expect([...parseCron('5/20 * * * *').minute]).toEqual([5, 25, 45]);
  });

  it('rejects bad schedules with a reason', () => {
    expect(() => parseCron('0 9 * *')).toThrow(/5 fields/);
    expect(() => parseCron('60 9 * * *')).toThrow(/minute.*out of range/);
    expect(() => parseCron('0 9 * * funday')).toThrow(/weekday/);
    expect(() => parseCron('0 9 * * */0')).toThrow(/step/);
  });

  it('finds the next run, across days, months and years', () => {
    const weekdays9 = parseCron('0 9 * * 1-5');
    expect(fmt(nextRun(weekdays9, at('2026-12-11T09:00:00')))).toBe('2026-12-14 09:00'); // Fri 9:00 → Mon
    expect(fmt(nextRun(weekdays9, at('2026-12-14T08:59:30')))).toBe('2026-12-14 09:00');
    expect(fmt(nextRun(parseCron('30 23 31 12 *'), at('2026-12-31T23:30:00')))).toBe('2027-12-31 23:30');
    expect(fmt(nextRun(parseCron('0 0 29 2 *'), at('2026-03-01T00:00:00')))).toBe('2028-02-29 00:00');
    expect(nextRun(parseCron('0 0 31 2 *'), at('2026-01-01T00:00:00'))).toBeUndefined();
  });

  it('matches either day field when both are restricted (Vixie cron)', () => {
    const c = parseCron('0 12 1 * mon');
    expect(matches(c, at('2026-12-01T12:00:00'))).toBe(true); // the 1st (a Tuesday)
    expect(matches(c, at('2026-12-07T12:00:00'))).toBe(true); // a Monday
    expect(matches(c, at('2026-12-08T12:00:00'))).toBe(false);
  });

  it('describes common schedules in words', () => {
    expect(describeCron('0 9 * * 1-5')).toBe('Weekdays at 9:00');
    expect(describeCron('30 7 * * *')).toBe('Every day at 7:30');
    expect(describeCron('0 16 * * 5')).toBe('Every Friday at 16:00');
    expect(describeCron('0 9 1 * *')).toBe('Monthly on day 1 at 9:00');
    expect(describeCron('*/10 * * * *')).toBe('Every 10 minutes');
    expect(describeCron('0 9-17 * * *')).toBe('Cron: 0 9-17 * * *');
  });
});

describe('schedule store (WP-15)', () => {
  const store = () => new ScheduleStore(new HarnessPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'mh-sched-'))));

  it('fires a missed schedule once, then waits for the next slot', () => {
    const s = store();
    const sc = s.add({ projectId: 'api', title: 'Deps', intent: 'Update deps', cron: '0 9 * * *' });
    // Pretend it was created three days ago: three 9:00 slots were missed.
    s.update(sc.id, {});
    (s.get(sc.id) as { createdAt: string }).createdAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
    expect(s.due().map((x) => x.id)).toEqual([sc.id]);
    s.markRun(sc.id, 'run-1');
    expect(s.due()).toEqual([]);
    expect(s.get(sc.id)?.lastRunId).toBe('run-1');
    expect(s.next(s.get(sc.id)!)!.getTime()).toBeGreaterThan(Date.now());
  });

  it("validates, normalizes, pauses, and doesn't fire for paused time when turned back on", () => {
    const s = store();
    expect(() => s.add({ projectId: 'api', title: 'x', intent: 'y', cron: 'every day' })).toThrow(/5 fields/);
    expect(() => s.add({ projectId: 'api', title: ' ', intent: 'y', cron: '0 9 * * *' })).toThrow(/title/);
    const sc = s.add({ projectId: 'api', title: ' Deps ', intent: 'Update', cron: ' 0  9 * *   1-5 ' });
    expect(sc.cron).toBe('0 9 * * 1-5');
    expect(sc.title).toBe('Deps');

    (s.get(sc.id) as { createdAt: string }).createdAt = new Date(Date.now() - 8 * 86_400_000).toISOString();
    s.update(sc.id, { enabled: false });
    expect(s.due()).toEqual([]);
    s.update(sc.id, { enabled: true });
    expect(s.due()).toEqual([]); // turning it on counts from now

    const again = new ScheduleStore((s as unknown as { paths: HarnessPaths }).paths);
    expect(again.list().map((x) => x.title)).toEqual(['Deps']);
  });
});
