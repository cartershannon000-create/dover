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
  /** MCP config JSON file with the Meta-Harness tools (the Chief of Staff), added to the user's own MCP servers. */
  mcpConfigFile?: string;
  permissionProfile: PermissionProfile;
  /**
   * Ask the user before tools run (profile "ask", spec §4.6): the CLI calls this MCP tool for each
   * permission prompt. `configFile` declares the server; `tool` is the full tool name.
   */
  approvals?: { configFile: string; tool: string };
  /** The Meta-Harness MCP server as a stdio command, for CLIs configured that way (Codex). */
  mcpBridge?: { command: string; args: string[]; env?: Record<string, string> };
  /**
   * The Meta-Harness tools as a stdio bridge whose launch line goes in a file the agent can read
   * and edit (Cursor's .cursor/mcp.json, D36). `args` carry only a non-secret selector; `grant()`
   * makes a secret for one launch, passed in the CLI's own environment, which the bridge checks.
   */
  scopedBridge?: ScopedBridge;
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

export interface ScopedBridge {
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Issue the grant for one launch: put `value` in the CLI's environment as `env`; `release` when it ends. */
  grant(): { env: string; value: string; release(): void };
  /** Where an adapter keeps what it must restore after the run (a file it changed), so a crash can be undone. */
  stateDir: string;
}
