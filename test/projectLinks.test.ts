import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { linkName, syncProjectLinks, throughLink } from '../src/core/projectLinks';
import { tmpDir } from './helpers';

function setup() {
  const root = tmpDir('mh-links-');
  const dir = path.join(root, 'Projects');
  const repo = (name: string) => {
    const p = path.join(root, 'code', name);
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'README.md'), `# ${name}\n`);
    return p;
  };
  return { root, dir, repo };
}

describe('projects folder (D33)', () => {
  it('links each project under its name; the files stay where they are', () => {
    const { dir, repo } = setup();
    const a = repo('api-core');
    const b = repo('billing-web');
    const links = syncProjectLinks(dir, [
      { id: 'p1', name: 'api-core', repoPath: a },
      { id: 'p2', name: 'billing-web', repoPath: b },
    ]);
    expect(fs.readdirSync(dir).sort()).toEqual(['api-core', 'billing-web']);
    expect(fs.readFileSync(path.join(dir, 'api-core', 'README.md'), 'utf8')).toBe('# api-core\n');
    expect(fs.lstatSync(path.join(dir, 'api-core')).isSymbolicLink()).toBe(true);
    expect(links.get('p2')).toBe(path.join(dir, 'billing-web'));
    // Writing through the link writes the real file.
    fs.writeFileSync(path.join(dir, 'billing-web', 'NOTES.md'), 'hi');
    expect(fs.readFileSync(path.join(b, 'NOTES.md'), 'utf8')).toBe('hi');
  });

  it('follows renames and removals, removing only links', () => {
    const { dir, repo } = setup();
    const a = repo('api-core');
    const b = repo('billing-web');
    syncProjectLinks(dir, [
      { id: 'p1', name: 'api-core', repoPath: a },
      { id: 'p2', name: 'billing-web', repoPath: b },
    ]);
    fs.mkdirSync(path.join(dir, 'my-notes'));
    syncProjectLinks(dir, [{ id: 'p1', name: 'API', repoPath: a }]);
    expect(fs.readdirSync(dir).sort()).toEqual(['API', 'my-notes']);
    expect(fs.existsSync(path.join(b, 'README.md'))).toBe(true);
    expect(fs.existsSync(path.join(a, 'README.md'))).toBe(true);
  });

  it('gives clashing names a number and never replaces a real folder', () => {
    const { dir, repo } = setup();
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
    const one = repo('one');
    const two = repo('two');
    const links = syncProjectLinks(dir, [
      { id: 'p1', name: 'app', repoPath: one },
      { id: 'p2', name: 'app', repoPath: two },
    ]);
    expect(links.get('p1')).toBe(path.join(dir, 'app 2'));
    expect(links.get('p2')).toBe(path.join(dir, 'app 3'));
    expect(fs.lstatSync(path.join(dir, 'app')).isDirectory()).toBe(true);
    // Stable: a second pass keeps the same names.
    const again = syncProjectLinks(dir, [
      { id: 'p1', name: 'app', repoPath: one },
      { id: 'p2', name: 'app', repoPath: two },
    ]);
    expect(again).toEqual(links);
  });

  it('skips projects whose folder is gone, and cleans names', () => {
    const { root, dir } = setup();
    const links = syncProjectLinks(dir, [{ id: 'p1', name: 'gone', repoPath: path.join(root, 'nowhere') }]);
    expect(links.size).toBe(0);
    expect(linkName('a/b:c?')).toBe('a-b-c-');
    expect(linkName(' . ')).toBe('project');
  });

  it('maps a real file path to the same file through its link', () => {
    const { dir, repo } = setup();
    const a = repo('api-core');
    const projects = [{ id: 'p1', name: 'api-core', repoPath: a }];
    const links = syncProjectLinks(dir, projects);
    expect(throughLink(path.join(a, 'docs', 'x.md'), links, projects)).toBe(path.join(dir, 'api-core', 'docs', 'x.md'));
    expect(throughLink('/elsewhere/x.md', links, projects)).toBeUndefined();
  });
});
