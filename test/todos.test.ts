import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { HarnessPaths } from '../src/core/paths';
import { TodoStore } from '../src/core/todos';

const store = () => new TodoStore(new HarnessPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'mh-todos-'))));

describe('TodoStore', () => {
  it('adds, completes and removes to-dos, persisting to todos.json', () => {
    const s = store();
    const t = s.add({ text: '  Check the PR  ', projectId: 'api' });
    expect(t.text).toBe('Check the PR');
    s.update(t.id, { done: true });
    expect(s.get(t.id)?.doneAt).toBeTruthy();
    s.update(t.id, { done: false });
    expect(s.get(t.id)?.doneAt).toBeUndefined();

    const again = new TodoStore((s as unknown as { paths: HarnessPaths }).paths);
    expect(again.list().map((x) => x.text)).toEqual(['Check the PR']);
    s.remove(t.id);
    expect(s.list()).toEqual([]);
  });

  it('rejects empty text and bad times', () => {
    const s = store();
    expect(() => s.add({ text: '   ' })).toThrow(/Write what/);
    expect(() => s.add({ text: 'x', due: 'whenever' })).toThrow(/Not a time/);
  });

  it('reports a reminder as due once, and again after it is rescheduled', () => {
    const s = store();
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const a = s.add({ text: 'past', due: past });
    s.add({ text: 'future', due: future });
    s.add({ text: 'no time' });
    expect(s.due().map((t) => t.text)).toEqual(['past']);
    s.markNotified([a.id]);
    expect(s.due()).toEqual([]);
    s.update(a.id, { due: past }); // snooze/reschedule clears notifiedAt
    expect(s.due().map((t) => t.id)).toEqual([a.id]);
    s.update(a.id, { done: true });
    expect(s.due()).toEqual([]);
  });
});
