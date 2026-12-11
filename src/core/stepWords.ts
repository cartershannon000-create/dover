// An agent's tool call in plain words ("Read session.ts", "Searched for “refreshToken(”"), for
// the chat's working block (D29) and the Workspace's live lines. No vscode, no React.

const base = (p: unknown) =>
  String(p ?? '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop() ?? '';
const clip = (s: unknown, n = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const host = (u: unknown) => {
  try {
    return new URL(String(u)).host.replace(/^www\./, '');
  } catch {
    return clip(u, 40);
  }
};
const parseJson = (s?: string): Record<string, any> | undefined => {
  try {
    return s ? JSON.parse(s) : undefined;
  } catch {
    return undefined;
  }
};

/** The Meta-Harness tool behind a CLI's name for it: "mcp__metaharness__dispatch" (Claude), "metaharness.dispatch" (Codex). */
export function harnessTool(name: string): string | undefined {
  const m = name.match(/^(?:mcp__metaharness__|metaharness[.:/])(.+)$/);
  return m?.[1];
}

/** The project a Meta-Harness tool call is about (its `project`, or the prefix of a packet id), as written. */
export function harnessToolProject(name: string, input: unknown): string | undefined {
  if (!harnessTool(name)) return undefined;
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.project === 'string' && i.project) return i.project;
  const m = /^(.+)\/\d{4,}$/.exec(String(i.packet_id ?? ''));
  return m?.[1];
}

/**
 * `text`: the sentence. `detail`: a muted extra (a count, a packet id). `command`: set for shell
 * calls, so a UI can show the command in code type.
 */
export function stepWords(name: string, input: unknown, output?: string): { text: string; detail?: string; command?: string } {
  const i = (input ?? {}) as Record<string, any>;
  const lines = output ? output.split('\n').filter((l) => l.trim()).length : 0;
  const mh = harnessTool(name);
  if (mh) {
    const out = parseJson(output);
    const words: Record<string, string> = {
      list_projects: 'Looked over your projects',
      get_project_status: `Read ${i.project ?? 'a project'}'s notes and open work`,
      create_packet: `Wrote a brief: ${clip(i.title, 50)}`,
      dispatch: out?.rejected ? `Didn't start ${i.packet_id ?? 'a task'}: ${clip(out.rejected, 60)}` : `Started ${i.packet_id ?? 'a task'}`,
      list_runs: i.project ? `Checked ${i.project}'s tasks` : 'Checked the tasks',
      read_result: `Read the result of ${i.packet_id ?? 'a task'}`,
      cancel: 'Closed a task',
      task_status: 'Checked on a task',
      ask_task: out?.rejected ? `Couldn't ask a task: ${clip(out.rejected, 60)}` : out?.pending ? `Asked a task: ${clip(i.message, 50)} (reply to follow)` : `Asked a task: ${clip(i.message, 50)}`,
      list_reminders: 'Looked at your reminders',
      add_reminder: `Added a reminder: ${clip(i.text, 50)}`,
      update_reminder: 'Changed a reminder',
      complete_reminder: i.done === false ? 'Reopened a reminder' : 'Ticked off a reminder',
      add_focus_block: `Blocked time: ${clip(i.title, 50)}`,
      add_project: `Added ${i.name || base(i.folder) || 'a project'} to your workspace`,
      remove_project: `Removed ${i.project ?? 'a project'} from your workspace`,
      approve: 'Asked for your OK',
    };
    return { text: words[mh] ?? mh.replace(/_/g, ' '), detail: mh === 'create_packet' && out?.packet_id ? String(out.packet_id) : undefined };
  }
  const mcp = name.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
  if (mcp) return { text: `Used ${mcp[2].replace(/_/g, ' ')}`, detail: mcp[1] };
  switch (name) {
    case 'Read':
      return { text: `Read ${base(i.file_path) || 'a file'}` };
    case 'read': // Cursor
      return { text: `Read ${base(i.path) || 'a file'}` };
    case 'edit': // Cursor: writes and edits alike
      return { text: `Edited ${base(i.path) || 'a file'}` };
    case 'Write':
      return { text: `Wrote ${base(i.file_path) || 'a file'}` };
    case 'Edit':
    case 'MultiEdit':
      return { text: `Edited ${base(i.file_path) || 'a file'}` };
    case 'NotebookEdit':
      return { text: `Edited ${base(i.notebook_path) || 'a notebook'}` };
    case 'Grep':
      return { text: `Searched for “${clip(i.pattern, 40)}”`, detail: output !== undefined ? `${lines} match${lines === 1 ? '' : 'es'}` : base(i.path) || undefined };
    case 'Glob':
      return { text: `Looked for ${clip(i.pattern, 40)}`, detail: output !== undefined ? `${lines} file${lines === 1 ? '' : 's'}` : undefined };
    case 'LS':
      return { text: `Listed ${base(i.path) || 'a folder'}` };
    case 'Bash':
    case 'shell': {
      const cmd = clip(Array.isArray(i.command) ? i.command.join(' ') : i.command, 48);
      return { text: `Ran ${cmd}`, command: cmd };
    }
    case 'WebFetch':
      return { text: `Read ${host(i.url)}` };
    case 'WebSearch':
    case 'web_search':
      return { text: `Searched the web for “${clip(i.query, 40)}”` };
    case 'Task':
    case 'Agent':
      return { text: `Handed off: ${clip(i.description ?? i.prompt, 50)}` };
    case 'TodoWrite':
      return { text: 'Updated its plan' };
    case 'getMcpTools': // Cursor looks a tool up before it calls it (WP-28)
      return { text: i.server === 'metaharness' ? 'Looked up the Meta-Harness tools' : i.server ? `Looked up ${i.server}'s tools` : 'Looked up its tools' };
    case 'file_change': {
      const files = Array.isArray(i.changes) ? i.changes.map((c: any) => base(c.path)).filter(Boolean) : [];
      return { text: files.length === 1 ? `Edited ${files[0]}` : `Edited ${files.length || 'some'} files`, detail: files.length > 1 ? clip(files.join(', '), 50) : undefined };
    }
    default:
      return { text: name };
  }
}
