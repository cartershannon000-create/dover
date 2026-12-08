import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { ensureDir, fileStamp, readJsonEdited, writeJsonAtomic } from './fsutil';
import { ensureExcluded, repoTopLevel } from './git';
import { HarnessPaths, META_DIR, repoPaths } from './paths';
import { AgentKind, FinishMode, PermissionProfile, Project, nowIso } from './types';

interface ProjectsFile {
  version: 1;
  projects: Project[];
}

export interface AddProjectInput {
  folder: string;
  name?: string;
  defaultAgent: AgentKind;
  finishMode: FinishMode;
  permissionProfile: PermissionProfile;
  issueLabel?: string;
}

export const CONTEXT_TEMPLATE = `# Project Context

<!-- Handoff doc. Rewritten by the Meta-Harness summarizer after each session (spec §4.10). -->

## Current state

## Active work

## Key decisions

## Known issues

## Next steps

## Last updated
`;

/** Project registry stored in ~/MetaHarness/projects.json (spec §4.10). */
export class ProjectRegistry extends EventEmitter {
  private projects: Project[] = [];
  private stamp = '';

  constructor(private readonly paths: HarnessPaths) {
    super();
    this.reload();
  }

  /** Re-read projects.json. If it doesn't parse (a hand edit in progress), keep what we have. */
  reload(): void {
    const stamp = fileStamp(this.paths.projectsFile);
    const file = readJsonEdited<ProjectsFile>(this.paths.projectsFile, { version: 1, projects: [] });
    if (!file || !Array.isArray(file.projects)) return;
    this.projects = file.projects;
    this.stamp = stamp;
    this.emit('change');
  }

  /** Reload only if someone else (another window, an editor) has written the file. */
  reloadIfChanged(): boolean {
    if (fileStamp(this.paths.projectsFile) === this.stamp) return false;
    const before = this.stamp;
    this.reload();
    return this.stamp !== before;
  }

  get file(): string {
    return this.paths.projectsFile;
  }

  list(): Project[] {
    return [...this.projects];
  }

  get(id: string): Project | undefined {
    return this.projects.find((p) => p.id === id);
  }

  async add(input: AddProjectInput): Promise<Project> {
    const repoPath = await repoTopLevel(input.folder);
    if (!repoPath) throw new Error(`Not a git repository: ${input.folder}`);
    const existing = this.projects.find((p) => samePath(p.repoPath, repoPath));
    if (existing) throw new Error(`Already registered as "${existing.name}"`);

    const name = input.name?.trim() || path.basename(repoPath);
    const project: Project = {
      id: uniqueId(slugify(name, 32) || 'project', this.projects.map((p) => p.id)),
      name,
      repoPath,
      defaultAgent: input.defaultAgent,
      finishMode: input.finishMode,
      permissionProfile: input.permissionProfile,
      issueLabel: input.issueLabel ?? 'agent-ready',
      addedAt: nowIso(),
    };

    for (const dir of [repoPaths.packets(repoPath), repoPaths.sessions(repoPath), repoPaths.daily(repoPath)]) ensureDir(dir);
    if (!fs.existsSync(repoPaths.context(repoPath))) fs.writeFileSync(repoPaths.context(repoPath), CONTEXT_TEMPLATE);
    await ensureExcluded(repoPath, `/${META_DIR}/`);

    this.projects.push(project);
    this.save();
    return project;
  }

  update(id: string, patch: Partial<Omit<Project, 'id' | 'repoPath' | 'addedAt'>>): Project {
    const p = this.get(id);
    if (!p) throw new Error(`Unknown project ${id}`);
    Object.assign(p, patch);
    this.save();
    return p;
  }

  /** Unregisters only; never deletes .metaharness/ history. */
  remove(id: string): void {
    this.projects = this.projects.filter((p) => p.id !== id);
    this.save();
  }

  private save(): void {
    writeJsonAtomic(this.paths.projectsFile, { version: 1, projects: this.projects } satisfies ProjectsFile);
    this.stamp = fileStamp(this.paths.projectsFile);
    this.emit('saved');
    this.emit('change');
  }
}

export function slugify(text: string, max: number): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

function uniqueId(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}
