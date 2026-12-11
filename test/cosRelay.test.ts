import { describe, expect, it } from 'vitest';
import { CosRelay, TaskUpdate } from '../src/core/cosRelay';
import type { RunRecord, RunStatus } from '../src/core/types';

function setup() {
  const runs: RunRecord[] = [
    { runId: 'a', projectId: 'p1', packetId: '0007', title: 'Fix race', status: 'running', createdBy: 'cos', source: 'chat' } as RunRecord,
    { runId: 'u', projectId: 'p1', packetId: '0008', title: 'Mine', status: 'running', createdBy: 'user', source: 'user' } as RunRecord,
  ];
  const notes: { u: TaskUpdate; forCos: boolean }[] = [];
  const relay = new CosRelay({ runs: () => runs, projectName: (id) => (id === 'p1' ? 'api-core' : id), note: (u, forCos) => notes.push({ u, forCos }) });
  const set = (id: string, status: RunStatus, extra: Partial<RunRecord> = {}) => {
    Object.assign(runs.find((r) => r.runId === id)!, { status, ...extra });
    relay.onChange();
  };
  return { runs, notes, relay, set };
}

describe("the Chief of Staff's line to its tasks (D34)", () => {
  it("tells it when its tasks move on, with the task's last reply; not the user's own tasks", () => {
    const { notes, relay, set } = setup();
    relay.onEvent('a', { t: 'text', role: 'assistant', text: 'Looking at the client.' });
    relay.onEvent('a', { t: 'tool_call', id: '1', name: 'Bash', input: { command: 'npm test' } });
    expect(relay.peek('a').step).toBe('Ran npm test');
    relay.onEvent('a', { t: 'text', role: 'assistant', text: 'Fixed: refresh is single-flight.' });
    set('a', 'review');
    set('u', 'review');
    expect(notes).toHaveLength(1);
    expect(notes[0].forCos).toBe(true);
    expect(notes[0].u).toMatchObject({ t: 'update', runId: 'a', project: 'api-core', packetId: '0007', status: 'review', text: 'Fixed: refresh is single-flight.' });
    set('a', 'review'); // no change, no news
    set('a', 'failed', { lastError: 'Tests failed: 3 of 212' });
    expect(notes[1].u).toMatchObject({ status: 'failed', text: 'Tests failed: 3 of 212' });
  });

  it("returns a task's reply to ask_task, and still shows it to the user", async () => {
    const { notes, relay, set } = setup();
    set('a', 'idle');
    notes.length = 0;
    const answer = relay.waitForTurn('a', 5_000);
    set('a', 'queued');
    set('a', 'running');
    relay.onEvent('a', { t: 'text', role: 'user', text: '[From the Chief of Staff] Did you touch the API?' });
    relay.onEvent('a', { t: 'text', role: 'assistant', text: 'No, only internals.' });
    set('a', 'idle');
    await expect(answer).resolves.toBe('No, only internals.');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ forCos: false, u: { answer: true, text: 'No, only internals.' } });
  });

  it('when the reply is slow, the call returns and the answer comes later as an update for it', async () => {
    const { notes, relay, set } = setup();
    set('a', 'idle');
    notes.length = 0;
    const answer = relay.waitForTurn('a', 20);
    set('a', 'running');
    await expect(answer).resolves.toBeUndefined();
    relay.onEvent('a', { t: 'text', role: 'assistant', text: 'Later answer.' });
    set('a', 'idle');
    expect(notes[0]).toMatchObject({ forCos: true, u: { answer: true, text: 'Later answer.' } });
  });
});
