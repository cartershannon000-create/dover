import { AgentKind, HarnessEventBody, PermissionProfile } from '../core/types';

export interface DetectResult {
  installed: boolean;
  binPath?: string;
  version?: string;
  /** undefined = this CLI has no cheap, reliable login check. */
  loggedIn?: boolean;
  note?: string;
}

export interface AdapterCapabilities {
  mcp: boolean;
  permissionRouting: boolean;
  multiTurnStdin: boolean;
  resume: boolean;
  /** False until verified in M0 on this platform; start() refuses to run unverified adapters. */
  verified: boolean;
}

export interface StartOpts {
  /** Always a harness-created worktree for project agents (D6). */
  cwd: string;
  prompt: string;
  model?: string;
  /** Handoff preamble (CONTEXT.md + recent results + rules), first turn only (spec §4.8). */
  systemAppend?: string;
  /** Extra directories the agent must be able to write, e.g. the repo's shared .git dir. */
  writableDirs?: string[];
  /** MCP config JSON file (CoS only, M4). */
  mcpConfigFile?: string;
  permissionProfile: PermissionProfile;
  /** Network access for the sandbox (needed to push in PR finish mode). */
  network?: boolean;
  /**
   * Ask the user before tools run (profile "ask", spec §4.6): the CLI calls this MCP tool for each
   * permission prompt. `configFile` declares the server; `tool` is the full tool name.
   */
  approvals?: { configFile: string; tool: string };
  /** Only the Meta-Harness MCP tools, no built-in ones (the Chief of Staff, spec §4.7). */
  mcpOnly?: boolean;
  /** The MCP server as a stdio command, for CLIs configured that way (Codex). */
  mcpBridge?: { command: string; args: string[]; env?: Record<string, string> };
  /** No tools at all: the summarizer only reads its prompt and answers (spec §4.11). */
  toolless?: boolean;
  /** Scratch folder for temp files (e.g. system prompt file). */
  tmpDir: string;
}

export interface AgentRun {
  events: AsyncIterable<HarnessEventBody>;
  /** Kill the process; the stream ends with turn_end{reason:'interrupted'}. */
  kill(): void;
  readonly pid: number | undefined;
}

export interface AgentAdapter {
  readonly kind: AgentKind;
  readonly label: string;
  readonly capabilities: AdapterCapabilities;
  detect(): Promise<DetectResult>;
  /** New session. sessionId may be pre-assigned by the adapter (Claude) or reported via a 'session' event. */
  start(opts: StartOpts): AgentRun;
  resume(sessionId: string, opts: StartOpts): AgentRun;
  /** Command for raw terminal mode (D18), resumed into the same session. */
  terminalCommand(sessionId: string): Promise<{ cmd: string; args: string[] }>;
  nativeSessionPath(sessionId: string, cwd: string): string | undefined;
}

export interface AdapterSettings {
  path?: string;
  useWsl?: boolean;
}
