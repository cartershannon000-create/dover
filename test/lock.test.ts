import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { lockHolder } from '../src/core/lock';
import { tmpDir } from './helpers';

describe('lockHolder', () => {
  it('tells the background process from an older window, and ignores stale locks', () => {
    const file = path.join(tmpDir(), 'supervisor.lock');
    expect(lockHolder(file)).toBeUndefined();
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, owner: `daemon:${process.pid}`, heartbeat: Date.now() }));
    expect(lockHolder(file)).toEqual({ kind: 'daemon', pid: process.pid });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, owner: `e20debc3:${process.pid}`, heartbeat: Date.now() }));
    expect(lockHolder(file)).toEqual({ kind: 'window', pid: process.pid });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, owner: 'x', heartbeat: Date.now() - 60_000 }));
    expect(lockHolder(file)).toBeUndefined();
  });
});
