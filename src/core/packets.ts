import * as fs from 'fs';
import * as path from 'path';
import { ensureDir, writeFileAtomic } from './fsutil';
import { repoPaths } from './paths';
import { slugify } from './registry';
import { AgentKind, FinishMode, RunSource } from './types';

/** Intent packet frontmatter (spec §4.8). */
export interface IntentFrontmatter {
  id: string;
  project: string;
  title: string;
  agent: AgentKind;
  model: string | null;
  source: RunSource;
  source_ref: string | null;
  branch: string;
  worktree: string;
  finish_mode: FinishMode;
  depends_on: string[];
  created: string;
  created_by: 'cos' | 'user';
}

export interface IntentBody {
  goal: string;
  context?: string;
  constraints?: string[];
  acceptance?: string[];
  files?: string[];
}

/** Next zero-padded packet id for a repo: max existing + 1. */
export function nextPacketId(repo: string): string {
  const dir = repoPaths.packets(repo);
  let max = 0;
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      const m = /^(\d+)-/.exec(f);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
  }
  return String(max + 1).padStart(4, '0');
}

/** Slug used in branch and worktree names; short for Windows path limits (D19). */
export function packetSlug(title: string): string {
  return slugify(title, 24) || 'task';
}

/** The packet file with this id, whatever its slug ("0042-auth-fix.intent.md"). */
export function findPacket(repo: string, id: string, kind: 'intent' | 'result'): string | undefined {
  try {
    const f = fs.readdirSync(repoPaths.packets(repo)).find((n) => n.startsWith(`${id}-`) && n.endsWith(`.${kind}.md`));
    return f ? path.join(repoPaths.packets(repo), f) : undefined;
  } catch {
    return undefined;
  }
}

export function packetFile(repo: string, id: string, slug: string, kind: 'intent' | 'result'): string {
  return path.join(repoPaths.packets(repo), `${id}-${slug}.${kind}.md`);
}

/** Serialize a flat object as YAML. JSON-encoded scalars are valid YAML, so no YAML library is needed. */
export function toFrontmatter(obj: object): string {
  const lines = Object.entries(obj).map(([k, v]) => `${k}: ${v === null ? 'null' : JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

export function parseFrontmatter(text: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out: Record<string, unknown> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx < 1) continue;
    const key = line.slice(0, idx).trim();
    const raw = line.slice(idx + 1).trim();
    try {
      out[key] = JSON.parse(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

const list = (items?: string[]) => (items && items.length ? items.map((i) => `- ${i}`).join('\n') : '- (none)');

export function renderIntent(fm: IntentFrontmatter, body: IntentBody): string {
  return (
    toFrontmatter(fm) +
    `\n# ${fm.title}\n\n## Goal\n${body.goal.trim()}\n\n## Context\n${body.context?.trim() || '(none)'}\n\n` +
    `## Constraints\n${list(body.constraints)}\n\n## Acceptance criteria\n${list(body.acceptance)}\n\n` +
    `## Relevant files\n${list(body.files)}\n`
  );
}

export function writeIntent(repo: string, slug: string, fm: IntentFrontmatter, body: IntentBody): string {
  ensureDir(repoPaths.packets(repo));
  const file = packetFile(repo, fm.id, slug, 'intent');
  writeFileAtomic(file, renderIntent(fm, body));
  return file;
}
