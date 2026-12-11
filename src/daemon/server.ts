import * as fs from 'fs';
import * as net from 'net';
import type { ProjectRegistry } from '../core/registry';
import type { Supervisor } from '../core/supervisor';
import type { TodoStore } from '../core/todos';
import { ACTIVE_STATUSES } from '../core/types';
import type { ChiefOfStaff } from '../core/cos';
import type { ScheduleStore } from '../core/schedules';
import type { DailySummaries } from '../core/daily';
import { ClientMessage, DaemonMessage, DaemonSettings, HelloReply, METHODS, PROTOCOL, SharedFile, SupervisorMethod, onLines, sendLine } from './protocol';

export interface DaemonServerDeps {
  sup: Supervisor;
  registry: ProjectRegistry;
  todos: TodoStore;
  schedules?: ScheduleStore;
  cos?: ChiefOfStaff;
  daily?: DailySummaries;
  build?: string;
  /** Hash of the daemon code on disk now. A restart asked for while this equals `build` is ignored:
   *  this daemon already runs the newest code, and a window started before a rebuild would otherwise
   *  ask every new daemon to restart, forever. */
  diskBuild?: () => string | undefined;
  log: (m: string) => void;
  /** A window sent its settings (the first hello, or a configuration change). */
  onSettings: (s: DaemonSettings) => void;
  /** Time to go: idle with no windows, or a restart was asked for and no agent is working. */
  onExit: (reason: string) => void;
  /** Exit after this long with no windows and no working agents. */
  idleMs?: number;
  /** How often reminders, idleness and pending restarts are checked. */
  tickMs?: number;
}

interface Client {
  name: string;
  focusedAt: number;
  /** Runs this window has open in terminal mode; closed if the window goes away. */
  interactive: Set<string>;
  hello: boolean;
}

/** The daemon's side of the socket: one Supervisor, any number of windows. */
export class DaemonServer {
  private server?: net.Server;
  private clients = new Map<net.Socket, Client>();
  private runsTimer?: NodeJS.Timeout;
  private tick?: NodeJS.Timeout;
  private idleSince = Date.now();
  private restartPending = false;
  private closingDay = 0;

  /** Daily summaries are made after the server is up (they need the settings windows send). */
  setDaily(daily: DailySummaries): void {
    this.deps.daily = daily;
  }
  private exiting = false;
  private started = false;
  private firstHello?: () => void;
  readonly ready: Promise<void>;

  constructor(private readonly deps: DaemonServerDeps) {
    // Recovery waits for the first window's settings (agent paths, caps), or 3 s.
    this.ready = new Promise((resolve) => {
      this.firstHello = resolve;
      setTimeout(resolve, 3000).unref?.();
    });
    deps.sup.on('change', () => this.scheduleRuns());
    deps.sup.on('event', (runId, ev) => this.broadcast({ event: 'harness', runId, ev }));
    deps.cos?.on('event', (ev) => this.broadcast({ event: 'cos', ev }));
    deps.cos?.on('state', (state) => this.broadcast({ event: 'cosState', state: { ...state, events: undefined } }));
  }

