import * as os from 'os';
import * as path from 'path';

export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Central, machine-level folder (spec §4.10, D17). */
export class HarnessPaths {
  readonly home: string;
  constructor(home: string) {
    this.home = path.resolve(expandHome(home));
  }
  get projectsFile() {
    return path.join(this.home, 'projects.json');
  }
  get stateFile() {
    return path.join(this.home, 'state.json');
  }
  get lockFile() {
    return path.join(this.home, 'supervisor.lock');
  }
  get todosFile() {
    return path.join(this.home, 'todos.json');
  }
  get schedulesFile() {
    return path.join(this.home, 'schedules.json');
  }
  get cosDir() {
    return path.join(this.home, 'cos');
  }
  get auditFile() {
    return path.join(this.home, 'audit', 'dispatch.jsonl');
  }
  get tmpDir() {
    return path.join(this.home, 'tmp');
  }
  /** One link per project, to open in VS Code (D33). */
  get projectsDir() {
    return path.join(this.home, 'Projects');
  }
}

/** Per-repo history folder, excluded from git via .git/info/exclude (D17). */
export const META_DIR = '.metaharness';

export const repoPaths = {
  meta: (repo: string) => path.join(repo, META_DIR),
  context: (repo: string) => path.join(repo, META_DIR, 'CONTEXT.md'),
  packets: (repo: string) => path.join(repo, META_DIR, 'packets'),
  sessions: (repo: string) => path.join(repo, META_DIR, 'sessions'),
  session: (repo: string, runId: string) => path.join(repo, META_DIR, 'sessions', runId),
  transcript: (repo: string, runId: string) => path.join(repo, META_DIR, 'sessions', runId, 'transcript.jsonl'),
  sessionMeta: (repo: string, runId: string) => path.join(repo, META_DIR, 'sessions', runId, 'meta.json'),
  daily: (repo: string) => path.join(repo, META_DIR, 'daily'),
};

/** Sibling worktree folder: <repoParent>/<repo>.wt/<id>-<slug> (D19). */
export function worktreePath(repo: string, packetId: string, slug: string): string {
  const parent = path.dirname(repo);
  return path.join(parent, `${path.basename(repo)}.wt`, `${packetId}-${slug}`);
}
