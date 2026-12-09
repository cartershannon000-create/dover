import type { Todo } from './todos';

// The week strip in Reminders (spec §3.3, US-23): Monday to Sunday, local time.

export interface Day {
  /** Local midnight. */
  start: number;
  /** Next local midnight. */
  end: number;
  /** YYYY-MM-DD, local. */
  key: string;
}

export function dayKey(t: number | Date): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The seven days of the week containing `at`, shifted by `offset` weeks. Handles DST: days are midnight to midnight. */
export function weekDays(at: number | Date, offset = 0): Day[] {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  const fromMonday = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - fromMonday + offset * 7);
  const days: Day[] = [];
  for (let i = 0; i < 7; i++) {
    const start = d.getTime();
    d.setDate(d.getDate() + 1);
    days.push({ start, end: d.getTime(), key: dayKey(start) });
  }
  return days;
}

/** Does this to-do (timed) or focus block (span) fall on the day? To-dos without a time are on no day. */
export function onDay(t: Pick<Todo, 'due' | 'end' | 'kind'>, day: Day): boolean {
  if (!t.due) return false;
  const start = Date.parse(t.due);
  const end = t.kind === 'focus' && t.end ? Date.parse(t.end) : start;
  return start < day.end && (end > day.start || start >= day.start);
}

/** Minutes of focus planned in a day (blocks clipped to the day). */
export function focusMinutes(items: Pick<Todo, 'due' | 'end' | 'kind'>[], day: Day): number {
  let ms = 0;
  for (const t of items) {
    if (t.kind !== 'focus' || !t.due || !t.end) continue;
    const s = Math.max(Date.parse(t.due), day.start);
    const e = Math.min(Date.parse(t.end), day.end);
    if (e > s) ms += e - s;
  }
  return Math.round(ms / 60_000);
}
