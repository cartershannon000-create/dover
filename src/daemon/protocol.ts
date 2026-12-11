import type { ActOnUpdates, CosState } from '../core/cos';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import type { AdapterSettings } from '../adapters/types';
import type { AgentKind, HarnessEvent, RunRecord } from '../core/types';

/**
 * Meta-Harness runs its supervisor in one background process (the daemon) per Meta-Harness home,
 * so every VS Code window is an equal client and agents outlive window reloads (D4, D25).
 * Messages are newline-delimited JSON over a Unix socket (macOS, Linux) or a named pipe (Windows).
 */

/** Bump when a message or method changes shape; a client and daemon that disagree can't talk. */
export const PROTOCOL = 1;

/** Identifies a build of the daemon, so a window can tell that the running one is out of date. */
export function fileHash(file: string): string | undefined {
  try {
    return createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return undefined;
  }
}

export function daemonSocketPath(home: string): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\metaharness-${createHash('sha1').update(path.resolve(home).toLowerCase()).digest('hex').slice(0, 12)}`;
  return path.join(home, 'daemon.sock');
}

/** Settings a window passes to the daemon (the daemon can't read VS Code configuration). */
/** Files every window reads and writes; a write is announced so the others re-read. */
export type SharedFile = 'projects' | 'todos' | 'schedules';

export interface DaemonSettings {
  maxRunning: number;
  maxPerProject: number;
  maxResumeAttempts: number;
  prPollMinutes: number;
  agents: Partial<Record<AgentKind, AdapterSettings>>;
  /** The Chief of Staff's CLI and model (D11). */
  cos?: { agent: AgentKind; model: string; /** What the user calls it (D32). */ name?: string; /** Act on task updates by itself (D35). */ actOnUpdates?: ActOnUpdates };
  /** Session summaries (spec §4.11). Empty agent = the run's own agent; empty model = a small one. */
  summarizer?: { enabled: boolean; agent: AgentKind | ''; model: string };
  /** GitHub issues as intake (spec §4.12). The token is VS Code's GitHub sign-in, if any; without one, `gh` is used. */
  issues?: { pollMinutes: number; githubToken?: string };
  /** When the day's summaries are written, `HH:MM` local (D15). */
  daily?: { time: string };
}

/** Supervisor methods a window may call; each maps to the Supervisor method of the same name. */
export const METHODS = [
  'createRun',
  'send',
  'resume',
  'interrupt',
  'cancel',
  'branchSummary',
  'prepareFinish',
  'markReview',
  'markPrOpen',
  'markDone',
  'merge',
  'discard',
  'cleanup',
  'checkPr',
  'stopAll',
  'setPaused',
  'answerApproval',
  'enterInteractive',
  'exitInteractive',
] as const;
export type SupervisorMethod = (typeof METHODS)[number];

export type ClientMessage =
  | { id: number; op: 'hello'; protocol: number; settings: DaemonSettings; build?: string; client: string }
  | { id: number; op: 'call'; method: SupervisorMethod; args: unknown[] }
  | { id: number; op: 'settings'; settings: DaemonSettings }
  /** Another file was changed by this window: re-read it, and tell the other windows. */
  | { id: number; op: 'changed'; what: SharedFile }
  /** This window gained or lost focus: reminders go to the focused window. */
  | { id: number; op: 'focus'; focused: boolean }
  /** The daemon's code was rebuilt: restart as soon as no agent is working. */
  | { id: number; op: 'restartWhenIdle' }
  /** The Chief of Staff: send a message, stop it, read its state, or start a new conversation. */
  | { id: number; op: 'cos'; action: 'send' | 'intake' | 'interrupt' | 'state' | 'newSession'; text?: string }
  /** Write a day's summaries now (Close Day; spec §4.11). Default: today. */
  | { id: number; op: 'closeDay'; day?: string };

export interface HelloReply {
  protocol: number;
  build?: string;
  pid: number;
  runs: RunRecord[];
  paused: boolean;
}

export type DaemonMessage =
  | { id: number; ok: true; value?: unknown }
  | { id: number; ok: false; error: string }
  | { event: 'runs'; runs: RunRecord[]; paused: boolean }
  | { event: 'harness'; runId: string; ev: HarnessEvent }
  | { event: 'changed'; what: SharedFile }
  /** Show this reminder now (sent to the most recently focused window only). */
  | { event: 'reminder'; todoId: string; missed: boolean }
  | { event: 'cos'; ev: HarnessEvent }
  | { event: 'cosState'; state: Omit<CosState, 'events'> }
  | { event: 'bye'; reason: string };

/** Reads newline-delimited JSON from a socket. */
export function onLines(sock: net.Socket, fn: (msg: unknown) => void): void {
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      try {
        fn(JSON.parse(line));
      } catch {
        /* a malformed line is dropped; the connection stays up */
      }
    }
  });
}

export function sendLine(sock: net.Socket, msg: unknown): void {
  if (!sock.destroyed && sock.writable) sock.write(`${JSON.stringify(msg)}\n`);
}
