// "Call Dana tomorrow at 3pm" → { text: "Call Dana", due: <tomorrow 15:00> }. One small parser for
// the Reminders box and for agents' add_reminder calls, so a time said in words lands as a real
// due date. Local time; English only. No vscode.

export interface ParsedWhen {
  /** The to-do with the time words taken out ("Call Dana"). */
  text: string;
  /** ISO time it is due (the start, for a span). */
  due?: string;
  /** ISO end, when a span was given ("2-4pm"): a focus block. */
  end?: string;
  /** The words that were read as the time, as typed. */
  phrase?: string;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TIME = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|a|p)?`;

type Hm = { h: number; m: number };

function hm(hRaw: string, mRaw: string | undefined, ap: string | undefined, assumePm = true): Hm | undefined {
  let h = Number(hRaw);
  const m = mRaw ? Number(mRaw) : 0;
  if (h > 23 || m > 59) return undefined;
  const mer = ap?.[0]?.toLowerCase();
  if (mer) {
    if (h < 1 || h > 12) return undefined;
    if (mer === 'p' && h < 12) h += 12;
    if (mer === 'a' && h === 12) h = 0;
  } else if (assumePm && h >= 1 && h <= 6) h += 12; // "at 3" means 3 PM
  return { h, m };
}

const at = (d: Date, t: Hm) => {
  const x = new Date(d);
  x.setHours(t.h, t.m, 0, 0);
  return x;
};
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};

export function parseWhen(input: string, now: Date = new Date()): ParsedWhen {
  let s = ` ${input} `;
  const phrases: string[] = [];
  /** Take the first match out of the text; returns its groups. */
  const take = (re: RegExp): RegExpExecArray | undefined => {
    const m = re.exec(s);
    if (!m) return undefined;
    phrases.push(m[0].trim());
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    return m;
  };

  take(/^\s*(?:remind me(?: to)?|reminder:|todo:|to-?do:)\s+/i);

  // Relative: "in 20 minutes", "in an hour", "in half an hour", "in 2 days".
  let due: Date | undefined;
  let end: Date | undefined;
  const half = take(/\bin\s+half\s+an?\s+hour\b/i);
  if (half) due = new Date(now.getTime() + 30 * 60_000);
  const rel = !due && take(/\bin\s+(an?|\d+(?:\.\d+)?)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)\b/i);
  if (rel) {
    const n = /^an?$/i.test(rel[1]) ? 1 : Number(rel[1]);
    const unit = rel[2][0].toLowerCase();
    const ms = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 7 * 86_400_000;
    due = new Date(now.getTime() + n * ms);
  }

  if (!due) {
    // A span: "from 2 to 4pm", "2-4pm", "14:00–16:00".
    let start: Hm | undefined;
    let stop: Hm | undefined;
    const span = take(new RegExp(String.raw`\b(from\s+)?${TIME}\s*(?:-|–|to|until|till)\s*${TIME}(?=\W)`, 'i'));
    if (span) {
      const [, from, h1, m1, ap1, h2, m2, ap2] = span;
      const explicit = from || ap1 || ap2 || m1 || m2;
      const a = explicit ? hm(h1, m1, ap1 ?? (ap2 && Number(h1) <= Number(h2) ? ap2 : undefined)) : undefined;
      const b = explicit ? hm(h2, m2, ap2) : undefined;
      if (a && b && b.h * 60 + b.m > a.h * 60 + a.m) [start, stop] = [a, b];
      else {
        // Not a time span after all ("fix 1-2 bugs"): put it back.
        phrases.pop();
        s = ` ${input} `.replace(/^\s*(?:remind me(?: to)?|reminder:|todo:|to-?do:)\s+/i, ' ');
      }
    }

    // A time: "at 3pm", "3:30 pm", "15:00", "at 9", "noon", "midnight".
    let time: Hm | undefined = start;
    if (!time) {
      const t =
        take(new RegExp(String.raw`(?:\bat\s+|@\s*)?\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?=\W)`, 'i')) ??
        take(/\b(\d{1,2})[:](\d{2})\b/) ??
        take(/\bat\s+(\d{1,2})\b(?![:/])/i);
      if (t) time = hm(t[1], t[2], t[3]);
      else if (take(/\b(?:at\s+)?noon\b/i)) time = { h: 12, m: 0 };
      else if (take(/\b(?:at\s+)?midnight\b/i)) time = { h: 23, m: 59 };
    }

    // A day, or a part of one.
    let day: Date | undefined;
    let defaultTime: Hm | undefined;
    const today = new Date(now);
    let w: RegExpExecArray | undefined;
    if (take(/\b(?:by\s+)?(?:eod|end of (?:the )?day)\b/i)) [day, defaultTime] = [today, { h: 17, m: 0 }];
    else if (take(/\b(?:by\s+)?(?:eow|end of (?:the )?week)\b/i)) [day, defaultTime] = [addDays(today, (5 - today.getDay() + 7) % 7), { h: 17, m: 0 }];
    else if (take(/\bnext week\b/i)) [day, defaultTime] = [addDays(today, ((1 - today.getDay() + 7) % 7) || 7), { h: 9, m: 0 }];
    else if (take(/\btonight\b/i)) [day, defaultTime] = [today, { h: 20, m: 0 }];
    else if ((w = take(/\b(tomorrow|tmrw|tmr)(?:\s+(morning|afternoon|evening|night))?\b/i))) [day, defaultTime] = [addDays(today, 1), partOfDay(w[2]) ?? { h: 9, m: 0 }];
    else if ((w = take(/\b(?:this\s+)(morning|afternoon|evening)\b/i))) [day, defaultTime] = [today, partOfDay(w[1])];
    else if (take(/\btoday\b/i)) [day, defaultTime] = [today, { h: 17, m: 0 }];
    else if (
      (w =
        take(/\b(?:(on|next|this)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b(?:\s+(morning|afternoon|evening))?/i) ??
        take(/\b(on|next|this)\s+(sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)\b(?:\s+(morning|afternoon|evening))?/i))
    ) {
      // A bare "sat" or "sun" is too likely to be a word, so abbreviations need "on", "next" or "this".
      const target = WEEKDAYS.findIndex((d) => d.startsWith(w![2].slice(0, 3).toLowerCase()));
      [day, defaultTime] = [addDays(today, (target - today.getDay() + 7) % 7 || 7), partOfDay(w[3]) ?? { h: 9, m: 0 }];
    } else if ((w = take(/\b(\d{4})-(\d{2})-(\d{2})\b/))) day = new Date(Number(w[1]), Number(w[2]) - 1, Number(w[3]));
    else if ((w = take(/\b(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i)) || (w = take(/\b(?:on\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i))) {
      const [mon, d] = /\d/.test(w[1]) ? [w[2], w[1]] : [w[1], w[2]];
      day = new Date(today.getFullYear(), MONTHS.indexOf(mon.slice(0, 3).toLowerCase()), Number(d));
      if (at(day, { h: 23, m: 59 }) < now) day.setFullYear(day.getFullYear() + 1);
    } else if ((w = take(/\b(?:on\s+)?(\d{1,2})\/(\d{1,2})\b(?!\/)/))) {
      day = new Date(today.getFullYear(), Number(w[1]) - 1, Number(w[2]));
      if (at(day, { h: 23, m: 59 }) < now) day.setFullYear(day.getFullYear() + 1);
    }

    if (day || time) {
      const base = day ?? today;
      due = at(base, time ?? defaultTime ?? { h: 9, m: 0 });
      if (stop) end = at(base, stop);
      if (due <= now) {
        if (!day) {
          // "at 3pm" when it's 4pm: tomorrow.
          due = addDays(due, 1);
          if (end) end = addDays(end, 1);
        } else if (!time && sameDay(base, now)) due = new Date(now.getTime() + 3_600_000); // "today" late in the day
      }
    }
  }

  const text = s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:to|on|at|by|for|-|–|,)\s+/i, '')
    .replace(/\s+(?:on|at|by|for|from|-|–|,)$/i, '')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/[,;:]$/, '')
    .trim();
  return { text: text || input.trim(), due: due?.toISOString(), end: end?.toISOString(), phrase: phrases.length && due ? phrases.join(' ') : undefined };
}

function partOfDay(p?: string): Hm | undefined {
  switch (p?.toLowerCase()) {
    case 'morning':
      return { h: 9, m: 0 };
    case 'afternoon':
      return { h: 15, m: 0 };
    case 'evening':
      return { h: 18, m: 0 };
    case 'night':
      return { h: 20, m: 0 };
    default:
      return undefined;
  }
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/**
 * A due time as an agent might give it: ISO 8601, or words ("tomorrow 3pm", "in 2 hours",
 * "friday"). Throws when it can't be read.
 */
export function resolveDue(value: string, now: Date = new Date()): string {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  const p = parseWhen(v, now);
  if (!p.due) throw new Error(`Can't read "${value}" as a time. Use ISO 8601 (2026-12-11T15:00:00-05:00) or words like "tomorrow 3pm", "in 2 hours", "friday 9am".`);
  return p.due;
}
