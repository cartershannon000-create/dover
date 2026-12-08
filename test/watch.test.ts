import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { watchFile } from '../src/core/fsutil';
import { HarnessPaths } from '../src/core/paths';
import { ProjectRegistry } from '../src/core/registry';
import { TodoStore } from '../src/core/todos';
import type { Project } from '../src/core/types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function home(): HarnessPaths {
  const paths = new HarnessPaths(fs.mkdtempSync(path.join(os.tmpdir(), 'mh-watch-')));
  const project: Project = { id: 'api', name: 'api', repoPath: '/x/api', defaultAgent: 'claude', finishMode: 'local', permissionProfile: 'auto', issueLabel: 'agent-ready', addedAt: new Date().toISOString() };
  fs.mkdirSync(paths.home, { recursive: true });
  fs.writeFileSync(paths.projectsFile, JSON.stringify({ version: 1, projects: [project] }));
  return paths;
}

describe('picking up changes made elsewhere (WP-02)', () => {
  it("reloads a write by another ProjectRegistry, but not its own", () => {
    const paths = home();
    const a = new ProjectRegistry(paths);
    const b = new ProjectRegistry(paths);

    a.update('api', { name: 'API core' });
    expect(a.reloadIfChanged()).toBe(false);
    expect(b.get('api')?.name).toBe('api');
    expect(b.reloadIfChanged()).toBe(true);
    expect(b.get('api')?.name).toBe('API core');
    expect(b.reloadIfChanged()).toBe(false);
  });

  it('keeps what it has when a hand edit leaves the file unparseable', () => {
    const paths = home();
    const reg = new ProjectRegistry(paths);
    fs.writeFileSync(paths.projectsFile, '{ "version": 1, "projects": [');
    reg.reloadIfChanged();
    expect(reg.list().map((p) => p.id)).toEqual(['api']);

    fs.writeFileSync(paths.projectsFile, JSON.stringify({ version: 1, projects: [] }));
    expect(reg.reloadIfChanged()).toBe(true);
    expect(reg.list()).toEqual([]);
  });

  it('watching: other writers trigger one reload, our own writes none', async () => {
    const paths = home();
    const mine = new ProjectRegistry(paths);
    const theirs = new ProjectRegistry(paths);
    const todosMine = new TodoStore(paths);
    const todosTheirs = new TodoStore(paths);
    let projectReloads = 0;
    let todoReloads = 0;
    const stop = [
      watchFile(paths.projectsFile, () => void (mine.reloadIfChanged() && projectReloads++), { debounceMs: 30, pollMs: 100 }),
      watchFile(paths.todosFile, () => void (todosMine.reloadIfChanged() && todoReloads++), { debounceMs: 30, pollMs: 100 }),
    ];
    try {
      for (let i = 0; i < 5; i++) mine.update('api', { name: `mine ${i}` });
      todosMine.add({ text: 'mine' });
      await sleep(300);
      expect(projectReloads).toBe(0);
      expect(todoReloads).toBe(0);

      theirs.reloadIfChanged();
      theirs.update('api', { name: 'theirs' });
      todosTheirs.reloadIfChanged();
      todosTheirs.add({ text: 'theirs' });
      await sleep(300);
      expect(projectReloads).toBe(1);
      expect(mine.get('api')?.name).toBe('theirs');
      expect(todoReloads).toBe(1);
      expect(todosMine.list().map((t) => t.text)).toEqual(['mine', 'theirs']);
    } finally {
      stop.forEach((s) => s());
    }
  });
});
