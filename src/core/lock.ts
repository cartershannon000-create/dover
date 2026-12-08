import * as fs from 'fs';
import { ensureDir, readJson, writeJsonAtomic } from './fsutil';
import * as path from 'path';

interface LockData {
  pid: number;
  owner: string;
  heartbeat: number;
}

export const STALE_MS = 30_000;
const HEARTBEAT_MS = 10_000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Makes exactly one VS Code window the supervisor owner (spec §4.4). Other windows run read-only.
 * A lock is stale when its heartbeat is older than 30 s or its process is gone.
 */
export class SupervisorLock {
  private timer: NodeJS.Timeout | undefined;
  private owned = false;

  constructor(private readonly file: string, private readonly owner: string) {}

  get isOwner(): boolean {
    return this.owned;
  }

  tryAcquire(): boolean {
    ensureDir(path.dirname(this.file));
    const mine: LockData = { pid: process.pid, owner: this.owner, heartbeat: Date.now() };
    try {
      fs.writeFileSync(this.file, JSON.stringify(mine), { flag: 'wx' });
      return this.start();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const cur = readJson<LockData | null>(this.file, null);
    const stale = !cur || Date.now() - cur.heartbeat > STALE_MS || !pidAlive(cur.pid);
    if (cur && cur.owner === this.owner) return this.start();
    if (!stale) return false;
    writeJsonAtomic(this.file, mine);
    return this.start();
  }

  private start(): boolean {
    this.owned = true;
    this.timer = setInterval(() => this.beat(), HEARTBEAT_MS);
    this.timer.unref?.();
    return true;
  }

  private beat(): void {
    const cur = readJson<LockData | null>(this.file, null);
    if (cur && cur.owner !== this.owner) {
      // Another window took over after we looked stale (e.g. machine sleep). Step down.
      this.owned = false;
      if (this.timer) clearInterval(this.timer);
      return;
    }
    writeJsonAtomic(this.file, { pid: process.pid, owner: this.owner, heartbeat: Date.now() });
  }

  release(): void {
    if (this.timer) clearInterval(this.timer);
    if (!this.owned) return;
    this.owned = false;
    const cur = readJson<LockData | null>(this.file, null);
    if (cur?.owner === this.owner) {
      try {
        fs.unlinkSync(this.file);
      } catch {
        /* ignore */
      }
    }
  }
}
