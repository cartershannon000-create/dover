import type { CosState } from '../core/cos';
import type { DayClosed } from '../core/daily';
import { EventEmitter } from 'events';
import * as net from 'net';
import type { ApprovalDecision, CreateRunInput, FinishCheck, Supervisor } from '../core/supervisor';
import type { BranchSummary, PrInfo } from '../core/finish';
import { ACTIVE_STATUSES, RunRecord } from '../core/types';
import { ClientMessage, DaemonMessage, DaemonSettings, HelloReply, PROTOCOL, SharedFile, SupervisorMethod, onLines, sendLine } from './protocol';

type Ret<M extends SupervisorMethod> = Awaited<ReturnType<Supervisor[M]>>;
type Args<M extends SupervisorMethod> = Parameters<Supervisor[M]>;

export interface RemoteOptions {
  socketPath: string;
  /** Start the daemon (detached). Called when nothing answers on the socket. */
  start: () => void;
  settings: () => DaemonSettings;
  /** Hash of the daemon code this window would start, read at each connect (the code can be rebuilt while
   *  the window is open); a running daemon with other code restarts when idle. */
  build?: string | (() => string | undefined);
  client: string;
  log?: (m: string) => void;
}

/**
 * A window's view of the supervisor running in the daemon (D25). Same shape as Supervisor for
 * reads (`runs`, `get`, `paused`, events 'change' and 'event'); every action is async.
 * Extra events: 'changed' (what), 'reminder' (todoId, missed), 'connection' (connected).
 */
export class RemoteSupervisor extends EventEmitter {
  private sock?: net.Socket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private list: RunRecord[] = [];
  private isPaused = false;
  private disposed = false;
  private retry?: NodeJS.Timeout;
  private connecting?: Promise<void>;
  connected = false;
  daemonPid?: number;

  constructor(private readonly opts: RemoteOptions) {
    super();
  }

  // ------------------------------------------------------------ reads (from the mirror)

  runs(projectId?: string): RunRecord[] {
    return projectId ? this.list.filter((r) => r.projectId === projectId) : [...this.list];
  }

  get(runId: string): RunRecord | undefined {
    return this.list.find((r) => r.runId === runId);
  }

  activeCount(projectId?: string): number {
    return this.runs(projectId).filter((r) => ACTIVE_STATUSES.includes(r.status)).length;
  }

  get paused(): boolean {
    return this.isPaused;
  }

  // ------------------------------------------------------------ actions

  createRun = (input: CreateRunInput) => this.call('createRun', input) as Promise<RunRecord>;
  send = (runId: string, text: string, model?: string) => this.call('send', runId, text, model);
  resume = (runId: string) => this.call('resume', runId);
  interrupt = (runId: string) => this.call('interrupt', runId);
  cancel = (runId: string) => this.call('cancel', runId);
  branchSummary = (runId: string) => this.call('branchSummary', runId) as Promise<BranchSummary>;
  prepareFinish = (runId: string) => this.call('prepareFinish', runId) as Promise<FinishCheck>;
  markReview = (runId: string) => this.call('markReview', runId) as Promise<BranchSummary>;
  markPrOpen = (runId: string, pr: PrInfo) => this.call('markPrOpen', runId, pr);
  markDone = (runId: string) => this.call('markDone', runId);
  merge = (runId: string) => this.call('merge', runId) as Promise<Ret<'merge'>>;
  discard = (runId: string) => this.call('discard', runId);
  cleanup = (runId: string) => this.call('cleanup', runId) as Promise<Ret<'cleanup'>>;
  checkPr = (runId: string) => this.call('checkPr', runId) as Promise<Ret<'checkPr'>>;
  stopAll = () => this.call('stopAll');
  setPaused = (paused: boolean) => this.call('setPaused', paused);
  enterInteractive = (runId: string) => this.call('enterInteractive', runId) as Promise<Ret<'enterInteractive'>>;
  exitInteractive = (runId: string) => this.call('exitInteractive', runId);
  answerApproval = (runId: string, id: string, decision: ApprovalDecision, message?: string) => this.call('answerApproval', runId, id, decision, message);

  /** The Chief of Staff (spec §4.7). Each returns its state, events included. */
  closeDay = (day?: string) => this.request({ op: 'closeDay', day }) as Promise<DayClosed>;
  cos = (action: 'send' | 'intake' | 'interrupt' | 'state' | 'newSession', text?: string) => this.request({ op: 'cos', action, text }) as Promise<CosState>;

