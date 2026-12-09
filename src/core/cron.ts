// A small 5-field cron (minute hour day-of-month month day-of-week), local time, for schedules
// (spec §4.12, US-15). Supports *, lists (1,3), ranges (1-5), steps (*/15, 0-30/10), and
// three-letter month and day names. As in Vixie cron, when both day fields are restricted a
// day matches if either does. No dependency, so it bundles anywhere.

export interface Cron {
  source: string;
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function field(text: string, min: number, max: number, names?: string[], nameBase = 0): Set<number> {
  const out = new Set<number>();
  const num = (s: string): number => {
    const i = names?.indexOf(s.toLowerCase()) ?? -1;
    const n = i >= 0 ? i + nameBase : /^\d+$/.test(s) ? Number(s) : NaN;
    if (Number.isNaN(n)) throw new Error(`"${s}" isn't a number`);
    return n;
  };
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`bad step in "${part}"`);
    let lo: number;
    let hi: number;
    if (range === '*') [lo, hi] = [min, max];
    else if (range.includes('-')) {
      const [a, b] = range.split('-');
      [lo, hi] = [num(a), num(b)];
    } else {
      lo = num(range);
      hi = stepText === undefined ? lo : max;
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`"${part}" is out of range ${min}–${max}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(source: string): Cron {
  const parts = source.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`A schedule needs 5 fields (minute hour day month weekday), got ${parts.length}: "${source}"`);
  const [m, h, dom, mon, dow] = parts;
  const at = (name: string, fn: () => Set<number>) => {
    try {
      return fn();
    } catch (err) {
      throw new Error(`Schedule "${source}": ${name} ${(err as Error).message}`);
    }
  };
  const dowSet = at('weekday', () => field(dow, 0, 7, DAYS));
  if (dowSet.has(7)) (dowSet.delete(7), dowSet.add(0)); // 7 is Sunday too
  return {
    source: parts.join(' '),
    minute: at('minute', () => field(m, 0, 59)),
    hour: at('hour', () => field(h, 0, 23)),
    dom: at('day', () => field(dom, 1, 31)),
    month: at('month', () => field(mon, 1, 12, MONTHS, 1)),
    dow: dowSet,
    domAny: dom === '*' || dom.startsWith('*/'),
    dowAny: dow === '*' || dow.startsWith('*/'),
  };
}

export function matches(c: Cron, d: Date): boolean {
  if (!c.minute.has(d.getMinutes()) || !c.hour.has(d.getHours()) || !c.month.has(d.getMonth() + 1)) return false;
  const domOk = c.dom.has(d.getDate());
  const dowOk = c.dow.has(d.getDay());
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return dowOk;
  if (c.dowAny) return domOk;
  return domOk || dowOk;
}

/** The first time strictly after `after` that the schedule fires, or undefined if none within ~5 years. */
export function nextRun(c: Cron, after: Date | number): Date | undefined {
  const d = new Date(after);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limit = d.getTime() + 5 * 366 * 86_400_000;
  while (d.getTime() < limit) {
    if (!c.month.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    const dayOk = (c.domAny && c.dowAny) || (c.domAny ? c.dow.has(d.getDay()) : c.dowAny ? c.dom.has(d.getDate()) : c.dom.has(d.getDate()) || c.dow.has(d.getDay()));
    if (!dayOk) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!c.minute.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d;
  }
  return undefined;
}

const pad = (n: number) => String(n).padStart(2, '0');
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Plain words for the common shapes ("Weekdays at 9:00"); the cron text otherwise. */
export function describeCron(source: string): string {
  let c: Cron;
  try {
    c = parseCron(source);
  } catch {
    return source;
  }
  const one = (s: Set<number>) => (s.size === 1 ? [...s][0] : undefined);
  const m = one(c.minute);
  const h = one(c.hour);
  const allMonths = c.month.size === 12;
  if (m === undefined || h === undefined || !allMonths) {
    const parts = source.trim().split(/\s+/);
    if (parts[0].startsWith('*/') && parts.slice(1).every((p) => p === '*')) return `Every ${parts[0].slice(2)} minutes`;
    if (parts[0] !== '*' && one(c.minute) !== undefined && parts.slice(1).every((p) => p === '*')) return `Every hour at :${pad(one(c.minute)!)}`;
    return `Cron: ${c.source}`;
  }
  const time = `${h}:${pad(m)}`;
  if (c.domAny && c.dowAny) return `Every day at ${time}`;
  if (c.domAny) {
    const days = [...c.dow].sort();
    if (days.join() === '1,2,3,4,5') return `Weekdays at ${time}`;
    if (days.join() === '0,6') return `Weekends at ${time}`;
    return `Every ${days.map((d) => DAY_NAMES[d]).join(', ')} at ${time}`;
  }
  if (c.dowAny && c.dom.size === 1) return `Monthly on day ${one(c.dom)} at ${time}`;
  return `Cron: ${c.source}`;
}
