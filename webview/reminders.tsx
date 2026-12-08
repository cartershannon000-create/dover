import { useContext, useEffect, useRef, useState } from 'react';
import type { Todo } from '../src/core/todos';
import type { RunStatus } from '../src/core/types';
import type { RemindersRequest, RemindersSnapshot, ToReminders } from '../src/ui/remindersView';
import { channel, requester, scope } from './bridge';
import { STATUS_LOOK } from './glass';
import { OpenRun } from './workspace';

const ch = channel<ToReminders, unknown>('reminders');
const req = requester<RemindersRequest>(ch);

type Item = Todo & { runStatus?: RunStatus };

export function RemindersApp() {
  const [s, setS] = useState<RemindersSnapshot>();
  const [error, setError] = useState<string>();
  const [showDone, setShowDone] = useState(false);
  const [, tick] = useState(0);
  const openRun = useContext(OpenRun);

  useEffect(() => {
    const off = ch.listen((m) => m.type === 'state' && setS(m.state));
    ch.post({ type: 'ready' });
    // Re-group as time passes ("Today" items become "Due now").
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => (off(), clearInterval(t));
  }, []);

  if (!s) return null;
  const act = (r: RemindersRequest) =>
    req(r).then(
      (value) => {
        setError(undefined);
        if (r.action === 'start' && typeof value === 'string') openRun(value);
      },
      (e: Error) => setError(e.message),
    );
  const projectName = (id?: string) => s.projects.find((p) => p.id === id)?.name;

  const now = Date.now();
  const endOfToday = new Date().setHours(23, 59, 59, 999);
  const open = s.todos.filter((t) => !t.done);
  const byDue = (a: Item, b: Item) => Date.parse(a.due!) - Date.parse(b.due!);
  const groups: [string, string, Item[]][] = [
    ['due', 'Due now', open.filter((t) => t.due && Date.parse(t.due) <= now).sort(byDue)],
    ['today', 'Today', open.filter((t) => t.due && Date.parse(t.due) > now && Date.parse(t.due) <= endOfToday).sort(byDue)],
    ['later', 'Later', open.filter((t) => t.due && Date.parse(t.due) > endOfToday).sort(byDue)],
    ['anytime', 'Anytime', open.filter((t) => !t.due).sort((a, b) => a.createdAt.localeCompare(b.createdAt))],
  ];
  const done = s.todos.filter((t) => t.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));

  return (
    <div className="rm">
      <QuickAdd projects={s.projects} onAdd={(r) => act(r)} />
      {error && (
        <div className="notice error" role="alert" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}

      {open.length === 0 && (
        <p className="empty muted">
          Nothing to remember yet. Add a to-do above. Give it a time and it pops up as a reminder; give it a project and ▶ hands it to that project's agent.
        </p>
      )}

      {groups.map(([key, label, items]) =>
        items.length ? (
          <section key={key} className={`group g-${key}`} aria-label={label}>
            <h3>{label}</h3>
            <ul>
              {items.map((t) => (
                <Row key={t.id} t={t} project={projectName(t.projectId)} readOnly={s.readOnly} act={act} />
              ))}
            </ul>
          </section>
        ) : null,
      )}

      {done.length > 0 && (
        <section className="group g-done">
          <button className="quiet done-toggle" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            {showDone ? 'Hide' : 'Show'} {done.length} done
          </button>
          {showDone && (
            <ul>
              {done.slice(0, 30).map((t) => (
                <Row key={t.id} t={t} project={projectName(t.projectId)} readOnly={s.readOnly} act={act} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- quick add

type When = 'none' | 'hour' | 'evening' | 'tomorrow' | 'pick';

function QuickAdd({ projects, onAdd }: { projects: RemindersSnapshot['projects']; onAdd: (r: RemindersRequest) => Promise<void> }) {
  const [text, setText] = useState('');
  const [when, setWhen] = useState<When>('none');
  const [picked, setPicked] = useState('');
  const [projectId, setProjectId] = useState('');
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const expanded = focused || text.length > 0;

  const submit = async () => {
    if (!text.trim()) return;
    const due = dueFor(when, picked);
    if (when === 'pick' && !due) return;
    await onAdd({ action: 'add', text, projectId: projectId || undefined, due });
    setText('');
    setWhen('none');
    setPicked('');
    input.current?.focus();
  };

  return (
    <div
      className={`glass quick ${expanded ? 'open' : ''}`}
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setFocused(false)}
    >
      <input
        ref={input}
        value={text}
        placeholder="Add a to-do or reminder…"
        aria-label="New to-do"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void submit()}
      />
      {expanded && (
        <>
          <div className="chips" role="group" aria-label="Remind me">
            {(
              [
                ['none', 'No time'],
                ['hour', 'In 1 hour'],
                ['evening', eveningLabel()],
                ['tomorrow', 'Tomorrow 9 AM'],
                ['pick', 'Pick…'],
              ] as [When, string][]
            ).map(([w, label]) => (
              <button key={w} className={`chip ${when === w ? 'on' : ''}`} aria-pressed={when === w} onClick={() => setWhen(w)}>
                {label}
              </button>
            ))}
          </div>
          {when === 'pick' && <input type="datetime-local" value={picked} aria-label="Reminder time" onChange={(e) => setPicked(e.target.value)} />}
          <div className="quick-foot">
            <select value={projectId} aria-label="Project" onChange={(e) => setProjectId(e.target.value)}>
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button className="primary" disabled={!text.trim() || (when === 'pick' && !picked)} onClick={() => void submit()}>
              Add
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function dueFor(when: When, picked: string): string | undefined {
  const d = new Date();
  switch (when) {
    case 'none':
      return undefined;
    case 'hour':
      return new Date(Date.now() + 3_600_000).toISOString();
    case 'evening':
      if (d.getHours() >= 18) d.setDate(d.getDate() + 1);
      d.setHours(18, 0, 0, 0);
      return d.toISOString();
    case 'tomorrow':
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d.toISOString();
    case 'pick':
      return picked ? new Date(picked).toISOString() : undefined;
  }
}

const eveningLabel = () => (new Date().getHours() >= 18 ? 'Tomorrow 6 PM' : 'Today 6 PM');

// ---------------------------------------------------------------- row

function Row({ t, project, readOnly, act }: { t: Item; project?: string; readOnly: boolean; act: (r: RemindersRequest) => Promise<void> }) {
  const overdue = !t.done && t.due && Date.parse(t.due) <= Date.now();
  const openRun = useContext(OpenRun);
  const look = t.runStatus ? STATUS_LOOK[t.runStatus] : undefined;
  return (
    <li className={`todo ${t.done ? 'is-done' : ''} ${overdue ? 'overdue' : ''}`}>
      <button
        className="check"
        role="checkbox"
        aria-checked={t.done}
        aria-label={t.done ? `Mark "${t.text}" not done` : `Mark "${t.text}" done`}
        onClick={() => act({ action: 'update', id: t.id, patch: { done: !t.done } })}
      >
        {t.done ? '✓' : ''}
      </button>
      <div className="todo-text">
        <span className="todo-title">{t.text}</span>
        <span className="todo-meta">
          {t.due && <span className={overdue ? 'late' : ''}>{formatDue(t.due, t.done)}</span>}
          {t.due && project && ' · '}
          {project && <span>{project}</span>}
          {t.runId && look && (
            <button className="run-link" onClick={() => openRun(t.runId!)}>
              <span className={`dot ${look[0]}`} aria-hidden="true" /> {look[1]}
            </button>
          )}
        </span>
      </div>
      <div className="todo-actions">
        {!t.done && overdue && (
          <button className="quiet" title="Remind me again in 10 minutes" onClick={() => act({ action: 'update', id: t.id, patch: { due: new Date(Date.now() + 600_000).toISOString() } })}>
            Snooze
          </button>
        )}
        {!t.done && !readOnly && project && !t.runId && (
          <button className="quiet start" title={`Start this as a task for ${project}'s agent`} onClick={() => act({ action: 'start', id: t.id })}>
            ▶
          </button>
        )}
        <button className="quiet remove" title="Delete" aria-label={`Delete "${t.text}"`} onClick={() => act({ action: 'remove', id: t.id })}>
          ✕
        </button>
      </div>
    </li>
  );
}

function formatDue(iso: string, done: boolean): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const diffMin = Math.round((d.getTime() - Date.now()) / 60_000);
  if (!done && diffMin <= 0) {
    const ago = -diffMin;
    if (ago < 1) return 'Due now';
    if (ago < 60) return `${ago} min overdue`;
    if (ago < 24 * 60) return `Due at ${time}`;
  }
  const today = new Date();
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  if (sameDay(d, today)) return time;
  if (sameDay(d, tomorrow)) return `Tomorrow ${time}`;
  const inWeek = Math.abs(d.getTime() - today.getTime()) < 6 * 86_400_000;
  return `${d.toLocaleDateString([], inWeek ? { weekday: 'short' } : { month: 'short', day: 'numeric' })} ${time}`;
}

const CSS = `
.rm { padding: 10px 12px 24px; display: flex; flex-direction: column; gap: 10px; max-width: 560px; }
.quick { padding: 8px; border-radius: 14px; }
.quick > input { border: none; background: transparent; padding: 6px 8px; }
.quick > input:focus-visible { outline: none; }
.quick.open { background: var(--pane-strong); }
.quick input[type="datetime-local"] { margin-top: 6px; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 2px 0; }
.chip { padding: 3px 10px; font-size: 11.5px; border-radius: 999px; background: rgba(255, 255, 255, 0.5); }
.chip.on { background: var(--fern); border-color: var(--fern); color: #fff; }
.quick-foot { display: flex; gap: 6px; margin-top: 8px; }
.quick-foot select { flex: 1; min-width: 0; }

.empty { margin: 6px 4px; font-size: 12px; line-height: 1.5; }
.group h3 { font-family: var(--sans); font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--lichen); margin: 4px 6px 4px; }
.g-due h3 { color: var(--waiting); }
.group ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 1px; }

.todo { display: flex; align-items: flex-start; gap: 9px; padding: 6px 6px; border-radius: 10px; }
.todo:hover { background: rgba(255, 255, 255, 0.55); }
.todo.overdue { background: rgba(160, 130, 58, 0.09); }
.check { flex: none; width: 17px; height: 17px; padding: 0; margin-top: 1px; border-radius: 50%; border: 1.5px solid rgba(47, 107, 79, 0.45); background: transparent; font-size: 10px; line-height: 1; color: #fff; display: grid; place-items: center; }
.check:hover { border-color: var(--fern); background: rgba(47, 107, 79, 0.1); }
.is-done .check { background: var(--fern); border-color: var(--fern); }
.todo-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.todo-title { line-height: 1.35; word-wrap: break-word; }
.is-done .todo-title { color: var(--lichen); text-decoration: line-through; text-decoration-color: rgba(102, 120, 109, 0.5); }
.todo-meta { font-size: 11.5px; color: var(--lichen); display: flex; flex-wrap: wrap; align-items: center; gap: 0 4px; }
.late { color: var(--waiting); font-weight: 600; }
.run-link { padding: 0 6px; font-size: 11.5px; border: none; background: transparent; color: var(--moss); display: inline-flex; align-items: center; gap: 5px; }
.run-link:hover { text-decoration: underline; background: transparent; }
.todo-actions { display: flex; gap: 0; flex: none; opacity: 0; transition: opacity 0.15s; }
.todo:hover .todo-actions, .todo:focus-within .todo-actions, .todo.overdue .todo-actions { opacity: 1; }
.todo-actions button { padding: 2px 7px; font-size: 12px; }
.start { color: var(--fern); }
.done-toggle { font-size: 11.5px; margin: 2px 0 4px; }
button { white-space: nowrap; }
`;

export const REMINDERS_CSS = scope(CSS, '.rm');
