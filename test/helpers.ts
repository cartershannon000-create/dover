import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export function tmpDir(prefix = 'mh-test-'): string {
  // .native expands Windows 8.3 short names (RUNNER~1), as git reports paths in full.
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** A git repo with one commit, in its own temp parent (so <repo>.wt/ siblings stay contained). */
export function makeRepo(name = 'repo'): string {
  const parent = tmpDir();
  const repo = path.join(parent, name);
  fs.mkdirSync(repo);
  const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), '# test\n');
  g('add', '.');
  g('commit', '-q', '-m', 'init');
  return repo;
}

export function fixture(name: string): unknown[] {
  return fs
    .readFileSync(path.join(__dirname, 'fixtures', name), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

export async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
