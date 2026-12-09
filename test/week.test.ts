import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { HarnessPaths } from '../src/core/paths';
import { TodoStore } from '../src/core/todos';
import { dayKey, focusMinutes, onDay, weekDays } from '../src/core/week';

const at = (s: string) => new Date(s).getTime(); // local time when no zone is given

describe('week strip (WP-16)', () => {
  it('runs Monday to Sunday in local time, and shifts by weeks', () => {
    const days = weekDays(at('2026-12-09T15:00:00')); // a Wednesday
    expect(days.map((d) => d.key)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    expect(weekDays(at('2026-12-13T23:59:00'))[0].key).toBe('2026-12-07'); // Sunday stays in its week
    expect(weekDays(at('2026-12-09T15:00:00'), 1)[0].key).toBe('2026-12-14');
    expect(weekDays(at('2026-12-09T15:00:00'), -1)[6].key).toBe('2026-12-06');
    expect(weekDays(at('2027-01-01T12:00:00'))[0].key).toBe('2026-12-28'); // across the year end
    for (const d of days) expect(dayKey(d.start)).toBe(d.key);
  });

  it('places timed to-dos and focus blocks on their days, and sums focus time', () => {
    const [mon, tue] = weekDays(at('2026-12-07T09:00:00'));
    const todo = { due: new Date(at('2026-12-07T17:00:00')).toISOString() };
    const overnight = { kind: 'focus' as const, due: new Date(at('2026-12-07T22:00:00')).toISOString(), end: new Date(at('2026-12-08T01:00:00')).toISOString() };
    expect(onDay(todo, mon)).toBe(true);
    expect(onDay(todo, tue)).toBe(false);
    expect(onDay({}, mon)).toBe(false);
    expect(onDay(overnight, mon)).toBe(true);
    expect(onDay(overnight, tue)).toBe(true);
    expect(focusMinutes([overnight, todo], mon)).toBe(120);
    expect(focusMinutes([overnight], tue)).toBe(60);
  });

  it('stores focus blocks, checks their span, and never fires them as reminders', () => {
    const s = new TodoStore(new HarnessPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'mh-week-'))));
    const start = new Date(Date.now() - 60_000).toISOString();
    const end = new Date(Date.now() + 3_600_000).toISOString();
    const block = s.add({ text: 'Deep work', kind: 'focus', due: start, end });
    expect(block).toMatchObject({ kind: 'focus', due: start, end });
    s.add({ text: 'Ping the team', due: start });
    expect(s.due().map((t) => t.text)).toEqual(['Ping the team']);

    expect(() => s.add({ text: 'Backwards', kind: 'focus', due: end, end: start })).toThrow(/end after it starts/);
    expect(() => s.add({ text: 'No end', kind: 'focus', due: start })).toThrow(/start and an end/);
    expect(() => s.update(block.id, { end: start })).toThrow(/end after it starts/);
  });
});
