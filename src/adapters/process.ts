import { ChildProcess, execFile, spawnSync } from 'child_process';
import spawn from 'cross-spawn';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { HarnessEventBody } from '../core/types';
import { AgentRun } from './types';

/** Extra places CLIs commonly live when VS Code was launched without a login-shell PATH. */
function fallbackDirs(): string[] {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [path.join(appData, 'npm'), path.join(home, '.local', 'bin'), path.join(local, 'Programs')];
  }
  return [path.join(home, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.npm-global', 'bin')];
}

const resolveCache = new Map<string, string | undefined>();

/** Find a CLI binary: explicit setting → PATH (where/which) → common install dirs. */
export function resolveBinary(names: string[], override?: string): string | undefined {
  if (override) return fs.existsSync(override) ? override : undefined;
  const key = names.join('|');
  if (resolveCache.has(key)) return resolveCache.get(key);
  let found: string | undefined;
  const finder = process.platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    const r = spawnSync(finder, [name], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0 && r.stdout.trim()) {
      const lines = r.stdout.trim().split(/\r?\n/);
      // On Windows prefer the .cmd/.exe shim over the extensionless POSIX script npm also installs.
      found = (process.platform === 'win32' && lines.find((l) => /\.(cmd|exe)$/i.test(l))) || lines[0];
      break;
    }
    const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
    for (const dir of fallbackDirs()) {
      for (const ext of exts) {
        const candidate = path.join(dir, name + ext);
        if (fs.existsSync(candidate)) {
          found = candidate;
          break;
        }
      }
      if (found) break;
    }
    if (found) break;
  }
  resolveCache.set(key, found);
  return found;
}

export function clearResolveCache(): void {
  resolveCache.clear();
}

export function runCapture(cmd: string, args: string[], timeoutMs = 15_000, opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, shell: process.platform === 'win32' && /\.cmd$/i.test(cmd), cwd: opts.cwd, env: opts.env }, (err, stdout, stderr) => {
      const raw: unknown = err ? (err as { code?: unknown }).code : 0;
      resolve({ code: typeof raw === 'number' ? raw : err ? 1 : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Kill a process and its children. On Windows a .cmd shim spawns node under cmd.exe, so kill the tree. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else {
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 3000).unref?.();
  }
}

/** Tiny async queue so a push-based process can be consumed with for-await. */
class EventQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;
  push(item: T) {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.items.push(item);
  }
  close() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true });
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((res) => this.waiters.push(res));
      },
    };
  }
}

export interface LineParser {
  /** Parse one JSON object from stdout into zero or more events. */
  parse(obj: unknown): HarnessEventBody[];
}

export interface ProcessSpec {
  cmd: string;
  args: string[];
  cwd: string;
  stdinText?: string;
  env?: NodeJS.ProcessEnv;
  useWsl?: boolean;
  /** Events to emit before any output (e.g. a pre-assigned session id). */
  preamble?: HarnessEventBody[];
}

/**
 * Run one CLI turn as a child process and expose its JSONL stdout as HarnessEvents.
 * Guarantees the stream ends with exactly one turn_end:
 *  - killed by us → 'interrupted'
 *  - parser saw turn_end → that one
 *  - exit 0 → 'done', otherwise an error event (last stderr lines) + 'error'.
 * stdin is always closed after the prompt is written: Codex otherwise blocks waiting for input (M0).
 */
export function runProcess(spec: ProcessSpec, parser: LineParser): AgentRun {
  const q = new EventQueue<HarnessEventBody>();
  for (const ev of spec.preamble ?? []) q.push(ev);

  let cmd = spec.cmd;
  let args = spec.args;
  if (spec.useWsl && process.platform === 'win32') {
    args = ['--cd', spec.cwd, '-e', cmd, ...args];
    cmd = 'wsl.exe';
  }

  const child = spawn(cmd, args, {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let killedByUs = false;
  let sawTurnEnd = false;
  const stderrTail: string[] = [];

  child.on('error', (err) => {
    q.push({ t: 'error', message: `Failed to start ${spec.cmd}: ${err.message}` });
    if (child.pid === undefined && !sawTurnEnd) {
      // Never spawned (e.g. ENOENT): 'close' may not follow, so end the stream here.
      sawTurnEnd = true;
      q.push({ t: 'turn_end', reason: 'error' });
      q.close();
    }
  });

  child.stdin?.on('error', () => {
    /* process exited before reading stdin */
  });
  if (spec.stdinText !== undefined) child.stdin?.write(spec.stdinText);
  child.stdin?.end();

  const out = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
  out.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      q.push({ t: 'raw', line: trimmed.slice(0, 4000) });
      return;
    }
    let events: HarnessEventBody[];
    try {
      events = parser.parse(obj);
    } catch (err) {
      events = [{ t: 'raw', line: trimmed.slice(0, 4000) }];
    }
    for (const ev of events) {
      if (ev.t === 'turn_end') {
        if (sawTurnEnd) continue;
        sawTurnEnd = true;
      }
      q.push(ev);
    }
  });

  const err = readline.createInterface({ input: child.stderr!, crlfDelay: Infinity });
  err.on('line', (line) => {
    if (!line.trim()) return;
    stderrTail.push(line);
    if (stderrTail.length > 20) stderrTail.shift();
    q.push({ t: 'stderr', text: line.slice(0, 2000) });
  });

  let stdoutClosed = false;
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  const finish = () => {
    if (!stdoutClosed || !exitInfo) return;
    if (!sawTurnEnd) {
      if (killedByUs) {
        q.push({ t: 'turn_end', reason: 'interrupted' });
      } else if (exitInfo.code === 0) {
        q.push({ t: 'turn_end', reason: 'done' });
      } else {
        const tail = stderrTail.slice(-5).join('\n');
        q.push({ t: 'error', message: `${path.basename(spec.cmd)} exited with code ${exitInfo.code ?? exitInfo.signal}${tail ? `\n${tail}` : ''}` });
        q.push({ t: 'turn_end', reason: 'error' });
      }
    }
    q.close();
  };
  out.on('close', () => {
    stdoutClosed = true;
    finish();
  });
  child.on('close', (code, signal) => {
    exitInfo = { code, signal };
    stdoutClosed = true; // stdout is fully drained by the time 'close' fires
    finish();
  });

  return {
    events: q,
    pid: child.pid,
    kill: () => {
      killedByUs = true;
      killTree(child);
    },
  };
}

/** Write text to a temp file (used for long system prompts; avoids Windows argv quoting/length limits). */
export function writeTempFile(dir: string, name: string, text: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`);
  fs.writeFileSync(file, text);
  return file;
}
