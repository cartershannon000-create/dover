import { randomBytes, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { ensureDir } from '../core/fsutil';
import { listHistory } from '../core/history';
import { findPacket, parseFrontmatter } from '../core/packets';
import { HarnessPaths, repoPaths } from '../core/paths';
import type { ProjectRegistry } from '../core/registry';
import type { Supervisor } from '../core/supervisor';
import { ACTIVE_STATUSES, AGENT_KINDS, AgentKind, RunRecord, RunSource, RunStatus } from '../core/types';

// The Chief of Staff's tools (spec §4.7, D2, D11): an MCP server on 127.0.0.1, streamable HTTP,
// with a bearer token made fresh each time the background process starts. The CoS sees projects
// only through these tools, and the guardrails live here, not in its prompt:
//  - dispatch is refused while dispatch is paused, and while a depends_on packet isn't done;
//  - over the concurrency cap a dispatch waits in the queue (D6) and says so;
//  - every run gets its own harness-made worktree (the Supervisor never runs in a checkout).
// Plain JSON-RPC over HTTP, no SDK: the protocol surface used here is small and stable.

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'metaharness', version: '0.1.0' };

type Json = Record<string, unknown>;

interface Tool {
  name: string;
  description: string;
  inputSchema: Json;
  run: (args: Json) => Promise<unknown>;
}

class ToolError extends Error {}

const str = { type: 'string' };
const strList = { type: 'array', items: str };

export interface McpDeps {
  sup: Supervisor;
  registry: ProjectRegistry;
  paths: HarnessPaths;
  log?: (m: string) => void;
}

/** `todo:<id>` / `issue:<owner/repo#n>` from an intake message → the run's source and its link back. */
export function intakeSource(tag: unknown): { source: RunSource; sourceRef?: string } {
  const m = /^(todo|issue):(.+)$/.exec(String(tag ?? '').trim());
  return m ? { source: m[1] as RunSource, sourceRef: m[2].trim() } : { source: 'chat' };
}

export class McpServer {
  readonly token = randomBytes(24).toString('base64url');
  private server?: http.Server;
  private port = 0;
  private readonly tools: Tool[];

