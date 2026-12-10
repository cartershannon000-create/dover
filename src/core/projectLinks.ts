import * as fs from 'fs';
import * as path from 'path';

// The projects folder (D33): <home>/Projects holds one link per project, named after it, pointing
// at the project's real folder (a symbolic link on macOS, a directory junction on Windows, which
// needs no admin rights). Open that folder in VS Code and the Explorer shows every project, while
// the files stay where they are. Only links are ever created or removed here: a real file or
// folder someone put in the folder is left alone, and its name is skipped.

export interface LinkedProject {
  id: string;
  name: string;
  repoPath: string;
}

/** A folder name for the project: its name, without characters Windows or macOS refuse. */
export function linkName(name: string): string {
  const clean = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/, '')
    .trim();
  return clean || 'project';
}

/** Is this path a link (symlink or junction)? False when missing. */
function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function exists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Where a link points, resolved to an absolute path ('' if unreadable). */
function target(link: string): string {
  try {
    return path.resolve(path.dirname(link), fs.readlinkSync(link));
  } catch {
    return '';
  }
}

const same = (a: string, b: string) => {
  const norm = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' || process.platform === 'darwin' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

/** Remove a link without touching what it points to. */
function unlink(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    fs.rmdirSync(p); // a junction on some Windows versions
  }
}

function link(targetPath: string, at: string): void {
  fs.symlinkSync(targetPath, at, process.platform === 'win32' ? 'junction' : 'dir');
}

/**
 * Make `dir` hold exactly one link per project. Returns where each project shows up
 * (project id → link path). Projects whose folder is missing get no link.
 */
export function syncProjectLinks(dir: string, projects: LinkedProject[]): Map<string, string> {
  fs.mkdirSync(dir, { recursive: true });
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const key = (n: string) => n.toLowerCase();

  // Pick names: the project's own, then "name 2", "name 3"… on a clash. A link already pointing at
  // the project keeps its name, so a second project of the same name doesn't steal it.
  const wanted = new Map<string, string>();
  for (const p of projects) {
    const base = linkName(p.name);
    const own = path.join(dir, base);
    if (!taken.has(key(base)) && isLink(own) && same(target(own), p.repoPath)) {
      wanted.set(p.id, base);
      taken.add(key(base));
    }
  }
  for (const p of projects) {
    if (wanted.has(p.id)) continue;
    const base = linkName(p.name);
    let name = base;
    for (let i = 2; taken.has(key(name)) || (exists(path.join(dir, name)) && !isLink(path.join(dir, name))); i++) name = `${base} ${i}`;
    wanted.set(p.id, name);
    taken.add(key(name));
  }

  // Clear links that no longer belong: removed projects, renamed ones, ones that moved.
  const keep = new Map(projects.map((p) => [key(wanted.get(p.id)!), p.repoPath]));
  for (const entry of fs.readdirSync(dir)) {
    const at = path.join(dir, entry);
    if (!isLink(at)) continue;
    const repo = keep.get(key(entry));
    if (!repo || !same(target(at), repo)) {
      try {
        unlink(at);
      } catch {
        // in use or gone; try again next time
      }
    }
  }

  for (const p of projects) {
    const at = path.join(dir, wanted.get(p.id)!);
    if (!fs.existsSync(p.repoPath)) continue;
    if (!isLink(at)) {
      try {
        link(p.repoPath, at);
      } catch {
        continue; // another window made it a moment ago, or the disk refused
      }
    }
    out.set(p.id, at);
  }
  return out;
}

/**
 * The same file seen through the projects folder, so the Explorer and the chat open one tab.
 * Returns undefined when the file isn't inside a linked project.
 */
export function throughLink(file: string, links: Map<string, string>, projects: LinkedProject[]): string | undefined {
  for (const p of projects) {
    const at = links.get(p.id);
    if (!at) continue;
    const rel = path.relative(p.repoPath, file);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return path.join(at, rel);
  }
  return undefined;
}
