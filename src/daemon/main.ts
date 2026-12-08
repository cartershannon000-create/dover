import * as path from 'path';
import { createAdapters } from '../adapters';
import { ensureDir, watchFile } from '../core/fsutil';
import { SupervisorLock } from '../core/lock';
import { HarnessPaths } from '../core/paths';
import { ProjectRegistry } from '../core/registry';
import { AuditLog, StateStore } from '../core/state';
import { Supervisor } from '../core/supervisor';
import { TodoStore } from '../core/todos';
import { DaemonSettings, daemonSocketPath, fileHash } from './protocol';
import { DaemonServer } from './server';

/**
 * The Meta-Harness background process (D25). Started by the first VS Code window that needs it
 * (`<VS Code's own runtime> dist/daemon.js --home <dir>` with ELECTRON_RUN_AS_NODE=1); owns the
 * agents, so they keep working across window reloads; exits when idle with no windows.
 */
async function main(): Promise<void> {
  const home = argValue('--home') ?? path.join(process.env.HOME ?? process.env.USERPROFILE ?? '.', 'MetaHarness');
  const paths = new HarnessPaths(home);
  ensureDir(paths.home);
  ensureDir(paths.cosDir);
  const log = (m: string) => process.stdout.write(`${new Date().toISOString()} ${m}\n`);

  // One daemon per home. A window still on an older Meta-Harness may hold the lock: wait for it.
  const lock = new SupervisorLock(paths.lockFile, `daemon:${process.pid}`);
  for (let i = 0; !lock.tryAcquire(); i++) {
    if (i >= 30) {
      log('another process owns the supervisor lock; giving up');
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  let settings: DaemonSettings = { maxRunning: 4, maxPerProject: 2, maxResumeAttempts: 3, prPollMinutes: 10, agents: {} };
  const registry = new ProjectRegistry(paths);
  const state = new StateStore(paths);
  const todos = new TodoStore(paths);
  const adapters = createAdapters((kind) => settings.agents[kind] ?? {});
  const sup = new Supervisor({ paths, registry, state, audit: new AuditLog(paths), adapters, settings: () => settings, log });

  const build = fileHash(__filename);
  let pollMinutes = 0;
  const server = new DaemonServer({
    sup,
    registry,
    todos,
    build,
    log,
    onSettings: (s) => {
      settings = s;
      if (s.prPollMinutes !== pollMinutes) {
        pollMinutes = s.prPollMinutes;
        sup.startPrPolling(Math.max(1, pollMinutes) * 60_000);
      }
    },
    onExit: () => {
      sup.shutdown();
      lock.release();
      setTimeout(() => process.exit(0), 100);
    },
  });

  try {
    await server.listen(daemonSocketPath(home));
  } catch (err) {
    log(`can't listen: ${(err as Error).message}`);
    lock.release();
    process.exit((err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 0 : 1);
  }
  log(`Meta-Harness daemon ${process.pid} for ${paths.home} (build ${build?.slice(0, 8)})`);

  await server.ready;
  sup.recoverOnActivation();

  // projects.json and todos.json can change behind everyone's back (edited by hand, synced, a
  // window that lost its connection): reload and tell every window. Our own and the windows'
  // announced writes leave the stamp unchanged, so they don't echo.
  const unwatch = [
    watchFile(registry.file, () => {
      if (registry.reloadIfChanged()) (log('projects.json changed on disk'), server.notifyChanged('projects'));
    }),
    watchFile(todos.file, () => {
      if (todos.reloadIfChanged()) (log('todos.json changed on disk'), server.notifyChanged('todos'), server.onTick());
    }),
  ];

  const stop = (sig: string) => () => {
    log(`${sig}: stopping agents (they resume when the daemon next starts)`);
    sup.shutdown();
    unwatch.forEach((u) => u());
    server.close();
    lock.release();
    process.exit(0);
  };
  process.on('SIGTERM', stop('SIGTERM'));
  process.on('SIGINT', stop('SIGINT'));
  process.on('uncaughtException', (e) => log(`uncaught: ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => log(`unhandled: ${(e as Error)?.stack ?? String(e)}`));
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}


if (require.main === module) void main();
