import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import { fileStamp, readJsonEdited, writeJsonAtomic } from './fsutil';
import { HarnessPaths } from './paths';
import { nowIso } from './types';

/** A to-do; with `due` set it is also a reminder that pops up at that time (spec §4.13). */
export interface Todo {
  id: string;
  text: string;
  projectId?: string;
  /** ISO time the reminder fires. */
  due?: string;
  done: boolean;
  createdAt: string;
  doneAt?: string;
  /** Set once the reminder has been shown, so it fires only once. */
  notifiedAt?: string;
  /** Run started from this to-do with ▶ (directly, or by the Chief of Staff). */
  runId?: string;
  /** When ▶ handed it to the Chief of Staff; cleared once a run is linked. */
  sentAt?: string;
  /** The run whose finished result ticked this off, so unticking it by hand sticks. */
  closedBy?: string;
  /** A focus block (spec §3.3, US-23): time set aside from `due` to `end`. It never pops up as a reminder. */
  kind?: 'focus';
  /** ISO end of a focus block. */
  end?: string;
  /** Who added it, when not the user: 'cos' (the Chief of Staff) or 'run:<runId>' (a task's agent). */
  by?: string;
}

interface TodosFile {
  version: 1;
  todos: Todo[];
}

export type TodoPatch = Partial<Pick<Todo, 'text' | 'projectId' | 'due' | 'done' | 'runId' | 'end' | 'sentAt' | 'closedBy'>>;

/** To-dos and reminders in ~/MetaHarness/todos.json, shared by every window. */
export class TodoStore extends EventEmitter {
  private todos: Todo[] = [];
  private stamp = '';

  constructor(private readonly paths: HarnessPaths) {
    super();
    this.reload();
  }

  /** Re-read when another window has written the file. If it doesn't parse (a hand edit in progress), keep what we have. */
  reload(): void {
    const stamp = fileStamp(this.paths.todosFile);
    const file = readJsonEdited<TodosFile>(this.paths.todosFile, { version: 1, todos: [] });
    if (!file || !Array.isArray(file.todos)) return;
    this.todos = file.todos;
    this.stamp = stamp;
    this.emit('change');
  }

  /** Reload only if someone else (another window, an editor) has written the file. */
  reloadIfChanged(): boolean {
    if (fileStamp(this.paths.todosFile) === this.stamp) return false;
    const before = this.stamp;
    this.reload();
    return this.stamp !== before;
  }

  get file(): string {
    return this.paths.todosFile;
  }

  list(): Todo[] {
    return [...this.todos];
  }

  get(id: string): Todo | undefined {
    return this.todos.find((t) => t.id === id);
  }

  add(input: { text: string; projectId?: string; due?: string; kind?: 'focus'; end?: string; by?: string }): Todo {
    const text = input.text.trim();
    if (!text) throw new Error(input.kind === 'focus' ? 'Say what the focus block is for.' : 'Write what the to-do is.');
    const todo: Todo = { id: randomUUID(), text, done: false, createdAt: nowIso() };
    if (input.projectId) todo.projectId = input.projectId;
    if (input.by) todo.by = input.by;
    if (input.due) todo.due = validDue(input.due);
    if (input.kind === 'focus') {
      if (!todo.due || !input.end) throw new Error('A focus block needs a start and an end.');
      todo.kind = 'focus';
      todo.end = validDue(input.end);
      if (Date.parse(todo.end) <= Date.parse(todo.due)) throw new Error('A focus block has to end after it starts.');
    }
    this.todos.push(todo);
    this.save();
    return todo;
  }

  update(id: string, patch: TodoPatch): Todo {
    const todo = this.get(id);
    if (!todo) throw new Error('That to-do no longer exists.');
    if (patch.text !== undefined) {
      if (!patch.text.trim()) throw new Error('Write what the to-do is.');
      todo.text = patch.text.trim();
    }
    if ('projectId' in patch) setOrDelete(todo, 'projectId', patch.projectId || undefined);
    if ('due' in patch) {
      setOrDelete(todo, 'due', patch.due ? validDue(patch.due) : undefined);
      delete todo.notifiedAt; // a new time fires again
    }
    if (patch.done !== undefined && patch.done !== todo.done) {
      todo.done = patch.done;
      setOrDelete(todo, 'doneAt', patch.done ? nowIso() : undefined);
    }
    if (patch.runId !== undefined) todo.runId = patch.runId;
    if ('sentAt' in patch) setOrDelete(todo, 'sentAt', patch.sentAt || undefined);
    if (patch.closedBy !== undefined) todo.closedBy = patch.closedBy;
    if (patch.end !== undefined && todo.kind === 'focus') todo.end = validDue(patch.end);
    if (todo.kind === 'focus' && (!todo.due || !todo.end || Date.parse(todo.end) <= Date.parse(todo.due))) {
      throw new Error('A focus block has to end after it starts.');
    }
    this.save();
    return todo;
  }

  remove(id: string): void {
    this.todos = this.todos.filter((t) => t.id !== id);
    this.save();
  }

  /** Open reminders whose time has come and that haven't been shown yet. */
  due(now = Date.now()): Todo[] {
    return this.todos.filter((t) => !t.done && t.kind !== 'focus' && t.due && !t.notifiedAt && Date.parse(t.due) <= now);
  }

  markNotified(ids: string[]): void {
    if (!ids.length) return;
    const at = nowIso();
    for (const t of this.todos) if (ids.includes(t.id)) t.notifiedAt = at;
    this.save();
  }

  private save(): void {
    writeJsonAtomic(this.paths.todosFile, { version: 1, todos: this.todos } satisfies TodosFile);
    this.stamp = fileStamp(this.paths.todosFile);
    this.emit('saved');
    this.emit('change');
  }
}

function validDue(due: string): string {
  const ms = Date.parse(due);
  if (Number.isNaN(ms)) throw new Error(`Not a time: ${due}`);
  return new Date(ms).toISOString();
}

function setOrDelete<K extends keyof Todo>(todo: Todo, key: K, value: Todo[K] | undefined): void {
  if (value === undefined) delete todo[key];
  else todo[key] = value;
}
