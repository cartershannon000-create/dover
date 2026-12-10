import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Todo } from '../src/core/todos';
import type { RunStatus } from '../src/core/types';
import { dayKey, focusMinutes, onDay, weekDays, type Day } from '../src/core/week';
import { describeCron, parseCron } from '../src/core/cron';
import type { RemindersRequest, RemindersSnapshot, ScheduleView, ToReminders } from '../src/ui/remindersView';
import { channel, requester, scope } from './bridge';
import { STATUS_LOOK } from './glass';
import { parseWhen } from '../src/core/when';
import { useCosName } from './appearance';
import { Dropdown } from './menu';
import { OpenRun } from './workspace';

const ch = channel<ToReminders, unknown>('reminders');
const req = requester<RemindersRequest>(ch);

type Item = Todo & { runStatus?: RunStatus; packetId?: string; byPacket?: string };

/** How long a to-do shows "With the Chief of Staff" before ▶ comes back, in case it went nowhere. */
const SENT_MS = 15 * 60_000;

export function RemindersApp() {
  const [s, setS] = useState<RemindersSnapshot>();
  const [error, setError] = useState<string>();
  const [showDone, setShowDone] = useState(false);
  const [weekOffset, setWeekOffset] = useState(0);
  const [dayFilter, setDayFilter] = useState<string>();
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
        if (r.action === 'startDirect' && typeof value === 'string') openRun(value);
      },
      (e: Error) => setError(e.message),
    );
  const projectName = (id?: string) => s.projects.find((p) => p.id === id)?.name;

  const now = Date.now();
  const endOfToday = new Date().setHours(23, 59, 59, 999);
  const isFocus = (t: Item) => t.kind === 'focus';
  // Focus blocks that are over drop out of the list; the week strip still shows them.
  const open = s.todos.filter((t) => !t.done && !(isFocus(t) && t.end && Date.parse(t.end) <= now));
  const tasks = open.filter((t) => !isFocus(t));
  const blocks = open.filter(isFocus);
  const byDue = (a: Item, b: Item) => Date.parse(a.due!) - Date.parse(b.due!);
  const upcoming = (t: Item) => t.due && Date.parse(t.due) > now;
  const groups: [string, string, Item[]][] = [
    ['focus', 'Focusing now', blocks.filter((t) => !upcoming(t))],
    ['due', 'Due now', tasks.filter((t) => t.due && Date.parse(t.due) <= now).sort(byDue)],
    ['today', 'Today', open.filter((t) => upcoming(t) && Date.parse(t.due!) <= endOfToday).sort(byDue)],
    ['later', 'Later', open.filter((t) => upcoming(t) && Date.parse(t.due!) > endOfToday).sort(byDue)],
    ['anytime', 'Anytime', tasks.filter((t) => !t.due).sort((a, b) => a.createdAt.localeCompare(b.createdAt))],
  ];
  const days = weekDays(now, weekOffset);
  const selected = dayFilter ? days.find((d) => d.key === dayFilter) ?? weekDays(Date.parse(`${dayFilter}T12:00:00`)).find((d) => d.key === dayFilter) : undefined;
  const dayItems = selected ? s.todos.filter((t) => onDay(t, selected)).sort(byDue) : [];
  const done = s.todos.filter((t) => t.done && !isFocus(t)).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));

  return (
    <div className="rm">
      <QuickAdd projects={s.projects} onAdd={(r) => act(r)} />
      {error && (
        <div className="notice error" role="alert" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}

      <WeekStrip
        days={days}
        items={s.todos.filter((t) => !t.done || isFocus(t))}
        offset={weekOffset}
        setOffset={setWeekOffset}
        selected={dayFilter}
        onSelect={(k) => setDayFilter(k === dayFilter ? undefined : k)}
      />

      {selected && (
        <section className="group g-day" aria-label={dayTitle(selected)}>
          <div className="day-head">
            <h3>{dayTitle(selected)}</h3>
            <button className="quiet" onClick={() => setDayFilter(undefined)}>
              Show all
            </button>
          </div>
          {dayItems.length ? (
            <ul>
              {dayItems.map((t) => (
                <Row key={t.id} t={t} project={projectName(t.projectId)} readOnly={s.readOnly} act={act} />
              ))}
            </ul>
          ) : (
            <p className="empty muted">Nothing on this day. Add a to-do with a time, or a focus block.</p>
          )}
        </section>
      )}

      {!selected && open.length === 0 && (
        <p className="empty muted">
          Nothing to remember yet. Add a to-do above. Give it a time and it pops up as a reminder; give it a project and ▶ hands it to the Chief of Staff, which plans the work and starts an agent.
        </p>
      )}

      {!selected && groups.map(([key, label, items]) =>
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

      {!selected && done.length > 0 && (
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

      {!selected && <Schedules schedules={s.schedules} projects={s.projects} readOnly={s.readOnly} act={act} projectName={projectName} />}
      {!selected && s.projects.length > 0 && <CloseDay time={s.dailyTime} readOnly={s.readOnly} />}
    </div>
  );
}

// ---------------------------------------------------------------- close day

/** Close Day (D15): write today's summaries now, then open the digest. */
function CloseDay({ time, readOnly }: { time?: string; readOnly: boolean }) {
  const [state, setState] = useState<{ busy?: boolean; said?: string; error?: string }>({});
  const close = () => {
    setState({ busy: true });
    req({ action: 'closeDay' }).then(
      (v) => {
        const r = v as { files: string[]; digest?: string };
        setState({ said: r.digest ? `Wrote summaries for ${r.files.length} project${r.files.length === 1 ? '' : 's'} and the day's digest.` : 'Nothing finished today, so there is nothing to sum up yet.' });
      },
      (e: Error) => setState({ error: e.message }),
    );
  };
  return (
    <section className="group g-close" aria-label="End of day">
      <div className="day-head">
        <h3>End of day</h3>
        <button className="close-day" disabled={readOnly || state.busy} onClick={close} title="Summarise what finished today, per project and across projects">
          {state.busy ? 'Writing…' : 'Close day'}
        </button>
      </div>
      <p className="muted close-note" role="status">
        {state.error ?? state.said ?? `Summaries of the day's finished work are written at ${time || '18:00'}, or now with Close day. The Chief of Staff starts tomorrow from the digest.`}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- schedules

type Repeat = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom';

function cronFor(repeat: Repeat, time: string, weekday: number, custom: string): string {
  const [h, m] = (time || '09:00').split(':').map(Number);
  switch (repeat) {
    case 'daily':
      return `${m} ${h} * * *`;
    case 'weekdays':
      return `${m} ${h} * * 1-5`;
    case 'weekly':
      return `${m} ${h} * * ${weekday}`;
    case 'monthly':
      return `${m} ${h} 1 * *`;
    case 'custom':
      return custom.trim();
  }
}

function Schedules(props: {
  schedules: ScheduleView[];
  projects: RemindersSnapshot['projects'];
  readOnly: boolean;
  act: (r: RemindersRequest) => Promise<void>;
  projectName: (id?: string) => string | undefined;
}) {
  const { schedules, projects, readOnly, act, projectName } = props;
  const [adding, setAdding] = useState(false);
  const openRun = useContext(OpenRun);
  return (
    <section className="group g-sched" aria-label="Schedules">
      <div className="day-head">
        <h3>Schedules</h3>
        {!adding && projects.length > 0 && (
          <button className="quiet" onClick={() => setAdding(true)}>
            + New
          </button>
        )}
      </div>
      {adding && <ScheduleForm projects={projects} onCancel={() => setAdding(false)} onSave={(r) => act(r).then(() => setAdding(false))} />}
      {schedules.length === 0 && !adding && (
        <p className="empty muted">
          {projects.length ? 'Repeat a task on a timetable, like "every weekday at 9:00, update dependencies". Runs start while Meta-Harness is open; a missed one runs once when it next opens.' : 'Add a project first; a schedule starts tasks in a project.'}
        </p>
      )}
      <ul>
        {schedules.map((sc) => {
          const look = sc.lastRunStatus ? STATUS_LOOK[sc.lastRunStatus] : undefined;
          return (
            <li key={sc.id} className={`todo sched ${sc.enabled ? '' : 'off'}`}>
              <button
                className={`switch ${sc.enabled ? 'on' : ''}`}
                role="switch"
                aria-checked={sc.enabled}
                aria-label={`${sc.enabled ? 'Pause' : 'Resume'} "${sc.title}"`}
                title={sc.enabled ? 'On: click to pause' : 'Paused: click to turn on'}
                onClick={() => act({ action: 'updateSchedule', id: sc.id, patch: { enabled: !sc.enabled } })}
              >
                <i />
              </button>
              <div className="todo-text">
                <span className="todo-title">{sc.title}</span>
                <span className="todo-meta">
                  <span>{sc.when}</span>
                  {projectName(sc.projectId) && <span>· {projectName(sc.projectId)}</span>}
                  {sc.enabled && sc.next && <span>· next {formatDue(sc.next, false)}</span>}
                  {!sc.enabled && <span>· paused</span>}
                  {sc.lastRunId && look && (
                    <button className="run-link" onClick={() => openRun(sc.lastRunId!)}>
                      <span className={`dot ${look[0]}`} aria-hidden="true" /> {look[1]}
                    </button>
                  )}
                </span>
              </div>
              <div className="todo-actions">
                {!readOnly && (
                  <button className="quiet start" title="Start this task now" aria-label={`Run "${sc.title}" now`} onClick={() => act({ action: 'runSchedule', id: sc.id })}>
                    ▶
                  </button>
                )}
                <button className="quiet remove" title="Delete schedule" aria-label={`Delete schedule "${sc.title}"`} onClick={() => act({ action: 'removeSchedule', id: sc.id })}>
                  ✕
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ScheduleForm(props: { projects: RemindersSnapshot['projects']; onCancel: () => void; onSave: (r: RemindersRequest) => Promise<void> }) {
  const { projects } = props;
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [intent, setIntent] = useState('');
  const [repeat, setRepeat] = useState<Repeat>('weekdays');
  const [time, setTime] = useState('09:00');
  const [weekday, setWeekday] = useState(1);
  const [custom, setCustom] = useState('0 9 * * 1-5');
  const cron = cronFor(repeat, time, weekday, custom);
  const words = describeCron(cron);
  let cronError = '';
  try {
    parseCron(cron);
  } catch (err) {
    cronError = (err as Error).message;
  }
  const valid = !!projectId && !!title.trim() && !!intent.trim() && !cronError;
  return (
    <div className="glass sched-form">
      <label className="field-label">Project</label>
      <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <label className="field-label">Title</label>
      <input value={title} placeholder="Update dependencies" onChange={(e) => setTitle(e.target.value)} />
      <label className="field-label">What should the agent do each time?</label>
      <textarea rows={3} value={intent} placeholder="Update outdated npm dependencies, run the tests, and commit if they pass." onChange={(e) => setIntent(e.target.value)} />
      <label className="field-label">When</label>
      <div className="span">
        <select value={repeat} aria-label="Repeat" onChange={(e) => setRepeat(e.target.value as Repeat)}>
          <option value="daily">Every day</option>
          <option value="weekdays">Weekdays</option>
          <option value="weekly">Every week on…</option>
          <option value="monthly">Monthly, on the 1st</option>
          <option value="custom">Custom (cron)</option>
        </select>
        {repeat === 'weekly' && (
          <select value={weekday} aria-label="Day" onChange={(e) => setWeekday(Number(e.target.value))}>
            {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => (
              <option key={d} value={i}>
                {d}
              </option>
            ))}
          </select>
        )}
        {repeat === 'custom' ? (
          <input className="mono" value={custom} aria-label="Cron" placeholder="min hour day month weekday" onChange={(e) => setCustom(e.target.value)} />
        ) : (
          <input type="time" value={time} aria-label="Time" onChange={(e) => setTime(e.target.value)} />
        )}
      </div>
      <p className={`small-hint ${cronError ? 'late' : 'muted'}`}>{cronError || words}</p>
      <div className="quick-foot">
        <span style={{ flex: 1 }} />
        <button className="quiet" onClick={props.onCancel}>
          Cancel
        </button>
        <button className="primary" disabled={!valid} onClick={() => void props.onSave({ action: 'addSchedule', schedule: { projectId, title, intent, cron } })}>
          Add schedule
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- week strip

function dayTitle(d: Day): string {
  const today = dayKey(Date.now());
  const tomorrow = dayKey(Date.now() + 86_400_000);
  const label = new Date(d.start).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  return d.key === today ? `Today · ${label}` : d.key === tomorrow ? `Tomorrow · ${label}` : label;
}

function WeekStrip(props: { days: Day[]; items: Item[]; offset: number; setOffset: (n: number) => void; selected?: string; onSelect: (key: string) => void }) {
  const { days, items, offset, setOffset, selected, onSelect } = props;
  const today = dayKey(Date.now());
  const first = new Date(days[0].start);
  const last = new Date(days[6].start);
  const range =
    offset === 0
      ? 'This week'
      : offset === 1
        ? 'Next week'
        : offset === -1
          ? 'Last week'
          : `${first.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${last.toLocaleDateString([], { month: first.getMonth() === last.getMonth() ? undefined : 'short', day: 'numeric' })}`;
  return (
    <section className="week" aria-label="Week">
      <div className="week-head">
        <button className="quiet" aria-label="Previous week" onClick={() => setOffset(offset - 1)}>
          ‹
        </button>
        <button className="quiet week-range" title="Back to this week" onClick={() => setOffset(0)}>
          {range}
        </button>
        <button className="quiet" aria-label="Next week" onClick={() => setOffset(offset + 1)}>
          ›
        </button>
      </div>
      <div className="days" role="group" aria-label="Days">
        {days.map((d) => {
          const todos = items.filter((t) => t.kind !== 'focus' && onDay(t, d)).length;
          const focus = focusMinutes(items, d);
          const date = new Date(d.start);
          const label = `${date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}: ${todos} to-do${todos === 1 ? '' : 's'}${focus ? `, ${hours(focus)} focus` : ''}`;
          return (
            <button
              key={d.key}
              className={`day ${d.key === today ? 'today' : ''} ${d.key === selected ? 'on' : ''} ${d.end <= Date.now() ? 'past' : ''}`}
              aria-pressed={d.key === selected}
              aria-label={label}
              title={label}
              onClick={() => onSelect(d.key)}
            >
              <span className="dow">{date.toLocaleDateString([], { weekday: 'narrow' })}</span>
              <span className="dnum">{date.getDate()}</span>
              <span className="marks" aria-hidden="true">
                {Array.from({ length: Math.min(todos, 3) }, (_, i) => (
                  <i key={i} className="mark" />
                ))}
              </span>
              <span className="focusbar" aria-hidden="true">
                <i style={{ width: `${Math.min(100, (focus / 240) * 100)}%` }} />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

const hours = (min: number) => (min % 60 ? `${(min / 60).toFixed(1)} h` : `${min / 60} h`);

// ---------------------------------------------------------------- quick add

type When = 'auto' | 'none' | 'hour' | 'evening' | 'tomorrow' | 'pick';

function QuickAdd({ projects, onAdd }: { projects: RemindersSnapshot['projects']; onAdd: (r: RemindersRequest) => Promise<void> }) {
  const [text, setText] = useState('');
  const [when, setWhen] = useState<When>('auto');
  const [picked, setPicked] = useState('');
  const [projectId, setProjectId] = useState('');
  const [focused, setFocused] = useState(false);
  const [mode, setMode] = useState<'todo' | 'focus'>('todo');
  const [block, setBlock] = useState(defaultBlock);
  const input = useRef<HTMLInputElement>(null);
  const expanded = focused || text.length > 0;

  // Words in the box set the time ("Call Dana tomorrow 3pm", "deep work 2-4pm") and the project
  // ("#api-core"), unless a chip below says otherwise.
  const tag = /(?:^|\s)#([\w.-]+)/.exec(text);
  const tagged = tag ? projects.find((p) => p.id.toLowerCase() === tag[1].toLowerCase() || p.name.toLowerCase() === tag[1].toLowerCase()) : undefined;
  const plain = tagged && tag ? text.replace(tag[0], ' ').replace(/\s+/g, ' ').trim() : text;
  const parsed = useMemo(() => (mode === 'todo' && when === 'auto' && plain.trim() ? parseWhen(plain) : undefined), [plain, mode, when]);
  const auto = parsed?.due ? parsed : undefined;
  const project = projectId || tagged?.id || '';

  const focusSpan = () => {
    const start = new Date(`${block.day}T${block.from}`);
    const end = new Date(`${block.day}T${block.to}`);
    return Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start ? undefined : { due: start.toISOString(), end: end.toISOString() };
  };
  const submit = async () => {
    if (!text.trim()) return;
    if (mode === 'focus') {
      const span = focusSpan();
      if (!span) return;
      await onAdd({ action: 'add', text: plain, projectId: project || undefined, kind: 'focus', ...span });
      setText('');
      input.current?.focus();
      return;
    }
    if (auto?.end) await onAdd({ action: 'add', text: auto.text, projectId: project || undefined, kind: 'focus', due: auto.due, end: auto.end });
    else if (auto) await onAdd({ action: 'add', text: auto.text, projectId: project || undefined, due: auto.due });
    else {
      const due = dueFor(when, picked);
      if (when === 'pick' && !due) return;
      await onAdd({ action: 'add', text: plain, projectId: project || undefined, due });
    }
    setText('');
    setWhen('auto');
    setProjectId('');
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
        placeholder={mode === 'focus' ? 'What is this focus time for?' : 'Add a to-do… “Call Dana fri 3pm”'}
        aria-label="New to-do"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void submit()}
      />
      {expanded && (
        <>
          <div className="kind" role="group" aria-label="Kind">
            <button className={`chip ${mode === 'todo' ? 'on' : ''}`} aria-pressed={mode === 'todo'} onClick={() => setMode('todo')}>
              To-do
            </button>
            <button className={`chip ${mode === 'focus' ? 'on' : ''}`} aria-pressed={mode === 'focus'} onClick={() => (setMode('focus'), setBlock(defaultBlock()))}>
              Focus block
            </button>
          </div>
          {mode === 'focus' ? (
            <div className="span" role="group" aria-label="Focus time">
              <input type="date" value={block.day} aria-label="Day" onChange={(e) => setBlock({ ...block, day: e.target.value })} />
              <input type="time" value={block.from} aria-label="From" onChange={(e) => setBlock({ ...block, from: e.target.value })} />
              <span className="muted">to</span>
              <input type="time" value={block.to} aria-label="To" onChange={(e) => setBlock({ ...block, to: e.target.value })} />
            </div>
          ) : (
          <>
          <div className="chips" role="group" aria-label="Remind me">
            {auto && (
              <button className="chip on detected" aria-pressed="true" title={`Read from “${auto.phrase ?? ''}”. Click to keep the words as text`} onClick={() => setWhen('none')}>
                <ClockIcon /> {auto.end ? formatSpan(auto.due!, auto.end) : formatDue(auto.due!, false)}
                <span className="chip-x" aria-hidden="true">
                  ×
                </span>
              </button>
            )}
            {(
              [
                ['none', 'No time'],
                ['hour', 'In 1 hour'],
                ['evening', eveningLabel()],
                ['tomorrow', 'Tomorrow 9 AM'],
                ['pick', 'Pick…'],
              ] as [When, string][]
            )
              .filter(([w]) => !(auto && w === 'none'))
              .map(([w, label]) => (
              <button key={w} className={`chip ${when === w || (w === 'none' && when === 'auto' && !auto) ? 'on' : ''}`} aria-pressed={when === w} onClick={() => setWhen(when === w && w !== 'none' ? 'auto' : w)}>
                {label}
              </button>
            ))}
          </div>
          {when === 'pick' && <input type="datetime-local" value={picked} aria-label="Reminder time" onChange={(e) => setPicked(e.target.value)} />}
          </>
          )}
          <div className="quick-foot">
            <Dropdown
              label="Project"
              align="left"
              className="project-dd"
              value={projects.find((p) => p.id === project)?.name ?? 'No project'}
              groups={[
                {
                  key: 'projects',
                  items: [
                    { key: '', label: 'No project', selected: !project, onSelect: () => setProjectId('') },
                    ...projects.map((p) => ({ key: p.id, label: p.name, hint: `#${p.id}`, selected: project === p.id, onSelect: () => setProjectId(p.id) })),
                  ],
                },
              ]}
            />
            <span className="quick-spacer" />
            <button className="primary" disabled={!plain.trim() || (mode === 'todo' ? when === 'pick' && !picked : !focusSpan())} onClick={() => void submit()}>
              {mode === 'focus' || auto?.end ? 'Add block' : 'Add'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ClockIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true" style={{ marginRight: 4, verticalAlign: '-1px' }}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 4.5V8l2.5 1.5" />
    </svg>
  );
}

function dueFor(when: When, picked: string): string | undefined {
  const d = new Date();
  switch (when) {
    case 'auto':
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

/** Next full hour to two hours later, today (or tomorrow morning when the day is nearly over). */
function defaultBlock(): { day: string; from: string; to: string } {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  if (d.getHours() >= 21 || d.getHours() < 7) {
    if (d.getHours() >= 21) d.setDate(d.getDate() + 1);
    d.setHours(9);
  }
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
  return { day: dayKey(d), from: hh(d.getHours()), to: hh(Math.min(d.getHours() + 2, 23)) };
}

const eveningLabel = () => (new Date().getHours() >= 18 ? 'Tomorrow 6 PM' : 'Today 6 PM');

// ---------------------------------------------------------------- row

function Row({ t, project, readOnly, act }: { t: Item; project?: string; readOnly: boolean; act: (r: RemindersRequest) => Promise<void> }) {
  const overdue = !t.done && t.due && Date.parse(t.due) <= Date.now();
  const openRun = useContext(OpenRun);
  const look = t.runStatus ? STATUS_LOOK[t.runStatus] : undefined;
  const [menu, setMenu] = useState(false);
  const cosName = useCosName();
  const sent = !t.runId && !!t.sentAt && Date.now() - Date.parse(t.sentAt) < SENT_MS;
  if (t.kind === 'focus') return <FocusRow t={t} project={project} act={act} />;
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
          {t.by === 'cos' && (
            <span className="by-badge" title={`Added by ${cosName}`}>
              <span className="by-mark" aria-hidden="true">
                ✦
              </span>{' '}
              {cosName}
            </span>
          )}
          {t.by?.startsWith('run:') && (
            <button className="run-link by-badge" title="Added by a task's agent: open its conversation" onClick={() => openRun(t.by!.slice(4))}>
              From {t.byPacket ? `#${t.byPacket}` : 'a task'}
            </button>
          )}
          {t.by && (t.due || project) && ' · '}
          {t.due && <span className={overdue ? 'late' : ''}>{formatDue(t.due, t.done)}</span>}
          {t.due && project && ' · '}
          {project && <span>{project}</span>}
          {t.runId && look && (
            <button className="run-link" title={t.packetId ? `Packet ${t.packetId}: open its run` : 'Open its run'} onClick={() => openRun(t.runId!)}>
              <span className={`dot ${look[0]}`} aria-hidden="true" /> {t.packetId ? `#${t.packetId} · ` : ''}
              {look[1]}
            </button>
          )}
          {sent && !t.done && (
            <span className="with-cos">
              <span className="dot live" aria-hidden="true" /> With {cosName}
            </span>
          )}
        </span>
      </div>
      <div className="todo-actions">
        {!t.done && overdue && (
          <button className="quiet" title="Remind me again in 10 minutes" onClick={() => act({ action: 'update', id: t.id, patch: { due: new Date(Date.now() + 600_000).toISOString() } })}>
            Snooze
          </button>
        )}
        {!t.done && !readOnly && project && !t.runId && !sent && (
          <button className="quiet start" title={`Send to ${cosName}: it plans the work for ${project} and starts it`} onClick={() => act({ action: 'start', id: t.id })}>
            ▶
          </button>
        )}
        {!t.done && !readOnly && project && !t.runId && (
          <span className="more">
            <button className="quiet" aria-label={`More actions for "${t.text}"`} aria-expanded={menu} onClick={() => setMenu(!menu)}>
              ⋯
            </button>
            {menu && (
              <div className="menu glass" role="menu" onMouseLeave={() => setMenu(false)}>
                <button role="menuitem" className="quiet" title={`Skip ${cosName}: the to-do text becomes the agent's first message`} onClick={() => (setMenu(false), act({ action: 'startDirect', id: t.id }))}>
                  Start directly with {project}'s agent
                </button>
              </div>
            )}
          </span>
        )}
        <button className="quiet remove" title="Delete" aria-label={`Delete "${t.text}"`} onClick={() => act({ action: 'remove', id: t.id })}>
          ✕
        </button>
      </div>
    </li>
  );
}

function FocusRow({ t, project, act }: { t: Item; project?: string; act: (r: RemindersRequest) => Promise<void> }) {
  const now = Date.now();
  const live = Date.parse(t.due!) <= now && now < Date.parse(t.end!);
  return (
    <li className={`todo focus ${live ? 'live' : ''}`}>
      <span className="focus-mark" aria-hidden="true" />
      <div className="todo-text">
        <span className="todo-title">{t.text}</span>
        <span className="todo-meta">
          <span>{formatSpan(t.due!, t.end!)}</span>
          {project && ' · '}
          {project && <span>{project}</span>}
        </span>
      </div>
      <div className="todo-actions">
        <button className="quiet remove" title="Delete" aria-label={`Delete focus block "${t.text}"`} onClick={() => act({ action: 'remove', id: t.id })}>
          ✕
        </button>
      </div>
    </li>
  );
}

function formatSpan(fromIso: string, toIso: string): string {
  const a = new Date(fromIso);
  const b = new Date(toIso);
  const t = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const now = Date.now();
  if (a.getTime() <= now && now < b.getTime()) return `Until ${t(b)}`;
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  const inWeek = Math.abs(a.getTime() - today.getTime()) < 6 * 86_400_000;
  const day =
    a.toDateString() === today.toDateString()
      ? ''
      : a.toDateString() === tomorrow.toDateString()
        ? 'Tomorrow '
        : `${a.toLocaleDateString([], inWeek ? { weekday: 'short' } : { weekday: 'short', month: 'short', day: 'numeric' })} `;
  return `${day}${t(a)} – ${t(b)}`;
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
.quick { padding: 8px; border-radius: var(--radius); }
.quick > input { border: none; background: transparent; padding: 6px 8px; }
.quick > input:focus-visible { outline: none; }
.quick.open { background: var(--pane-strong); }
.quick input[type="datetime-local"] { margin-top: 6px; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 2px 0; }
.chip { padding: 3px 10px; font-size: 11.5px; border-radius: 999px; background: var(--surface); }
.chip.on { background: var(--fern); border-color: var(--fern); color: var(--on-fern); }
.quick-foot { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
.quick-spacer { flex: 1; }
.by-badge { display: inline-flex; align-items: center; gap: 3px; color: var(--moss); }
.by-mark { display: inline-grid; place-items: center; width: 13px; height: 13px; border-radius: 4px; background: #1c1c1e; color: #fff; font-size: 7.5px; }
.project-dd .dd-trigger { font-size: 12px; padding: 3px 10px 3px 10px; }
.chip.detected { display: inline-flex; align-items: center; }
.chip-x { margin-left: 6px; opacity: 0.7; }

.empty { margin: 6px 4px; font-size: 12px; line-height: 1.5; }

.week { display: flex; flex-direction: column; gap: 4px; }
.week-head { display: flex; align-items: center; justify-content: space-between; }
.week-head button { padding: 2px 8px; font-size: 12px; }
.week-range { font-size: 12px !important; font-weight: 500; color: var(--lichen); }
.days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 3px; }
.day { display: flex; flex-direction: column; align-items: center; gap: 1px; padding: 5px 0 6px; border-radius: 10px; border: 1px solid transparent; background: transparent; font-weight: 400; min-width: 0; }
.day:hover { background: rgba(var(--ink-rgb), 0.04); }
.day.past { opacity: 0.55; }
.day.today { border-color: var(--line-strong); background: var(--surface); }
.day.on { background: var(--fern); border-color: var(--fern); color: var(--on-fern); opacity: 1; }
.dow { font-size: 10.5px; color: var(--lichen); }
.day.on .dow { color: var(--on-fern); opacity: 0.75; }
.dnum { font-size: 14px; font-weight: 450; line-height: 1.2; }
.marks { height: 5px; display: flex; gap: 2px; }
.mark { width: 4px; height: 4px; border-radius: 50%; background: var(--fern); }
.day.on .mark { background: var(--on-fern); }
.focusbar { width: 70%; height: 3px; border-radius: 2px; background: rgba(var(--accent-rgb), 0.1); overflow: hidden; }
.focusbar i { display: block; height: 100%; background: var(--live); border-radius: 2px; }
.day.on .focusbar { background: rgba(var(--surface-rgb), 0.25); }
.day.on .focusbar i { background: var(--on-fern); }
.day-head { display: flex; align-items: center; justify-content: space-between; }
.day-head button { font-size: 11.5px; padding: 2px 8px; }

.kind { display: flex; gap: 4px; margin: 4px 2px 0; }
.g-sched { margin-top: 6px; }
.sched.off .todo-title { color: var(--lichen); }
.switch { flex: none; width: 28px; height: 16px; padding: 0; margin-top: 2px; border-radius: 999px; border: none; background: rgba(var(--accent-rgb), 0.2); position: relative; }
.switch i { position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--surface); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); transition: left 0.15s; }
.switch.on { background: var(--fern); }
.switch.on i { left: 14px; }
.switch:hover { background: rgba(var(--accent-rgb), 0.35); }
.switch.on:hover { background: var(--fern-deep); }
.sched-form { padding: 10px 12px; border-radius: var(--radius); display: flex; flex-direction: column; gap: 4px; background: var(--pane-strong); margin-bottom: 6px; }
.sched-form .field-label { font-size: 11.5px; font-weight: 500; color: var(--lichen); margin-top: 4px; }
.sched-form .span { margin: 0; }
.sched-form .span select { flex: 1 1 0; min-width: 0; }
.sched-form .span input { flex: 1 1 0; min-width: 0; }
.mono { font-family: var(--mono); font-size: 12px; }
.small-hint { margin: 2px 0 0; font-size: 11.5px; }
.span { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 8px 2px 0; }
.span input[type="date"] { flex: 1 1 100%; min-width: 0; }
.span input[type="time"] { flex: 1 1 0; min-width: 0; }
.todo.focus { background: var(--soft); }
.todo.focus.live { background: var(--soft-strong); }
.focus-mark { flex: none; width: 4px; align-self: stretch; min-height: 30px; border-radius: 2px; background: var(--live); margin: 0 6px 0 6px; }
.group h3 { font-family: var(--sans); font-size: 12px; font-weight: 500; color: var(--lichen); margin: 4px 6px 4px; }
.g-due h3 { color: var(--waiting); }
.group ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 1px; }

.todo { display: flex; align-items: flex-start; gap: 9px; padding: 6px 6px; border-radius: 10px; }
.todo:hover { background: rgba(var(--ink-rgb), 0.035); }
.todo.overdue { background: rgba(181, 112, 42, 0.07); }
.check { flex: none; width: 17px; height: 17px; padding: 0; margin-top: 1px; border-radius: 50%; border: 1.5px solid rgba(var(--accent-rgb), 0.45); background: transparent; font-size: 10px; line-height: 1; color: #fff; display: grid; place-items: center; }
.check:hover { border-color: var(--fern); background: rgba(var(--accent-rgb), 0.1); }
.is-done .check { background: var(--fern); border-color: var(--fern); }
.todo-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.todo-title { line-height: 1.35; word-wrap: break-word; }
.is-done .todo-title { color: var(--lichen); text-decoration: line-through; text-decoration-color: rgba(107, 107, 107, 0.5); }
.todo-meta { font-size: 11.5px; color: var(--lichen); display: flex; flex-wrap: wrap; align-items: center; gap: 0 4px; }
.late { color: var(--waiting); font-weight: 500; }
.run-link { padding: 0 6px; font-size: 11.5px; border: none; background: transparent; color: var(--moss); display: inline-flex; align-items: center; gap: 5px; }
.run-link:hover { text-decoration: underline; background: transparent; }
.todo-actions { display: flex; gap: 0; flex: none; opacity: 0; transition: opacity 0.15s; }
.todo:hover .todo-actions, .todo:focus-within .todo-actions, .todo.overdue .todo-actions { opacity: 1; }
.todo-actions button { padding: 2px 7px; font-size: 12px; }
.start { color: var(--fern); }
.close-day { font-size: 12px; padding: 3px 12px; }
.close-note { font-size: 11.5px; margin: 0 6px 6px; line-height: 1.45; }
.todo-actions .more { position: relative; }
.todo-actions .menu { position: absolute; right: 0; top: 24px; z-index: 5; padding: 4px; display: flex; flex-direction: column; min-width: 210px; background: var(--pane-strong); }
.todo-actions .menu button { padding: 6px 10px; text-align: left; border-radius: 8px; }
.todo:has(.menu) .todo-actions { opacity: 1; }
.with-cos { display: inline-flex; align-items: center; gap: 5px; padding: 0 6px; color: var(--moss); }
.done-toggle { font-size: 11.5px; margin: 2px 0 4px; }
button { white-space: nowrap; }
`;

export const REMINDERS_CSS = scope(CSS, '.rm');
