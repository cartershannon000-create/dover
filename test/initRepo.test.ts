import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { initRepo, repoTopLevel } from '../src/core/git';
import { makeRepo, tmpDir } from './helpers';

const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

describe('initRepo: turning a plain folder into a project', () => {
  it('inits on main, writes a starter .gitignore, and commits the files but not secrets', async () => {
    const dir = tmpDir('mh-plain-');
    fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1)\n');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'node_modules', 'x.js'), '');

    const r = await initRepo(dir);
    expect(r.wroteGitignore).toBe(true);
    expect(await repoTopLevel(dir)).toBe(dir);
    expect(g(dir, 'branch', '--show-current')).toBe('main');
    const tracked = g(dir, 'ls-files').split('\n').sort();
    expect(tracked).toEqual(['.gitignore', 'index.js']);
    expect(g(dir, 'log', '--format=%s')).toBe('Initial commit');
  });

  it('keeps an existing .gitignore and handles an empty folder', async () => {
    const dir = tmpDir('mh-empty-');
    const r = await initRepo(dir);
    expect(r.files).toBe(1); // just the starter .gitignore
    const dir2 = tmpDir('mh-own-');
    fs.writeFileSync(path.join(dir2, '.gitignore'), 'build/\n');
    expect((await initRepo(dir2)).wroteGitignore).toBe(false);
    expect(fs.readFileSync(path.join(dir2, '.gitignore'), 'utf8')).toBe('build/\n');
  });

  it('refuses a folder already in a repo, and the home folder', async () => {
    await expect(initRepo(makeRepo())).rejects.toThrow(/already inside a git repository/);
    if (!(await repoTopLevel(os.homedir()))) await expect(initRepo(os.homedir())).rejects.toThrow(/Won't turn/);
  });
});
