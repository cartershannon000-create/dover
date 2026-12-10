import { describe, expect, it } from 'vitest';
import { parseWhen, resolveDue } from '../src/core/when';

// Thursday 10 Dec 2026, 10:30 local.
const NOW = new Date(2026, 11, 10, 10, 30);
const local = (iso?: string) => {
  if (!iso) return undefined;
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const w = (s: string) => {
  const r = parseWhen(s, NOW);
  return { text: r.text, due: local(r.due), end: local(r.end) };
};

describe('parseWhen', () => {
  it('reads a day and a time, and takes them out of the text', () => {
    expect(w('Call Dana tomorrow at 3pm')).toEqual({ text: 'Call Dana', due: '2026-12-11 15:00', end: undefined });
    expect(w('remind me to review the PRs friday')).toEqual({ text: 'review the PRs', due: '2026-12-11 09:00', end: undefined });
    expect(w('standup notes on monday 9:15am')).toEqual({ text: 'standup notes', due: '2026-12-14 09:15', end: undefined });
  });

  it('reads relative times', () => {
    expect(w('check the deploy in 20 minutes').due).toBe('2026-12-10 10:50');
    expect(w('in an hour stretch').due).toBe('2026-12-10 11:30');
    expect(w('call back in half an hour')).toMatchObject({ text: 'call back', due: '2026-12-10 11:00' });
    expect(w('follow up in 2 days').due).toBe('2026-12-12 10:30');
  });

  it('puts a time that has passed today on tomorrow, and "at 3" in the afternoon', () => {
    expect(w('lunch at 9am').due).toBe('2026-12-11 09:00');
    expect(w('ping Sam at 3').due).toBe('2026-12-10 15:00');
    expect(w('noon walk').due).toBe('2026-12-10 12:00');
  });

  it('reads parts of the day, end of day and end of week', () => {
    expect(w('read the brief this evening').due).toBe('2026-12-10 18:00');
    expect(w('ship it by eod')).toMatchObject({ text: 'ship it', due: '2026-12-10 17:00' });
    expect(w('retro end of week').due).toBe('2026-12-11 17:00');
    expect(w('plan next week').due).toBe('2026-12-14 09:00');
    expect(w('tomorrow afternoon dentist')).toMatchObject({ text: 'dentist', due: '2026-12-11 15:00' });
  });

  it('reads dates', () => {
    expect(w('renew cert dec 15').due).toBe('2026-12-15 09:00');
    expect(w('taxes 15 april 2pm').due).toBe('2027-04-15 14:00');
    expect(w('board deck 2027-01-08').due).toBe('2027-01-08 09:00');
    expect(w('invoice 12/31').due).toBe('2026-12-31 09:00');
  });

  it('reads a span as a focus block', () => {
    expect(w('auth refactor tomorrow 2-4pm')).toEqual({ text: 'auth refactor', due: '2026-12-11 14:00', end: '2026-12-11 16:00' });
    expect(w('deep work from 13:00 to 15:30')).toEqual({ text: 'deep work', due: '2026-12-10 13:00', end: '2026-12-10 15:30' });
  });

  it('leaves text without a time alone', () => {
    expect(w('fix 1-2 flaky tests')).toEqual({ text: 'fix 1-2 flaky tests', due: undefined, end: undefined });
    expect(w('sat with the design team notes')).toEqual({ text: 'sat with the design team notes', due: undefined, end: undefined });
    expect(w('buy milk')).toEqual({ text: 'buy milk', due: undefined, end: undefined });
  });
});

describe('resolveDue (agents)', () => {
  it('takes ISO or words, and refuses nonsense', () => {
    expect(resolveDue('2026-12-11T15:00:00Z', NOW)).toBe('2026-12-11T15:00:00.000Z');
    expect(local(resolveDue('tomorrow 3pm', NOW))).toBe('2026-12-11 15:00');
    expect(() => resolveDue('whenever', NOW)).toThrow(/Can't read/);
  });
});

describe('orderProjects', () => {
  it('puts worked-on projects first, then ones waiting on you, then by recent activity', async () => {
    const { orderProjects } = await import('../src/core/projectOrder');
    const run = (status: string, updatedAt: string) => ({ status, updatedAt }) as never;
    const p = (id: string, addedAt: string, runs: never[]) => ({ id, addedAt, runs });
    const list = [p('a', '1', []), p('b', '2', [run('review', '2026-12-01')]), p('c', '3', [run('running', '2026-11-01')]), p('d', '4', [run('done', '2026-12-09')]), p('e', '5', [])];
    expect(orderProjects(list).map((x) => x.id)).toEqual(['c', 'b', 'd', 'a', 'e']);
    expect(orderProjects(list, 'e').map((x) => x.id)).toEqual(['c', 'e', 'b', 'd', 'a']);
  });
});