  constructor(private readonly deps: McpDeps) {
    this.tools = this.defineTools();
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  async listen(port = 0): Promise<void> {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, '127.0.0.1', () => resolve());
    });
    this.port = (this.server.address() as { port: number }).port;
  }

  close(): void {
    this.server?.close();
  }

  /**
   * An MCP config for one project run in an "ask" project (spec §4.6): its server is this run's
   * own endpoint, which offers only the `approve` tool, so a project agent never sees the CoS tools.
   */
  writeRunConfig(runId: string): { configFile: string; tool: string } {
    const file = path.join(this.deps.paths.tmpDir, 'approvals', `${runId}.json`);
    ensureDir(path.dirname(file));
    const url = `http://127.0.0.1:${this.port}/mcp/run/${encodeURIComponent(runId)}`;
    const config = { mcpServers: { metaharness: { type: 'http', url, headers: { Authorization: `Bearer ${this.token}` } } } };
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    return { configFile: file, tool: 'mcp__metaharness__approve' };
  }

  /**
   * Write the connection details for the CoS: an MCP config that Claude Code reads with
   * --mcp-config, readable only by this user (it carries the token).
   */
  writeConfig(): string {
    const file = path.join(this.deps.paths.cosDir, 'mcp.json');
    ensureDir(path.dirname(file));
    const config = { mcpServers: { metaharness: { type: 'http', url: this.url, headers: { Authorization: `Bearer ${this.token}` } } } };
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* Windows: the home folder's ACL applies */
    }
    return file;
  }

  // ------------------------------------------------------------------ HTTP

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    // DNS-rebinding guard: browsers send Origin; only local pages could be allowed, and none need to be.
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(403, { error: 'origin not allowed' });
    if (req.headers.authorization !== `Bearer ${this.token}`) return send(401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
    if (!req.url?.startsWith('/mcp')) return send(404, { error: 'not found' });
    if (req.method === 'DELETE') return send(200);
    if (req.method !== 'POST') return send(405, { error: 'POST JSON-RPC to /mcp' }, { Allow: 'POST' });

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const batch = Array.isArray(body);
    const msgs = (batch ? body : [body]) as Json[];
    const runId = /^\/mcp\/run\/([^/?]+)/.exec(req.url)?.[1];
    const tools = runId ? [this.approveTool(decodeURIComponent(runId))] : this.tools;
    const replies = (await Promise.all(msgs.map((m) => this.rpc(m, tools)))).filter((r): r is Json => r !== undefined);
    const headers: Record<string, string> = {};
    if (msgs.some((m) => m.method === 'initialize')) headers['Mcp-Session-Id'] = randomUUID();
    if (!replies.length) return send(202, undefined, headers);
    send(200, batch ? replies : replies[0], headers);
  }

  /** One JSON-RPC message; undefined for notifications. */
  private async rpc(m: Json, tools: Tool[]): Promise<Json | undefined> {
    const id = m.id as string | number | undefined;
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    if (id === undefined || id === null) return undefined; // notifications/initialized, cancelled, …
    const params = (m.params ?? {}) as Json;
    switch (m.method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '');
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            'Meta-Harness: plan work as intent packets (create_packet), then start them (dispatch). Each run gets its own git worktree and branch; you never touch repositories directly. Check progress with list_runs and get_project_status, and read finished work with read_result.',
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case 'tools/call': {
        const tool = tools.find((t) => t.name === params.name);
        if (!tool) return fail(-32602, `Unknown tool ${String(params.name)}`);
        try {
          const value = await tool.run((params.arguments ?? {}) as Json);
          this.deps.log?.(`mcp ${tool.name}`);
          return reply({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
        } catch (err) {
          return reply({ content: [{ type: 'text', text: (err as Error).message }], isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${String(m.method)}`);
    }
  }

  // ------------------------------------------------------------------ tools

  private project(id: unknown) {
    const p = this.deps.registry.get(String(id ?? '')) ?? this.deps.registry.list().find((x) => x.name === id);
    if (!p) throw new ToolError(`No project "${String(id)}". Call list_projects for the ids.`);
    return p;
  }

  /** "api-core/0042", or a bare "0042" with `project` given. */
  private packetRef(ref: unknown, project?: unknown): { project: ReturnType<McpServer['project']>; packetId: string } {
    const text = String(ref ?? '');
    const m = /^(.+)\/(\d{4,})$/.exec(text);
    if (m) return { project: this.project(m[1]), packetId: m[2] };
    if (/^\d{4,}$/.test(text) && project) return { project: this.project(project), packetId: text };
    throw new ToolError(`Packet ids look like "<project>/0042" (got "${text}").`);
  }

  private summary(r: RunRecord) {
    return {
      run_id: r.runId,
      packet_id: `${r.projectId}/${r.packetId}`,
      project: r.projectId,
      title: r.title,
      agent: r.agent,
      state: r.status,
      outcome: r.outcome,
      branch: r.branch,
      pr_url: r.prUrl,
      last_error: r.lastError,
      updated: r.updatedAt,
    };
  }

  /** depends_on entries not yet done (a done run, or a result packet with status done). */
  private unmet(projectId: string, deps: string[]): string[] {
    return deps.filter((d) => {
      const { project, packetId } = this.packetRef(d.includes('/') ? d : `${projectId}/${d}`);
      const run = this.deps.sup.runs(project.id).find((r) => r.packetId === packetId);
      if (run?.status === 'done' && run.outcome !== 'discarded') return false;
      const result = findPacket(project.repoPath, packetId, 'result');
      return !(result && parseFrontmatter(fs.readFileSync(result, 'utf8')).status === 'done');
    });
  }

  /** The permission-prompt tool for one run: waits for the user's answer in the Approval Drawer. */
  private approveTool(runId: string): Tool {
    return {
      name: 'approve',
      description: 'Ask the user whether a tool may run.',
      inputSchema: { type: 'object', properties: { tool_name: str, input: { type: 'object' }, tool_use_id: str }, required: ['tool_name'] },
      run: async (a) => this.deps.sup.requestApproval(runId, String(a.tool_name ?? 'tool'), a.input ?? {}),
    };
  }

  private defineTools(): Tool[] {
    const { sup, registry } = this.deps;
    return [
      {
        name: 'list_projects',
        description: 'Projects Meta-Harness manages: id, name, default agent, how work is finished (local review or pull request), and run counts.',
        inputSchema: { type: 'object', properties: {} },
        run: async () =>
          registry.list().map((p) => {
            const runs = sup.runs(p.id);
            return {
              id: p.id,
              name: p.name,
              default_agent: p.defaultAgent,
              finish_mode: p.finishMode,
              active_runs: runs.filter((r) => ACTIVE_STATUSES.includes(r.status)).length,
              queued_runs: runs.filter((r) => r.status === 'queued').length,
              open_runs: runs.filter((r) => r.status !== 'done' && r.status !== 'cancelled').length,
            };
          }),
      },
      {
        name: 'get_project_status',
        description: "A project's CONTEXT.md (its handoff notes), its open runs, and the last 5 result summaries.",
        inputSchema: { type: 'object', properties: { project: str }, required: ['project'] },
        run: async (a) => {
          const p = this.project(a.project);
          let context = '';
          try {
            context = fs.readFileSync(repoPaths.context(p.repoPath), 'utf8');
          } catch {
            /* none yet */
          }
          const runs = sup.runs(p.id);
          return {
            project: p.id,
            context,
            open_runs: runs.filter((r) => r.status !== 'done' && r.status !== 'cancelled').map((r) => this.summary(r)),
            recent_results: listHistory(p.repoPath, p.id, runs, 5).map((h) => ({
              packet_id: `${p.id}/${h.packetId}`,
              title: h.title,
              status: h.resultStatus ?? h.status,
              outcome: h.outcome,
              when: h.when,
              summary: h.summary ?? '',
            })),
          };
        },
      },
      {
        name: 'create_packet',
        description:
          'Write an intent packet: one unit of work for one agent in one project. Nothing starts until you dispatch it. Make the goal and acceptance criteria concrete enough that an agent with no other context can finish and check the work.',
        inputSchema: {
          type: 'object',
          properties: {
            project: str,
            title: { type: 'string', description: 'Short, imperative: "Fix token refresh race".' },
            goal: str,
            context: { type: 'string', description: 'Background the agent needs that the repo does not tell it.' },
            constraints: strList,
            acceptance: { ...strList, description: 'How to tell it is done: tests to pass, behaviour to see.' },
            files: { ...strList, description: 'Files or folders likely involved.' },
            agent: { type: 'string', enum: [...AGENT_KINDS], description: "Defaults to the project's agent." },
            model: str,
            depends_on: { ...strList, description: 'Packet ids ("project/0041") that must be done before this one can be dispatched.' },
            intake: { type: 'string', description: 'The intake tag from the message this work came from ("todo:…" or "issue:…"), so Meta-Harness can link it. Omit for work the user typed to you.' },
          },
          required: ['project', 'title', 'goal'],
        },
        run: async (a) => {
          const p = this.project(a.project);
          if (!String(a.title ?? '').trim() || !String(a.goal ?? '').trim()) throw new ToolError('A packet needs a title and a goal.');
          const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : undefined);
          const dependsOn = list(a.depends_on)?.map((d) => (d.includes('/') ? d : `${p.id}/${d}`));
          for (const d of dependsOn ?? []) this.packetRef(d);
          const res = sup.createPacket({
            projectId: p.id,
            title: String(a.title).trim(),
            body: { goal: String(a.goal), context: a.context ? String(a.context) : undefined, constraints: list(a.constraints), acceptance: list(a.acceptance), files: list(a.files) },
            agent: a.agent ? (String(a.agent) as AgentKind) : undefined,
            model: a.model ? String(a.model) : undefined,
            dependsOn,
            ...intakeSource(a.intake),
            createdBy: 'cos',
          });
          return { packet_id: `${p.id}/${res.packetId}`, file: res.file };
        },
      },
      {
        name: 'dispatch',
        description:
          "Start the run for a packet: Meta-Harness makes its worktree and branch and starts the agent. Over the concurrency cap it waits in the queue. Refused while dispatch is paused or while a depends_on packet isn't done.",
        inputSchema: { type: 'object', properties: { packet_id: str, project: str }, required: ['packet_id'] },
        run: async (a) => {
          const { project, packetId } = this.packetRef(a.packet_id, a.project);
          if (sup.paused) return { rejected: 'Dispatch is paused by the user. Wait, or ask them to resume it.' };
          const intent = findPacket(project.repoPath, packetId, 'intent');
          if (!intent) throw new ToolError(`No packet ${project.id}/${packetId}. Create it with create_packet first.`);
          const deps = parseFrontmatter(fs.readFileSync(intent, 'utf8')).depends_on;
          const unmet = this.unmet(project.id, Array.isArray(deps) ? deps.map(String) : []);
          if (unmet.length) return { rejected: `Waiting on ${unmet.join(', ')}: dispatch this once they are done.` };
          const run = await sup.dispatchPacket(project.id, packetId);
          const now = sup.get(run.runId) ?? run;
          return { run_id: run.runId, state: now.status === 'queued' ? 'queued' : 'starting', branch: run.branch };
        },
      },
      {
        name: 'cancel',
        description: 'Stop a run for good. Its work stays on its branch; the user decides what to do with it.',
        inputSchema: { type: 'object', properties: { run_id: str }, required: ['run_id'] },
        run: async (a) => {
          const run = sup.get(String(a.run_id ?? ''));
          if (!run) throw new ToolError(`No run ${String(a.run_id)}.`);
          if (run.status === 'done' || run.status === 'cancelled') return { run_id: run.runId, state: run.status };
          sup.cancel(run.runId);
          return { run_id: run.runId, state: 'cancelled' };
        },
      },
      {
        name: 'read_result',
        description: "A finished packet's result: summary, changes, tests, open questions, suggested next steps.",
        inputSchema: { type: 'object', properties: { packet_id: str, project: str }, required: ['packet_id'] },
        run: async (a) => {
          const { project, packetId } = this.packetRef(a.packet_id, a.project);
          const file = findPacket(project.repoPath, packetId, 'result');
          if (file) return fs.readFileSync(file, 'utf8');
          const run = sup.runs(project.id).find((r) => r.packetId === packetId);
          throw new ToolError(run ? `No result yet: the run is ${run.status}.` : `No result for ${project.id}/${packetId}; it hasn't been dispatched.`);
        },
      },
      {
        name: 'list_runs',
        description: 'Runs, newest first, optionally for one project and/or in one state (queued, running, idle, review, pr_open, failed, done, …).',
        inputSchema: { type: 'object', properties: { project: str, state: str } },
        run: async (a) => {
          const projectId = a.project ? this.project(a.project).id : undefined;
          return sup
            .runs(projectId)
            .filter((r) => !a.state || r.status === (a.state as RunStatus))
            .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))
            .slice(0, 50)
            .map((r) => this.summary(r));
        },
      },
    ];
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 4 * 1024 * 1024) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