  async listen(socketPath: string): Promise<void> {
    await removeStaleSocket(socketPath);
    this.server = net.createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(socketPath, () => resolve());
    });
    this.server.on('error', (e) => this.deps.log(`server error: ${e.message}`));
    this.tick = setInterval(() => this.onTick(), this.deps.tickMs ?? 30_000);
  }

  close(): void {
    if (this.tick) clearInterval(this.tick);
    if (this.runsTimer) clearTimeout(this.runsTimer);
    for (const sock of this.clients.keys()) sock.destroy();
    this.clients.clear();
    this.server?.close();
  }

  get clientCount(): number {
    return this.clients.size;
  }

  /** Something on disk changed under the daemon's own hand (e.g. reminders marked shown). */
  notifyChanged(what: SharedFile): void {
    this.broadcast({ event: 'changed', what });
  }

  /** Check reminders, idleness and pending restarts now (also runs on a timer). */
  onTick(): void {
    this.deliverReminders();
    const working = this.working();
    if (this.restartPending && !working) return this.exit('restart for an update');
    if (this.clients.size || working) this.idleSince = Date.now();
    else if (Date.now() - this.idleSince > (this.deps.idleMs ?? 10 * 60_000)) this.exit('idle');
  }

  private accept(sock: net.Socket): void {
    const client: Client = { name: '?', focusedAt: 0, interactive: new Set(), hello: false };
    this.clients.set(sock, client);
    this.idleSince = Date.now();
    onLines(sock, (m) => void this.handle(sock, client, m as ClientMessage));
    const gone = () => {
      if (!this.clients.delete(sock)) return;
      // A window that closes takes its terminals with it: return those runs to chat mode.
      for (const runId of client.interactive) this.deps.sup.exitInteractive(runId);
      this.deps.log(`window ${client.name} disconnected (${this.clients.size} left)`);
    };
    sock.on('close', gone);
    sock.on('error', gone);
  }

  private async handle(sock: net.Socket, client: Client, m: ClientMessage): Promise<void> {
    const reply = (msg: DaemonMessage) => sendLine(sock, msg);
    try {
      switch (m.op) {
        case 'hello': {
          if (m.protocol !== PROTOCOL) throw new Error(`Protocol ${m.protocol} not supported (daemon speaks ${PROTOCOL})`);
          client.name = m.client;
          client.hello = true;
          this.deps.onSettings(m.settings);
          this.firstHello?.();
          this.deps.log(`window ${m.client} connected (${this.clients.size} total)`);
          await this.ready;
          const value: HelloReply = { protocol: PROTOCOL, build: this.deps.build, pid: process.pid, runs: this.deps.sup.runs(), paused: this.deps.sup.paused };
          reply({ id: m.id, ok: true, value });
          this.deliverReminders();
          return;
        }
        case 'call': {
          if (!client.hello) throw new Error('Say hello first');
          if (!METHODS.includes(m.method)) throw new Error(`Unknown method ${m.method}`);
          await this.ready;
          const fn = this.deps.sup[m.method as SupervisorMethod] as (...a: unknown[]) => unknown;
          const value = await fn.apply(this.deps.sup, m.args ?? []);
          if (m.method === 'enterInteractive') client.interactive.add(String(m.args[0]));
          if (m.method === 'exitInteractive') client.interactive.delete(String(m.args[0]));
          reply({ id: m.id, ok: true, value });
          return;
        }
        case 'settings':
          this.deps.onSettings(m.settings);
          return reply({ id: m.id, ok: true });
        case 'changed':
          if (m.what === 'projects') this.deps.registry.reload();
          else if (m.what === 'todos') this.deps.todos.reload();
          else this.deps.schedules?.reload();
          this.broadcast({ event: 'changed', what: m.what }, sock);
          if (m.what === 'todos') this.deliverReminders();
          return reply({ id: m.id, ok: true });
        case 'focus':
          client.focusedAt = m.focused ? Date.now() : client.focusedAt;
          if (m.focused) this.deliverReminders();
          return reply({ id: m.id, ok: true });
        case 'cos': {
          const cos = this.deps.cos;
          if (!cos) throw new Error('The Chief of Staff is not available.');
          if (m.action === 'send') cos.send(m.text ?? '');
          else if (m.action === 'intake') cos.intake(m.text ?? '');
          else if (m.action === 'interrupt') cos.interrupt();
          else if (m.action === 'newSession') cos.newSession();
          return reply({ id: m.id, ok: true, value: cos.state() });
        }
        case 'closeDay': {
          if (!this.deps.daily) throw new Error('Daily summaries are not available.');
          this.closingDay++;
          try {
            return reply({ id: m.id, ok: true, value: await this.deps.daily.closeDay(m.day) });
          } finally {
            this.closingDay--;
          }
        }
        case 'restartWhenIdle': {
          if (this.deps.build && this.deps.diskBuild?.() === this.deps.build) {
            this.deps.log('restart asked for, but this daemon already runs the newest code; staying up');
            return reply({ id: m.id, ok: true, value: { working: this.working(), current: true } });
          }
          this.restartPending = true;
          reply({ id: m.id, ok: true, value: { working: this.working() } });
          return this.onTick();
        }
      }
    } catch (err) {
      reply({ id: m.id, ok: false, error: (err as Error).message });
    }
  }

  /** Due reminders go once, to the window used last (spec §4.13); none are lost while no window is open. */
  private deliverReminders(): void {
    const target = [...this.clients].filter(([, c]) => c.hello).sort((a, b) => b[1].focusedAt - a[1].focusedAt)[0];
    if (!target) return;
    this.deps.todos.reloadIfChanged();
    const due = this.deps.todos.due();
    if (!due.length) return;
    this.deps.todos.markNotified(due.map((t) => t.id));
    for (const t of due) sendLine(target[0], { event: 'reminder', todoId: t.id, missed: Date.parse(t.due!) < Date.now() - 2 * 60_000 } satisfies DaemonMessage);
    this.notifyChanged('todos');
  }

  /** An agent is mid-turn or a terminal is open: not a moment to restart. */
  private working(): boolean {
    return this.closingDay > 0 || this.deps.cos?.state().status === 'running' || this.deps.sup.runs().some((r) => ACTIVE_STATUSES.includes(r.status) || r.status === 'interactive');
  }

  private scheduleRuns(): void {
    if (this.runsTimer) return;
    this.runsTimer = setTimeout(() => {
      this.runsTimer = undefined;
      this.broadcast({ event: 'runs', runs: this.deps.sup.runs(), paused: this.deps.sup.paused });
      if (this.restartPending) this.onTick();
    }, 40);
  }

  private broadcast(msg: DaemonMessage, except?: net.Socket): void {
    for (const [sock, c] of this.clients) if (sock !== except && c.hello) sendLine(sock, msg);
  }

  private exit(reason: string): void {
    if (this.exiting) return;
    this.exiting = true;
    this.deps.log(`exiting: ${reason}`);
    this.broadcast({ event: 'bye', reason });
    this.close();
    this.deps.onExit(reason);
  }
}

/** A socket file left by a daemon that died; a live one answers a connect. */
async function removeStaleSocket(socketPath: string): Promise<void> {
  if (process.platform === 'win32' || !fs.existsSync(socketPath)) return;
  const alive = await new Promise<boolean>((resolve) => {
    const s = net.connect(socketPath);
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
  if (alive) throw Object.assign(new Error('Another Meta-Harness daemon is running'), { code: 'EADDRINUSE' });
  fs.unlinkSync(socketPath);
}