  /** This window wrote projects.json or todos.json; the daemon and the other windows re-read it. */
  notifyChanged(what: SharedFile): Promise<unknown> {
    return this.request({ op: 'changed', what });
  }

  setFocused(focused: boolean): void {
    if (this.connected) void this.request({ op: 'focus', focused }).catch(() => undefined);
  }

  pushSettings(): void {
    if (this.connected) void this.request({ op: 'settings', settings: this.opts.settings() }).catch(() => undefined);
  }

  /** The daemon's code was rebuilt: it restarts once no agent is working, and this window reconnects. */
  restartWhenIdle(): Promise<unknown> {
    return this.request({ op: 'restartWhenIdle' });
  }

  // ------------------------------------------------------------ connection

  /** Connect, starting the daemon if nothing answers. Resolves once the first state has arrived. */
  connect(): Promise<void> {
    this.connecting ??= this.doConnect().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  dispose(): void {
    this.disposed = true;
    if (this.retry) clearTimeout(this.retry);
    this.sock?.destroy();
    this.failPending('Window closed');
  }

  private async doConnect(): Promise<void> {
    let started = false;
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        await this.open();
        return;
      } catch (err) {
        if (this.disposed) throw err;
        if (Date.now() > deadline) throw new Error(`Couldn't reach the Meta-Harness background process: ${(err as Error).message}`);
        if (!started) {
          this.opts.log?.('no daemon answered; starting one');
          this.opts.start();
          started = true;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = net.connect(this.opts.socketPath);
      const fail = (e: Error) => (sock.destroy(), reject(e));
      sock.once('error', fail);
      sock.once('connect', async () => {
        sock.off('error', fail);
        this.sock = sock;
        onLines(sock, (m) => this.onMessage(m as DaemonMessage));
        sock.on('close', () => this.onClose(sock));
        sock.on('error', () => undefined);
        try {
          const build = typeof this.opts.build === 'function' ? this.opts.build() : this.opts.build;
          const hello = (await this.request({ op: 'hello', protocol: PROTOCOL, settings: this.opts.settings(), build, client: this.opts.client })) as HelloReply;
          this.list = hello.runs;
          this.isPaused = hello.paused;
          this.daemonPid = hello.pid;
          this.connected = true;
          this.emit('connection', true);
          this.emit('change');
          if (build && hello.build && hello.build !== build) {
            this.opts.log?.(`daemon runs older code (${hello.build.slice(0, 8)}); it restarts when no agent is working`);
            void this.restartWhenIdle().catch(() => undefined);
          }
          resolve();
        } catch (e) {
          sock.destroy();
          reject(e as Error);
        }
      });
    });
  }

  private onClose(sock: net.Socket): void {
    if (this.sock !== sock) return;
    this.sock = undefined;
    this.failPending('Lost the connection to the Meta-Harness background process');
    if (this.connected) {
      this.connected = false;
      this.emit('connection', false);
      this.emit('change');
    }
    if (this.disposed) return;
    // The daemon went away (restart for an update, idle exit, crash): come back, starting a new one if needed.
    this.retry = setTimeout(() => void this.connect().catch((e: Error) => this.opts.log?.(e.message)), 300);
  }

  private onMessage(m: DaemonMessage): void {
    if ('id' in m) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error(m.error));
      return;
    }
    switch (m.event) {
      case 'runs':
        this.list = m.runs;
        this.isPaused = m.paused;
        this.emit('change');
        return;
      case 'harness':
        this.emit('event', m.runId, m.ev);
        return;
      case 'changed':
        this.emit('changed', m.what);
        return;
      case 'reminder':
        this.emit('reminder', m.todoId, m.missed);
        return;
      case 'cos':
        this.emit('cos-event', m.ev);
        return;
      case 'cosState':
        this.emit('cos-state', m.state);
        return;
      case 'bye':
        this.opts.log?.(`daemon: ${m.reason}`);
        return;
    }
  }

  private call(method: SupervisorMethod, ...args: unknown[]): Promise<unknown> {
    return this.request({ op: 'call', method, args: args as Args<typeof method> });
  }

  private async request(msg: DistributiveOmit<ClientMessage, 'id'>): Promise<unknown> {
    if (!this.connected && msg.op !== 'hello') await this.connect();
    const sock = this.sock;
    if (!sock) throw new Error('Not connected to the Meta-Harness background process');
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      sendLine(sock, { ...msg, id });
    });
  }

  private failPending(reason: string): void {
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
  }
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
