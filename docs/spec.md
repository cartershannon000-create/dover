# Multi-Project Meta-Harness for VS Code
**Product Requirements, System Architecture, and User Stories**

Status: **Draft v0.4** · 2026-12-07 · Build: M1 and M3 finish flows done, M0 partly done (see `metaharness/README.md`) · Decisions are numbered `D#` (Appendix A). Open items are `Q#` (Appendix B). Things to verify before building are `V#` (§8).

---

## 1. Executive Summary & Core Philosophy

The **Multi-Project Meta-Harness** is a Visual Studio Code extension that coordinates coding agents across multiple repositories without a custom editor fork. It does not re-implement LLM tool-calling loops or pay per-token API fees. Instead it starts the vendors' own CLIs as local child processes: `claude`, `codex`, Cursor's `cursor-agent`, and GitHub's `copilot` (D3, D7). Each agent therefore runs on your existing flat-rate subscription and keeps that CLI's built-in tools, context compaction, and permission controls.

Inspired by **Tenex's MetaHarness** architecture (*"Context as code"* and *"Every agent starts senior"*; source link pending, Q10). Principles:

- **Start the vendor's CLI; don't rebuild it.** The harness launches and monitors agents. It never runs its own model loop.
- **Context as code.** All context passed between agents lives in plain files (intent packets, result packets, `CONTEXT.md`). You can read them, diff them, and hand them to another tool.
- **Every agent starts senior.** No agent starts cold. Each one receives its intent packet, the project's handoff doc, and recent results.
- **Isolation by default.** A project agent sees only its own worktree. The Chief of Staff sees only summaries, never project transcripts or code.
- **Local-first.** History stays on the machine (D16). The only thing that leaves it is what an agent pushes to git.

---

## 2. Goals, Non-Goals, User

**User.** One developer (the owner) with two machines: a **macOS** personal machine where the extension is developed, and a **Windows** work machine where it's installed from a GitHub Release (D1, D5, D8).

**Goals**
- G1. Run Claude Code, Codex, Cursor agent, and Copilot agents side by side across many repos from one VS Code window.
- G2. A Chief of Staff (CoS) agent turns intent into scoped packets and dispatches project agents on its own (D2).
- G3. Every agent session is recorded, summarized, and handed off automatically, so you can audit any chat and any agent can pick up a project cold.
- G4. A planning pane (week strip, to-dos, reminders, calendars) next to the agents, where a to-do can start work.
- G5. Works the same on macOS and native Windows.

**Non-goals (v1)**
- Forking VS Code, or reimplementing any agent loop or tool.
- Using the VS Code Language Model API (D7).
- Marketplace publishing, multiple users, telemetry.
- Cloud sync of harness data (D16).
- Agents that keep running after VS Code closes; there is no background daemon (D4).

---

## 3. Workspace UI Architecture

The extension runs inside the official Microsoft VS Code, so all existing extensions, themes, linters, debuggers, and Remote SSH keep working. It has three panes:

```text
+-----------------------+-----------------------------------+------------------------+
|  LEFT SIDEBAR         |  CENTER STAGE                     |  RIGHT SECONDARY BAR   |
|  (Workspace Tree)     |  (Dual-Mode Execution Canvas)     |  (Weekly Command Bar)  |
+-----------------------+-----------------------------------+------------------------+
| [*] Chief of Staff    | [CoS Mode] OR [Project Chat Mode] | [Weekly Strip: M-S]    |
|                       |                                   |  - Day Agenda & Sync   |
| v Project: api-core   |  - CoS: Cross-repo dispatch cards |  - Focus Blocks        |
|   [Claude Opus] ● Run |    & scoped intent packets        |                        |
|   └─ wt: auth-fix     |                                   | [Project To-Dos]       |
|                       |  - Project: Clean parsed JSONL    |  - [api-core] Task ▶   |
| v Project: web-app    |    chat OR Raw Terminal PTY       |  - [web-app]  Task ▶   |
|   [Cursor]      ○ Idl |    toggle (/model, /compact)      |                        |
|                       |                                   | [Reminders & Nudges]   |
| v Project: mobile     |  - Approval Interceptor Drawer    |  - "3:00 PM Check PR"  |
|   [Codex]       ! Apr |                                   |                        |
+-----------------------+-----------------------------------+------------------------+
| [+ Add] [Auth] [Cfg]  |                                   | [+ Add Todo/Reminder]  |
+-----------------------+-----------------------------------+------------------------+
```

### 3.1 Left: Workspace Tree (VS Code `TreeView` in its own Activity Bar container)
> **As built (D24):** Meta-Harness is an editor tab that can be opened more than once, with Workspace, Chat and Reminders panes. The same sections are also available in the right side bar.
- **Nodes:** `Chief of Staff` → `Project` → `Run` (agent + model + status) → `Worktree`. Each project also has a **History** node that lists past sessions.
- **Status icons:** `●` running · `○` idle · `!` awaiting approval · `⏸` queued · `⟳` resuming · `⚠` stalled/failed · `✓` done.
- **Footer actions:** `+ Add` (register a repo) · `Auth` (shows install and login status for each CLI, from `adapter.detect()`) · `Cfg` (opens settings).
- **Context menu on a run:** Open chat · Open terminal · Stop · Resume · Reveal worktree · Open `CONTEXT.md` · Open transcript.
- **Status bar:** running/queued counts, plus a **Pause Dispatch** toggle (kill switch, §4.4).

### 3.2 Center: Execution Canvas (a single `WebviewPanel` in the editor area)
- **CoS mode:** a chat with the CoS. Each dispatch shows as a card with packet ID, project, agent, status, and links to the intent and result packets. Cards update live.
- **Project mode:** the parsed chat for one run (messages, collapsible tool calls, diffs, token usage). Includes:
  - a **Chat ⇄ Terminal** toggle (§4.5)
  - the **Approval Drawer** (§4.6)
  - **Diff Review** for projects with `finishMode: "local"` (§4.9)
- **History view:** a read-only replay of any past transcript, for audits.

### 3.3 Right: Weekly Command Bar (`WebviewView`, aimed at the secondary side bar; see V9)
- Week strip (Mon–Sun) showing merged local, Outlook, and Google events, plus focus blocks.
- Project to-dos, each with a **▶** button that sends it to the CoS (D13).
- Reminders and nudges.
- A **Close Day** button (D15) and `+ Add Todo/Reminder`.

**Webview tech:** React, bundled by esbuild (the same bundler as the extension host, so Vite isn't needed). They talk to the extension through typed `postMessage` messages.

---

## 4. System Architecture

### 4.1 Components

```text
VS Code Extension Host (per window; only one window owns the Supervisor)
┌────────────────────────────────────────────────────────────────────┐
│ UI: TreeView · Center WebviewPanel · Right WebviewView · StatusBar │
│                     │ typed postMessage                            │
│ Core services                                                      │
│  ├─ ProjectRegistry    ~/MetaHarness/projects.json                 │
│  ├─ Supervisor         queue · caps · lifecycle · auto-resume      │
│  │    └─ Adapters      claude │ codex │ cursor │ copilot           │
│  ├─ CoS MCP Server     127.0.0.1:<port>, bearer token              │
│  ├─ WorktreeManager    git worktree add/remove · finish flows      │
│  ├─ TranscriptRecorder append-only JSONL per session               │
│  ├─ Summarizer         session → result packet + CONTEXT.md        │
│  ├─ Scheduler          daily summary · recurring jobs · reminders  │
│  ├─ Intake             CoS chat · to-do ▶ · GitHub issues          │
│  └─ Calendar           local · Microsoft Graph · Google · .ics     │
└────────────────────────────────────────────────────────────────────┘
        │ child_process (cross-spawn)              │ fs
   claude · codex · cursor-agent · copilot     <repo>/.metaharness/  ~/MetaHarness/
```

### 4.2 Agent adapter contract

All four CLIs sit behind a single interface. Everything above the adapters sees only `HarnessEvent`s.

```ts
type AgentKind = 'claude' | 'codex' | 'cursor' | 'copilot';

interface AgentAdapter {
  kind: AgentKind;
  detect(): Promise<{ installed: boolean; version?: string; loggedIn: boolean; binPath?: string }>;
  capabilities: {
    mcp: boolean;               // can attach the CoS MCP server
    permissionRouting: boolean; // can send approval prompts to the harness
    multiTurnStdin: boolean;    // one process for many turns vs. one process per turn
    resume: boolean;
  };
  start(opts: StartOpts): AgentRun;
  resume(sessionId: string, prompt: string, opts: StartOpts): AgentRun;
  terminalCommand(sessionId: string, cwd: string): { cmd: string; args: string[] };
  nativeSessionPath(sessionId: string, cwd: string): string | undefined;
}

interface StartOpts {
  cwd: string;                     // always a worktree for project agents (D6)
  prompt: string;
  model?: string;
  systemAppend?: string;           // handoff preamble (§4.8)
  mcpServers?: McpServerRef[];     // CoS only
  permissionProfile: 'auto' | 'ask';
  useWsl?: boolean;                // D8
}

interface AgentRun {
  events: AsyncIterable<HarnessEvent>;
  sessionId: Promise<string>;
  send(text: string): Promise<void>; // next turn (may respawn with resume)
  interrupt(): Promise<void>;
  kill(): Promise<void>;
}

type HarnessEvent = { ts: string; seq: number } & (
  | { t: 'session'; sessionId: string; model?: string }
  | { t: 'text'; role: 'user' | 'assistant'; text: string }
  | { t: 'thinking'; text: string }              // the model's visible reasoning (D29)
  | { t: 'tool_call'; id: string; name: string; input: unknown }
  | { t: 'tool_result'; id: string; ok: boolean; output?: string }
  | { t: 'approval_request'; id: string; tool: string; detail: string }
  | { t: 'usage'; inputTokens?: number; outputTokens?: number }
  | { t: 'turn_end'; reason: 'done' | 'error' | 'interrupted' }
  | { t: 'error'; message: string }
);
```

### 4.3 Per-CLI integration matrix

> **Superseded by [`metaharness/docs/m0-capability-matrix.md`](metaharness/docs/m0-capability-matrix.md)**: Claude Code and Cursor verified live on macOS; Codex partly (login expired); Copilot not yet installed; Windows not yet checked. The table below is kept for reference.
>
> *As built (WP-05):* Cursor needs `--trust` in `-p` mode, takes its prompt on stdin, and resumes with `--resume <id>`. MCP can't be attached per run (no config-file flag), and there is no approval routing: without `--force`, shell commands are rejected outright. So `mcp` and `permissionRouting` are false, and the Chief of Staff refuses to run on Cursor.

| | Structured output | Resume | Attach MCP (CoS) | Approval routing | Windows |
|---|---|---|---|---|---|
| **Claude Code** | `claude -p --output-format stream-json --verbose` (`--input-format stream-json` for multi-turn) | `--resume <id>` | `--mcp-config <file>` | `--permission-prompt-tool` → harness MCP; `--permission-mode` | Native (needs Git for Windows) |
| **Codex** | `codex exec --json` | `codex exec resume <id>` | `-c mcp_servers.*` overrides / `config.toml` | Approval and sandbox flags; assume no external routing | Verify native; WSL fallback |
| **Cursor** | `cursor-agent -p --output-format stream-json` | `--resume <id>` | `.cursor/mcp.json` in cwd | CLI allowlists / force flag; assume no routing | Verify native; WSL fallback |
| **Copilot** | `copilot -p "<prompt>"` (+ tool-permission flags) | `--resume` | MCP config flag or file | `--allow-tool` / `--allow-all-tools`; assume no routing | Native (PowerShell) |

### 4.4 Supervisor and run lifecycle

```text
queued → starting → running ⇄ awaiting_approval → idle (turn finished; waiting for the next message)
idle → queued (next message) · error → failed (can be resumed) · any → cancelled
idle → Finish → review (local) → Merge → done   |   Discard → cancelled           (§4.9, D23)
idle → Finish / PR detected → pr_open → PR merged → done   |   PR closed → cancelled
                        │
                        └─ (window reload/close) → interrupted → queued (auto-resume, D9)
                                                       └─ 3rd consecutive interrupt → stalled
running ⇄ interactive (terminal mode, §4.5)
```

- **Caps (D6):** at most 4 project runs at once in total, and 2 per project; both configurable. The CoS and summarizer runs are **not** counted toward these caps (otherwise they could deadlock), but only one of each may run at a time.
- **Queue order:** user-started runs, then CoS chat, then GitHub issues, then schedules; first-in, first-out within each level.
- **State** goes to `~/MetaHarness/state.json` on every transition, written atomically (write to a temp file, then rename).
- **Single owner:** `~/MetaHarness/supervisor.lock` (holding a PID and heartbeat) makes exactly one VS Code window the owner of the Supervisor. Other windows show state read-only. If the heartbeat is more than 30 s old, another window may take over.
- **On activation (D9):** runs found in `starting`, `running`, or `awaiting_approval` are marked `interrupted` and queued for resume. They are resumed with: *"You were interrupted by an editor restart. Check the worktree state (git status, last commit) and continue the task."*
- **Kill switch (D2):** `Meta-Harness: Stop All` kills every run and pauses dispatch. `Pause Dispatch` (status bar) stops new runs while letting current ones finish.
- **Audit:** every dispatch, cancel, resume, guardrail rejection, and approval decision is appended to `~/MetaHarness/audit/dispatch.jsonl`.

### 4.5 Chat mode vs. terminal mode (D18)
- **Chat (default):** a headless process whose event stream is parsed and shown in the center pane.
- **Terminal:** can only be switched on between turns. It opens a VS Code integrated terminal in the editor area, running `adapter.terminalCommand(sessionId)` in the worktree, so you get the CLI's own interface (`/model`, `/compact`, …). Run status becomes `interactive` and the Supervisor sends it no turns.
- **Closing the terminal:** the harness imports the CLI's native session file into the transcript and switches back to chat mode.
- The terminal is VS Code's own PTY, so the extension ships **no native modules** and one universal VSIX covers macOS and Windows.

### 4.6 Permissions and the Approval Drawer
- **Profile `auto` (default):** each agent runs in its CLI's most permissive mode, with cwd set to its worktree. This matches the owner's current way of working.
- **Profile `ask` (per project):**
  - For adapters that can route approvals (Claude Code), each prompt appears in the Approval Drawer and the tree shows `!`. The drawer shows the tool, its arguments or a diff preview, and **Allow once / Allow for session / Deny with message**.
  - For adapters that can't route, `ask` falls back to that CLI's own allowlist config, and the project shows a note that approvals happen inside the CLI.
- *As built (WP-12):* Claude Code's `--permission-prompt-tool` points at a per-run MCP endpoint (`/mcp/run/<runId>`) that offers only `approve`, so project agents can't reach the CoS tools. "Allow for session" is labelled **Allow for this task**: it lasts for the run. The toggle is **Ask before tools run** in the project's ⋯ menu.
- **Hard rule (D6), independent of profile:** the Supervisor refuses any project run whose cwd isn't a harness-created worktree. Note: in `auto` mode this is enforced when work is dispatched, **not** by an OS sandbox (Risk R3).

### 4.7 Chief of Staff (D2, D11)
- **Workspace:** `~/MetaHarness/cos/`, with every registered project added (`--add-dir` / writable roots). *As built (D28):* the CoS has its CLI's full tool set plus the MCP tools below.
- **Agent:** set by `metaharness.cos.agent` (default: your main agent; D32). **Model:** `metaharness.cos.model` (default: that agent's cheapest model; D32). **Name:** `metaharness.cos.name`.
- **Instructions:** `cos/AGENTS.md`, mirrored to `cos/CLAUDE.md` for Claude.
- **Session lifetime (proposed default, Q9):** one CoS session per day, started with the previous day's digest. The CLI handles compaction within the day.
- **MCP server:** streamable HTTP on `127.0.0.1:<random port>`, with a bearer token generated each time the extension activates. A small stdio→HTTP bridge script ships in the VSIX for CLIs that only support stdio MCP (V5). Guardrails are enforced here:

| Tool | Input | Returns / effect |
|---|---|---|
| `list_projects` | – | id, name, default agent, finishMode, active runs |
| `get_project_status` | `project` | `CONTEXT.md`, active/queued runs, last 5 result summaries |
| `create_packet` | `project, title, goal, constraints[], acceptance[], files[], agent?, depends_on[]?` | writes the intent packet; returns its `id` |
| `dispatch` | `packet_id` | `{ run_id, state: 'starting' | 'queued' }`, or `{ rejected: reason }` (cap, paused, missing dependency) |
| `cancel` | `run_id` | kills the run; result status `cancelled` |
| `read_result` | `packet_id` | the result packet |
| `list_runs` | `project?, state?` | run summaries |
| `task_status` | `run_id` | state, current step, and the task's last reply in its own words (D34) |
| `ask_task` | `run_id, message, wait_seconds?` | passes a question or instruction to the task's agent in its own session; returns its reply, or `pending` after `wait_seconds` (default 90, max 300), the reply then arriving as a task update (D34) |
| `list_reminders` | `include_done?, project?` | the user's to-dos, reminders and focus blocks, with the current local time (D31) |
| `add_reminder` | `text, due?, project?` | adds to the user's Reminders; `due` is ISO or words ("tomorrow 3pm") |
| `add_focus_block` | `title, start, end, project?` | blocks time on the user's week |
| `update_reminder` / `complete_reminder` / `remove_reminder` | `id, …` | reschedule, tick off, or remove (only reminders an agent added) |
| `add_project` / `remove_project` | `folder, name?, agent?, finish_mode?` / `project` | registers or unregisters a repository (never deletes files) |

*As built (WP-08), superseded by D28:* the CoS ran in the background process with **only** the Meta-Harness tools: for Claude Code, `--tools "" --strict-mcp-config --allowedTools mcp__metaharness`. That makes "it contains no repositories, so the CoS can only see projects through MCP tools" a hard limit, not a convention. One session per day (Q9 default). Schedules keep starting runs directly rather than through the CoS.

*As built (WP-28, D36):* Cursor, which reads MCP servers only from `.cursor/mcp.json`, gets the same server through the stdio bridge: a per-run entry in the run folder's `.cursor/mcp.json` naming only a scope (`cos` or `run:<id>`), checked by the bridge against a grant the harness passes in cursor-agent's environment; approved by name with `cursor-agent mcp enable metaharness`; removed when the run ends.

*As built (WP-07):* the server runs in the background process, not a window. Its URL and token are written to `~/MetaHarness/cos/mcp.json` (owner-only) in Claude Code's `--mcp-config` format. Packet ids are `<project>/<id>`. A dispatch over the cap is queued, as D6 says, rather than rejected; `rejected` is returned only while paused or when a dependency isn't done.

### 4.8 Intent and result packets (Q5, proposed)

**Intent packet**: `<repo>/.metaharness/packets/0042-auth-fix.intent.md`. IDs count up per project and are zero-padded.

```markdown
---
id: "0042"
project: api-core
title: Fix token refresh race
agent: claude            # claude | codex | cursor | copilot (default: project default)
model: null              # optional override
source: todo             # chat | todo | issue | schedule | user
source_ref: null         # issue URL, to-do id, schedule id
branch: mh/0042-auth-fix
worktree: ../api-core.wt/0042-auth-fix
finish_mode: pr          # from project config (D12)
depends_on: []
created: 2026-12-07T15:04:00Z
created_by: cos          # cos | user
---
## Goal
## Context
## Constraints
## Acceptance criteria
## Relevant files
```

**Result packet**: `0042-auth-fix.result.md`, written by the Summarizer (D14).

```markdown
---
id: "0042"
status: done             # done | partial | failed | cancelled
sessions: [<session-id>, ...]
branch: mh/0042-auth-fix
commits: [<sha>, ...]
pr_url: null
finished: 2026-12-07T16:20:00Z
---
## Summary
## Changes
## Tests / verification
## Open questions
## Suggested next steps
```

**What an agent receives at start:** the adapter builds `systemAppend` from:
1. the project's `CONTEXT.md`
2. the last 3 result summaries
3. the standard rules: work only in this worktree, commit with clear messages, and follow the finish instructions for this project's `finishMode`

The intent packet body becomes the first prompt. Where a CLI has no system-append flag, everything is put at the start of the prompt.

### 4.9 Worktrees and finishing (D6, D12, D19)
- **Location:** a sibling folder `<repoParent>/<repo>.wt/<id>-<slug>`, with the slug at most 24 characters (for Windows path length). **Branch:** `mh/<id>-<slug>` off the project's default branch; it is fetched first when a remote exists.
- **Windows:** when a project is added, the harness checks `core.longpaths` and offers to turn it on.
- **`finishMode: "pr"`:**
  1. The agent commits, pushes, and runs `gh pr create`.
  2. The harness records the PR URL, from the result or from `gh pr list --head <branch>`.
  3. It polls the PR every 10 minutes.
  4. When the PR is merged or closed, it removes the worktree and the local branch.
- **`finishMode: "local"`:**
  1. The agent commits locally.
  2. Diff Review shows `base...branch` in VS Code's diff editor.
  3. **Merge** (into the default branch in the main checkout, done by the user, so D6 still holds) or **Discard**.
  4. The worktree is removed.
- A worktree is never force-removed while it has uncommitted changes. Instead it is flagged in the tree.
- **As built (D23):**
  - **Finish** first checks the worktree. Uncommitted changes block finishing, and the user can ask the agent to commit them.
  - In **local** mode, Finish moves the run to `review` and opens every changed file (merge-base → branch tip) in VS Code's multi-file diff editor.
  - **Merge** runs `git merge --no-ff` in the main checkout. The main checkout must be on the base branch with no tracked changes. On a conflict the merge is aborted and nothing changes, and the user can ask the agent to rebase. Nothing is pushed.
  - In **PR** mode, the run moves to `pr_open` automatically after a turn in which the agent reported a PR URL, or once the branch is pushed and `gh pr list --head` finds one. Finish does the same lookup by hand.
  - A **merged PR** force-deletes the local branch, because squash merges never look merged locally. A **closed PR** keeps the local branch if it has commits that were never pushed.
  - **Discard** force-deletes the branch after a confirmation dialog.
  - **Mark Done Without Merging** keeps both the worktree and the branch.
  - **Remove Worktree** cleans up a finished run and keeps an unmerged branch.
  - Messaging a `review` or `pr_open` run works normally, for example to address review comments. A PR run goes back to `pr_open` after the turn.

### 4.10 Storage (D16, D17)

**Per repository.** Kept out of git through `.git/info/exclude`, so the repo's tracked `.gitignore` is never modified. The harness is the only writer; agents work in worktrees and never touch this folder.

```text
<repo>/.metaharness/
├─ CONTEXT.md                         ← handoff doc; point any other tool here
├─ packets/0042-auth-fix.intent.md
├─ packets/0042-auth-fix.result.md
├─ sessions/<run-id>/            ← one folder per run (a run keeps one CLI session across turns)
│  ├─ meta.json                       ← agent, model, packet, worktree, start/end, status, usage
│  ├─ transcript.jsonl                ← HarnessEvents, appended live (survives crashes)
│  └─ native/                         ← copy of the CLI's own session file, taken when the session ends
└─ daily/2026-12-07.md
```

**Central** (machine-level, small):

```text
~/MetaHarness/            (%USERPROFILE%\MetaHarness on Windows; setting: metaharness.home)
├─ projects.json          ← registry: id, name, repoPath, defaultAgent, finishMode,
│                            permissionProfile, issueLabel
├─ state.json · supervisor.lock
├─ todos.json             ← to-dos, reminders, focus blocks
├─ schedules.json         ← recurring jobs
├─ cos/                   ← CoS workspace: AGENTS.md, daily/<date>.md digests
└─ audit/dispatch.jsonl
```

**`CONTEXT.md` format:** fixed sections (*Current state · Active work · Key decisions · Known issues · Next steps · Last updated*). The Summarizer rewrites it on every update rather than appending to it, and keeps it under about 150 lines.

**Why the harness keeps its own transcripts:** each CLI's storage has its own format and retention period (Claude Code removes transcripts older than 30 days by default). The harness copy is the audit record that lasts.

### 4.11 Summarizer and daily summaries (D14, D15)
- **Session summary trigger:** a run ends (`done`, `failed`, or `cancelled`), or a terminal-mode session closes.
- **Input:**
  - the transcript, condensed: messages, tool names, errors, and tool output truncated to 2 KB each
  - the intent packet
  - the current `CONTEXT.md`
- **Output:** the Summarizer returns the result packet and the new `CONTEXT.md` as structured text on stdout. **The harness writes the files**; the Summarizer runs with no write tools.
- **Fallback:** if the Summarizer fails, the harness writes a minimal result packet from metadata (status, commits, PR URL) and flags it for re-summarization.
- **Daily run:** at `metaharness.daily.time` (default 18:00) or when **Close Day** is clicked:
  1. For each project with activity that day, write `daily/<date>.md` from that day's result packets.
  2. Then write the cross-project digest `cos/daily/<date>.md`.

  Re-running the same day overwrites that day's files (idempotent). Days missed while VS Code was closed are caught up on activation, up to 7.
- *As built (WP-10):* daily files group result packets by the local day in their `finished` time. Today is written once after `metaharness.daily.time`. The previous 7 days are rewritten when they have results newer than their last write, so late work and missed days are caught up. With no model available, the files list the facts from the packets.
- *As built (WP-09):* the summarizer runs in the background process, one summary at a time and outside the agent cap, with no tools in a scratch folder. It answers between `<<<RESULT>>>` and `<<<CONTEXT>>>` markers and may report `partial`. Result packets also record `title`, `agent` and `run_id`; a fallback packet carries `needs_summary: true` and is retried when the background process next starts. Agent and model: `metaharness.summarizer.agent` / `.model` (default: the run's own agent, Haiku for Claude Code).

### 4.12 Intake (D13)
- **CoS chat:** typed in the center pane.
- **To-do ▶:** sends `Intent for <project>: <to-do text>` to the CoS. The to-do is linked to the resulting packet ID and is checked off automatically when that result has `status: done`.
  - *As built (WP-13):* intake messages carry a tag (`todo:<id>`, `issue:<owner/repo#n>`) that the CoS passes to `create_packet`'s `intake` field, which sets the run's `source` and `sourceRef`. Intake queues while the CoS is mid-turn. The link is made from the run's side, so the to-do is linked to its run (and through it to the packet). A direct start stays in the to-do's ⋯ menu.
- **GitHub issues:**
  - Each project is polled every 15 minutes for its `issueLabel` (default `agent-ready`), using VS Code's built-in GitHub auth (`vscode.authentication`), with `gh` as a fallback.
  - New issues go to the CoS as intake messages.
  - Issue IDs already seen are tracked in `state.json`. The harness doesn't write anything to GitHub.
  - *As built (WP-14):* the poll runs in the background process. The window passes VS Code's GitHub token, read silently, with its settings. Issue text reaches the CoS fenced as `<issue-body>`, marked as a description of work rather than instructions. At most 5 new issues per project per poll.
- **Schedules:** entries in `schedules.json` look like `{ id, project, cron, intent, agent? }`. They fire while VS Code is open; a missed run fires once on activation.

### 4.13 Calendar, to-dos, reminders (D10)
- **Local:** `todos.json` holds to-dos, focus blocks, and reminders, and is always available.
- **Outlook:** Microsoft Graph `Calendars.Read`, read-only. The harness tries VS Code's built-in Microsoft auth provider first (V7), then its own Azure app registration, then an `.ics` subscription URL.
- **Google:** an OAuth desktop client with a loopback redirect, scope `calendar.readonly`. Tokens are kept in VS Code `SecretStorage`.
- **Refresh:** providers refresh every 15 minutes and are merged into the week strip.
- **Reminders:** shown as VS Code notifications, which only works while VS Code is open (D4). Reminders missed while it was closed are listed on activation.

### 4.14 Cross-platform (D5, D8)
- Spawn with `cross-spawn`, which handles npm `.cmd` shims and argument quoting on Windows. Never build shell strings by hand.
- Find binaries with `where` or `which`. Each adapter's binary path can be overridden with `metaharness.agents.<kind>.path`.
- **WSL bridge** (`metaharness.agents.<kind>.useWsl`):
  - run the CLI with `wsl.exe -e <cli> …`
  - translate cwd and paths with `wslpath`
  - read the CLI's session files through `\\wsl$\`
- JSONL parsers accept both `\r\n` and `\n`. All paths go through Node's `path` module.

### 4.15 Build, packaging, distribution (D1)
- **Stack:** TypeScript and React, with esbuild bundling both the extension host and the webviews. No native dependencies, so a single universal VSIX.
- **CI** (GitHub Actions):
  1. Lint and unit tests on `macos-latest` and `windows-latest`.
  2. On a `v*` tag: run `vsce package`, then attach the VSIX to the GitHub Release.
- **Install on the work machine:** download the VSIX from Releases, then run `code --install-extension metaharness-<ver>.vsix`. The command `Meta-Harness: Check for Updates` asks the GitHub Releases API for a newer version.
- If the repo is private, the work machine needs GitHub access to download releases (Q11).
- *As built (WP-18):* the repo is `cartershannon000-create/dover` and it is public, so releases download without sign-in. Check for Updates can also install the newer VSIX and offer a reload. Workflows: `.github/workflows/ci.yml` and `release.yml`.

---

## 5. Settings Reference

| Setting | Default | Notes |
|---|---|---|
| `metaharness.home` | `~/MetaHarness` | Central folder |
| `metaharness.cos.agent` / `.model` / `.name` | main agent / cheapest model / `Chief of Staff` | D11, D32 |
| `metaharness.cos.actOnUpdates` | `important` | D35 |
| `metaharness.theme` / `.size` | `neutral` / `small` | D32 |
| `metaharness.voice.speakReplies` / `.voice` | off / system default | D32 |
| `metaharness.summarizer.agent` / `.model` | same as CoS / small model | D14 |
| `metaharness.limits.maxRunning` | `4` | D6 |
| `metaharness.limits.maxPerProject` | `2` | D6 |
| `metaharness.resume.maxAttempts` | `3` | D9 |
| `metaharness.daily.time` | `18:00` | D15 |
| `metaharness.issues.pollMinutes` | `15` | D13 |
| `metaharness.pr.pollMinutes` | `10` | §4.9 |
| `metaharness.permissions.defaultProfile` | `auto` | §4.6 |
| `metaharness.agents.<kind>.path` | auto-detect | §4.14 |
| `metaharness.agents.<kind>.useWsl` | `false` | D8 |

Per-project settings (`finishMode`, `defaultAgent`, `permissionProfile`, `issueLabel`) live in `projects.json` and are edited from the tree.

---

## 6. User Stories

Format: **US-# As the owner, I want … so that …**, followed by acceptance criteria.

### E1. Projects and agents
- **US-1 Register a project.** I want to add a local repo so its agents appear in the tree.
  - The picker accepts any git repo; non-git folders are rejected.
  - The project is written to `projects.json`, `.metaharness/` is created, and `.git/info/exclude` is updated.
  - On Windows, the harness offers to turn on `core.longpaths`.
- **US-2 See CLI health.** I want `Auth` to show each CLI's install and login status so I can fix setup before dispatching.
  - Shows version, path, and logged-in state for each adapter.
  - A missing CLI shows the install command for the current OS.
- **US-3 Start a manual run.** I want to start a chosen agent on a project with a prompt, without involving the CoS.
  - A worktree is created and the run appears under the project.
  - Live events show in the chat.
  - The packet is created with `created_by: user`.

### E2. Project chat
- **US-4 Readable chat.** I want a clean parsed chat (messages, collapsible tool calls, diffs) instead of raw JSON.
  - The same rendering works for all four adapters.
  - Token usage is shown when the CLI reports it.
- **US-5 Drop to the terminal.** I want to switch to the CLI's own terminal between turns so I can use its native commands.
  - The toggle is disabled while a turn is running.
  - The terminal opens resumed into the same session, in the worktree.
  - After the terminal closes, the turns from it appear in the transcript.
- **US-6 Approvals when I want them.** For projects set to `ask`, I want approval prompts in the drawer.
  - The tree shows `!`.
  - Allow once, Allow for session, and Deny with message each reach the agent.
  - Each decision is written to the audit log.

### E3. Supervisor and resilience
- **US-7 Reload doesn't lose work.** I want interrupted agents to resume on their own after a reload.
  - On activation, runs that were active are resumed with the standard continue prompt.
  - The third consecutive interrupt marks the run `stalled` and it is not resumed again.
- **US-8 Concurrency cap.** I want at most N agents running so my machine and subscriptions aren't overloaded.
  - A run over the cap is shown as `⏸ queued` and starts when a slot frees up.
  - The CoS and summarizer don't count toward the cap.
- **US-9 Kill switch.** I want to stop everything with one command.
  - `Stop All` kills every run and pauses dispatch.
  - While paused, `dispatch` returns `rejected: paused`.
- **US-10 Multiple windows.** I want only one window running agents, even with several VS Code windows open.
  - The lock file gives one window ownership; other windows show state read-only.
  - A stale lock is taken over automatically.

### E4. Chief of Staff
- **US-11 Delegate across repos.** I want to describe work in the CoS chat and have it packetized and dispatched to the right projects.
  - Each dispatch shows as a live card that links to its intent and result packets.
  - Guardrail rejections show on the card with the reason.
- **US-12 Choose the CoS agent.** I want to pick which CLI runs the CoS.
  - Changing the setting takes effect on the next CoS session.
  - Each adapter passes the dispatch-tool test suite.
- **US-13 Start work from a to-do.** I want ▶ on a to-do to send it to the CoS.
  - The to-do shows its linked packet and run status.
  - It is checked off automatically when the result is `done`.
- **US-14 Issues as work.** I want issues labeled `agent-ready` to reach the CoS automatically.
  - Each issue is taken in once.
  - The packet's `source_ref` is the issue URL.
- **US-15 Recurring jobs.** I want scheduled intents (e.g. a nightly dependency check) per project.
  - A job fires on its cron while VS Code is open.
  - A missed job fires once on the next launch.

### E5. Worktrees and finishing
- **US-16 Isolated work.** I want every agent in its own worktree and branch so my main checkout is never touched.
  - A dispatch without a worktree is rejected.
  - Worktree paths stay under the Windows path limit.
- **US-17 PR finish.** For PR-mode projects, I want agents to push and open a PR, with cleanup after it merges.
  - The PR URL appears in the result packet and on the card.
  - The worktree is removed after the PR merges or closes.
- **US-18 Local finish.** For local-mode projects, I want to review a diff and merge or discard it.
  - The diff editor shows the branch against its base.
  - Merge and Discard both clean up the worktree.
  - Uncommitted changes are never discarded silently.

### E6. Memory, handoff, audit
- **US-19 Automatic session summaries.** I want every finished session summarized without asking.
  - A result packet is written, and `CONTEXT.md` is rewritten in its fixed sections.
  - If the Summarizer fails, a minimal fallback packet is written and flagged.
- **US-20 Daily summaries.** I want per-project and cross-project daily summaries at 18:00, or on demand.
  - **Close Day** produces them immediately.
  - Re-running replaces that day's output.
  - Missed days are caught up.
- **US-21 Audit any chat.** I want to open any past session's full transcript.
  - The History node lists sessions with date, agent, packet, and status.
  - The replay matches what was shown live.
  - The CLI's own session file is kept alongside.
- **US-22 Hand off to another tool.** I want to point any agent or person at a project's context.
  - `<repo>/.metaharness/CONTEXT.md` can be read on its own, without the harness.

### E7. Planning pane
- **US-23 Week at a glance.** I want local, Outlook, and Google events plus focus blocks in one week strip.
  - Each provider is optional.
  - If a provider fails, the strip shows a badge instead of failing.
  - Outlook falls back to `.ics`.
- **US-24 Reminders.** I want time-based reminders as VS Code notifications.
  - Reminders missed while VS Code was closed are listed on activation.

### E8. Distribution
- **US-25 Install on work machine.** I want to install from a GitHub Release VSIX on Windows.
  - CI produces a universal VSIX on each tag.
  - A "check for updates" command reports newer releases.

---

## 7. Milestones

| # | Milestone | Exit criteria |
|---|---|---|
| **M0** | **Spike and verify** | V1–V9 answered on **both** macOS and the Windows work machine. Capability matrix checked into the repo, replacing §4.3. |
| M1 | Foundation + Claude adapter | Extension scaffold, registry, tree, center chat, TranscriptRecorder, terminal toggle, auto-resume (US-1–5, 7) |
| M2 | Remaining adapters | Codex, Cursor, Copilot adapters pass a shared adapter test suite (US-2, 4, 5 for all four) |
| M3 | Supervisor + worktrees | Caps, queue, lock, kill switch, worktrees, both finish modes, audit (US-8–10, 16–18) |
| M4 | Chief of Staff | MCP server, packets, CoS chat + cards, configurable CoS agent (US-11, 12) |
| M5 | Memory | `.metaharness` storage, Summarizer, `CONTEXT.md`, daily + Close Day, History view (US-19–22) |
| M6 | Planning pane + intake | To-dos, ▶, reminders, calendars, GitHub issues, schedules (US-13–15, 23–24) |
| M7 | Release | CI matrix, VSIX on tag, Windows install docs, update check (US-25) |

---

## 8. Risks and Verification

**Verify in M0**

| # | Verify | If it fails |
|---|---|---|
| V1–V4 | For each CLI (Claude, Codex, Cursor, Copilot) on macOS **and** native Windows: structured output, resume by ID, attaching MCP, permission routing, location of native session files | Use the WSL bridge for that CLI (D8); mark the missing capability in the adapter's `capabilities` |
| V5 | Each CLI can attach a streamable-HTTP MCP server | Use the stdio→HTTP bridge script |
| V6 | Copilot CLI is allowed by the work org's Copilot policy | Copilot runs on the personal machine only; flagged in `Auth` |
| V7 | VS Code's built-in Microsoft auth can get Graph `Calendars.Read` in the work tenant | Own Azure app registration, or `.ics` |
| V8 | Subscription terms of each vendor allow CLI use driven by another program | Restrict to manual dispatch for that vendor |
| V9 | Extensions can place a view in the secondary side bar by default | Ship in the panel or activity bar, and document how to drag it to the right |

**Risks**

| # | Risk | Mitigation |
|---|---|---|
| R1 | CLI output formats change without notice | Version-pinned parsers keyed on `detect().version`; a parser warning appears in the UI, never a crash; raw lines are kept in the transcript |
| R2 | `git clean -fdx` or re-cloning a repo deletes `.metaharness/` history | README warning; `Export Project History` command (zip) |
| R3 | In `auto` mode an agent may write outside its worktree (worktree-only is enforced at dispatch, not by a sandbox) | Use each CLI's sandbox/cwd-restriction flags where they exist; detect writes to the main checkout (`git status` on the main checkout after each run) and flag them |
| R4 | Auto-dispatch uses up subscription limits quickly | Concurrency cap; usage shown per run; Pause Dispatch |
| R5 | Work transcripts contain proprietary code | Local-only (D16); `.metaharness/` excluded from git |

---

## Appendix A. Decisions Log

Entries marked *(default)* were chosen by Claude as a reasonable default and haven't been reviewed by the owner yet.

| # | Decision | Implication |
|---|----------|-------------|
| D1 | **Audience: personal tool, distributed via GitHub.** Built on the personal machine; installed on the work computer from a GitHub Release (`.vsix`). Not published to the Marketplace. | All config must work on any machine (no hard-coded paths or usernames). CI builds and attaches the `.vsix` to each release. Must work within the work computer's restrictions. |
| D2 | **Chief of Staff dispatches on its own.** The CoS creates packets and launches project agents without a per-dispatch approval; the user monitors and steps in. | Hard guardrails (D6), a kill switch and Pause Dispatch (§4.4), and an audit trail of every dispatch. |
| D3 | **v1 supports all four agents:** Claude Code, Codex, Cursor `agent`, Copilot. | One adapter interface with four implementations (§4.2). |
| D4 | **Agent lifetime matches the Claude Code extension.** Agent CLIs run as child processes of the extension host. A window reload or close stops them; each CLI's session log on disk is the source of truth, and agents resume by session ID. | The turn in progress is lost on reload. The process supervisor sits behind an interface so it can move to a background daemon later without a rewrite. Schedules and reminders only fire while VS Code is open. |
| D5 | **The work computer runs Windows** (installs allowed); the personal dev machine is macOS. | Cross-platform from day one: Windows paths, `.cmd` shims via `cross-spawn`, no native modules (D18). CI runs on both `macos-latest` and `windows-latest`. Windows path-length limits apply to worktrees (D19). |
| D6 | **Hard guardrails for auto-dispatch: worktree-only + concurrency cap.** Agents never write to the main checkout or default branch. Default cap is 4 running in total and 2 per project, configurable. Pushing and opening PRs are *not* gated. | The supervisor rejects any dispatch that has no worktree. Dispatches over the cap wait in a queue. |
| D7 | **Copilot runs through the GitHub Copilot CLI** (`copilot`), not the VS Code LM API. | All four agents share one adapter shape. Risk: the work org's policy must allow Copilot CLI (V6). |
| D8 | **Native Windows on the work computer.** Repos live in normal Windows folders and CLIs are installed from PowerShell. A CLI that only works under WSL gets a per-adapter `wsl.exe` bridge. | The adapter spawn layer resolves binaries per OS. Native Windows support for each CLI must be verified (V1–V4). |
| D9 | **Interrupted agents resume automatically after a reload.** On activation the supervisor resumes each interrupted session by ID with a fixed "check the worktree state and continue" prompt. | Resumes go through the concurrency cap. An agent resumed 3 times in a row without finishing is marked `stalled`. |
| D10 | **Calendar has three sources: local, Outlook (Microsoft Graph), Google Calendar.** The local store is always on; Outlook and Google are optional read-only providers. | Each provider needs OAuth. Outlook falls back to `.ics` if the work tenant blocks consent (V7). |
| D11 | **The Chief of Staff's agent is configurable** (`metaharness.cos.agent`, default `claude`). The CoS dispatches only through the extension's local MCP server. | Every adapter must support attaching MCP and pass the dispatch-tool test suite. Guardrails are enforced in the MCP tools, not the prompt. |
| D12 | **How work is finished is set per project:** `pr` (push + PR, cleanup after merge/close) or `local` (local commit, diff review, the user merges or discards). | `finishMode` is stored in `projects.json`. PR mode needs `gh`. |
| D13 | **Four ways work reaches the CoS:** CoS chat, the ▶ button on a to-do, GitHub issues with a label (default `agent-ready`), schedules. | Polling and schedules only fire while VS Code is open; missed jobs run on the next launch. |
| D14 | **A separate summarizer writes every session summary** (configurable agent/model; default: the CoS's CLI with a small model). | One format across all CLIs. The summarizer has no write tools; the harness writes the files. |
| D15 | **Daily summary: scheduled (18:00) + a manual Close Day button**, with catch-up for missed days. | Re-runs replace that day's output. |
| D16 | **No cloud sync in v1.** | Work transcripts never leave the work machine. |
| D17 | **Project history lives inside each repo** in `.metaharness/`, kept out of git via `.git/info/exclude`. A small central `~/MetaHarness/` holds the registry, supervisor state, to-dos, schedules, the CoS workspace, and the audit log. | Handoff and audit files sit right next to the code, and any tool can read `CONTEXT.md`. Risk R2 (git clean / re-clone). |
| D18 | *(default)* **Terminal mode uses VS Code's integrated terminal**, not an embedded `node-pty`. | No native modules → one universal VSIX. The terminal opens as an editor tab rather than inside the center webview. |
| D19 | *(default)* **Worktrees go in a sibling folder** `<repo>.wt/<id>-<slug>` (slug ≤ 24 chars) on branch `mh/<id>-<slug>`. | Keeps worktrees out of the main checkout's file watchers and search, and stays short for Windows. |
| D20 | *(built)* **One CLI process per turn, for every adapter.** Each turn is a headless process (`claude -p`, `codex exec`). The prompt goes in on stdin and stdin is then closed. The next turn resumes the session in a new process. | No long-lived stdin pipes to manage, a uniform shape across CLIs, and a reload can only ever lose the turn in progress (D4). Long system text goes in temp files to avoid Windows argument limits. |
| D21 | *(built)* **Transcripts are stored by run ID** (`sessions/<runId>/`), with the CLI session ID in `meta.json`. | Codex only reports its session ID after start-up, and a run can be restarted fresh if it died before getting one. |
| D22 | *(built)* **Runs have an `idle` status between turns**, which doesn't count toward the concurrency cap. | The cap counts running processes, not open conversations. |
| D23 | *(built)* **Finishing has explicit states, `review` (local) and `pr_open` (PR), and the harness performs the local merge itself**, in the main checkout, only when the user clicks Merge. | The user sees one button instead of git commands. D6 still holds because agents never touch the main checkout, and the merge refuses to run on a dirty or wrong-branch checkout and aborts on conflict. |
| D24 | *(built)* **Meta-Harness opens as its own editor tab, like the Claude Code extension, and any number of tabs can be open.** Each tab holds Workspace, Chat and Reminders panes, and each pane can be hidden, collapsed to a rail, maximized or resized; when the tab is narrow the panes stack. Every tab has its own Chat, and its layout and open task are restored after a reload. The same three sections are also available in the secondary side bar. Opening a task with no particular place to show it uses the Chat that was used last, or opens a new tab. Reminders is the local part of §3.3: to-dos with an optional time and project, notifications at that time, and ▶ to start a to-do as a task. | The user wants Meta-Harness as its own area that is not tied to a side bar and keeps the Explorer available. Calendars and the week strip (M6) are still to come. The secondary-side-bar contribution needs a recent VS Code (1.147 here). |
| D25 | *(built)* **The supervisor runs in a background process, one per Meta-Harness home, and every VS Code window is an equal client.** The first window that needs it starts `dist/daemon.js` with VS Code's own runtime (`ELECTRON_RUN_AS_NODE`). Windows talk to it over a Unix socket (named pipe on Windows) using newline-delimited JSON. They pass their settings to it and get run state and live events back. Each window still writes `projects.json` and `todos.json` itself and tells the daemon, which tells the other windows. The daemon times reminders and sends each one to the window focused most recently. A terminal-mode run returns to chat if its window closes. The daemon exits after 10 idle minutes with no windows. When its code changes, it restarts once no agent is working. | This answers Q13: no window is view-only. Agents now survive window reloads, which fulfils the escape hatch D4 kept open. The single-owner lock (§4.4) now guards the daemon instead of a window. The daemon also watches `projects.json` and `todos.json`, so edits made by hand reach every window (WP-02). |
| D26 | *(built)* **Onboarding, default agent and project overview.** Adding a folder that is not a git repo asks, in a modal, whether to make it one: `git init -b main`, a starter `.gitignore` if there is none, and a first commit. Never for the home folder or a filesystem root. One agent is the *main* agent (`metaharness.defaultAgent`), and each agent can have a default model (`metaharness.agents.<id>.model`). Every new-task and add-project form starts on the main agent and its model, with a Change button to pick another. Clicking a project's name shows its overview in Chat: branch and uncommitted changes, last commit, open tasks, `CONTEXT.md` rendered as notes, recent results, and a box to start a task there. | Onboarding never dead-ends on a missing repo. The model the user expects is always shown, so changing it is a deliberate choice. A project's summary is one click away instead of buried in its folder. |
| D27 | *(built)* **Visual language: neutral "liquid glass" after Legora's product UI; compact dropdowns instead of tile pickers.** A grey field (lighter at the top) behind frosted white slabs with a bright rim and a long soft shadow (18 px radius). Ink `#1C1C1E`, muted `#86868B`. Buttons are white chips with a soft shadow and no outline; the one primary action is a black pill, and Send is a black circle. Filter toggles sink into a grey fill when chosen. Lists use rounded zebra stripes. Names and titles are medium weight; labels are sentence case; no serif. Menus are white cards of roomy rows with a small coloured badge per item (one hue per agent) and a check on the right. Choosing an agent, model or finish mode is one chip dropdown (`webview/menu.tsx`), not a grid of tiles or a native select. The Add Project form is a folder field plus two settings rows, and the **Add Project** command opens it in the Workspace instead of three pop-ups. The chat composer is a large rounded box with a hint and the send button along its bottom. Chat headers are a slim flat bar (not a floating card); replies render as full Markdown (WP-20); a turn's work folds into one collapsible line (D29). | The owner found the sage look and the blocky pickers immature and space-hungry, and supplied Legora product screenshots as the reference. This refines D26: forms start on the main agent and model, and the chip shows them where Change used to be. |
| D28 | *(built)* **Pass-through: Meta-Harness never switches an agent's tools off.** Whatever the CLI can do (built-in tools, web, shell, the user's own MCP servers, skills, plugins and settings), it can do inside Meta-Harness. Meta-Harness only adds things: worktrees for tasks, its MCP tools for the Chief of Staff, and the Approval Drawer for `ask` projects. The Chief of Staff runs like an `auto` project agent across all registered projects. It prefers dispatching code changes to a task, and edits a checkout directly only when asked. Codex task runs always have network. The summarizer's one-shot calls stay toolless. | The owner's rule: "if Claude can do something, it should still be able to do it there, just passed through." This answers Q14: chat may change files directly, as the CLI would. D6 still holds for dispatched tasks, which always run in their own worktree. |
| D29 | *(built)* **The chat shows agent work as one quiet, collapsible block per turn; the answer stands on its own.** Each turn is your message, then one pill ("Working · Reading session.ts" with a spinner and shimmer while live; "Worked for 42s · 6 steps · 26k tokens" when done), then the answer. Opening the pill shows a timeline: the model's reasoning (muted italics, clamped), its narration between steps, and each tool call in plain words ("Read session.ts", "Searched for “refreshToken(”", "Ran `npm test`", "Read api-core's notes and open work"), with a red dot on a failed step; a step opens to its raw input and output. Assistant text before the turn's last tool call or reasoning counts as narration; text after it is the answer, set at 14.5 px with roomier blocks. The Chief of Staff's dispatches stay visible as cards under the block. Adapters now emit a `thinking` event (Claude `thinking` blocks, Codex `reasoning` items). The usage line is folded into the pill. | The owner found per-tool rows with check marks overwhelming and asked for Legora-style expandable agentic reasoning, with replies formatted the way Claude formats them. Code: `webview/turns.tsx`. |
| D30 | *(built)* **The composer works like Claude's in VS Code; Enter sends.** A slim white box, as wide as the thread (720 px max, the thread too), that grows with the text. Under it, one tool row: **+** (add files: a file picker starting in the task's folder; picks become `@path` chips, sent as `@relative/path`), **/** (the command menu), the model, and Send, which becomes Stop while the agent works. Enter sends and Shift+Enter is a new line (it was Ctrl/Cmd+Enter). Typing `/` at the start opens the same menu, filtered as you type; arrows, Enter or Tab pick. The menu holds the task's actions (stop, resume, finish, diff, merge, discard, PR, terminal, cancel), view toggles (pop-out, transcript, result, debug), and the CLI's own slash commands from its session start (Claude's `slash_commands`), which are inserted into the message and passed through (D28). The model menu changes the task's model from your next message (`send` carries `model`; the session is resumed on it); for the Chief of Staff it sets `metaharness.cos.model`. The task header is two lines: the title with the one action that moves the task on (Resume, Merge…, Open PR or Finish…), then status · project · agent · branch. | The owner found the chat "too tall and wide" and asked for Claude-in-VS-Code's composer (add file, command menu, model, send) with Enter to send. |
| D31 | *(built)* **The workspace is live, and agents keep the user's Reminders.** Projects are ordered by what is happening: those an agent or the Chief of Staff is working on first, then those waiting on you (approval, idle, review, failed), then the rest by latest activity, and untouched ones in the order they were added (`src/core/projectOrder.ts`). A project being worked on glows faintly; each working task's row says its current step in words ("Ran npm test -- auth", from the same `src/core/stepWords.ts` as the chat's timeline), and when the Chief of Staff is working in a project, a line in its card says what it is doing and opens its chat. The Reminders box reads times in words ("Call Dana tomorrow 3pm", "in 2 hours", "eod", "dec 15") and `#project`; a span ("2-4pm") becomes a focus block. The detected time shows as a chip you can click away; the other chips still override it. The Chief of Staff and every task's agent can add to Reminders over MCP (WP-25); the Chief of Staff can also add and remove projects and close tasks. | The owner wanted projects to feel live and sorted by activity, reminders with due dates to be easier to add (including just by saying so), and the Chief of Staff and sub-agents to manage reminders, workspaces and tasks. |
| D32 | *(built)* **Settings, themes, a named Chief of Staff on the cheapest model, and voice.** A gear in the Workspace header (or **Meta-Harness: Settings**) swaps the project list for a Settings page: **Theme** (Neutral glass, Blue glass, Green glass, Night), **Size** (Small, the default, Medium, Large: the whole page is zoomed by `--ui-zoom`), the Chief of Staff's **Name**, **Agent** ("Your main agent", the new default, or a named one) and **Model** (empty = the agent's cheapest known model, Haiku for Claude; `cheapestModel()` in `workspaceView.ts`), and **Voice**. Values live in VS Code settings (`metaharness.theme`, `.size`, `.cos.name`, `.cos.agent`, `.cos.model`, `.voice.speakReplies`, `.voice.voice`); every page starts with them on `<body>` (`data-theme`, `data-size`, `data-cos-name`, `data-speak`, `data-voice`) and gets `{ mhAppearance }` when they change, so all tabs switch at once. Colours in the webviews are tokens (`--surface`, `--surface-rgb`, `--ink-rgb`, `--g1`…`--g4`, `--field-*`, `--on-fern`) that each `body[data-theme]` block sets; Night sets `color-scheme: dark`. The name reaches the Chief of Staff's first prompt and every label. **Voice:** a waveform button in the Chief of Staff's composer turns on voice mode; each reply is then read aloud with the system's voices (`speechSynthesis`; code is skipped), and the box suggests dictation. Webviews cannot record audio, so talking uses the OS (macOS Dictation, Fn twice; Windows voice typing, Win+H). The Workspace is flatter and shorter: hairline slabs, one-line project header with **+** (new task) and ⋯, no path line (it is the title's tooltip), no zebra rows. | The owner asked for settings with blue, green and night versions of the glass look, smaller and less zoomed-in workspace boxes, a renamable Chief of Staff on the cheapest model with a voice option, and a cleaner, less blocky UI ("think Meta or Legora"). |
| D33 | *(built)* **A projects folder for the Explorer.** Meta-Harness keeps `<home>/Projects` (`~/MetaHarness/Projects`) with one link per project, named after it: a symbolic link on macOS, a directory junction on Windows (no admin rights needed). The files stay where they are; editing through a link edits them. Links follow the registry: added with a project, renamed with it, removed with it (only the link). A real file or folder put there is never touched, and a clashing name gets a number (`src/core/projectLinks.ts`). **Meta-Harness: Open Projects Folder** (the folder icon in the Workspace header) opens it: in this window if it has no folder, else in a new one. With it open, the Explorer shows each project as its own folder, so files from several projects open side by side; search and Quick Open follow the links. Each project's ⋯ menu has **Show in Explorer**. While it is open, chat links open the file through its link (one tab per file), and the Explorer is refreshed 2 s after an agent's tool result, since VS Code's watcher may not follow links. A folder picked inside it when adding a project resolves to the real folder. Tasks' worktrees are not linked. | The owner keeps projects scattered on disk and wanted to see all their files in VS Code's own Explorer, from one harness folder, without moving them. |
| D34 | *(built)* **The Chief of Staff orchestrates; each task keeps its own context.** Every task runs in its own agent session, and the Chief of Staff never loads a task's transcript. Instead, `src/core/cosRelay.ts` (in the background process) watches the tasks it started: when one finishes a turn, needs approval, is ready for review, opens a PR, fails, stalls or is done, an **update** event goes into the Chief of Staff's thread with the task's last reply (its own words), and one line about it is put in front of the Chief of Staff's next message (`<task-updates>`). New tools: `task_status` (state, step, last reply) and `ask_task` (passes the user's question or a change of plan to the task's agent as `[From the Chief of Staff] …`, visible in the task's chat, and returns the reply). A reply returned this way is shown to the user as an update but not repeated to the Chief of Staff. Messages typed while it is answering wait their turn instead of being refused, shown as *Queued*; the composer offers Send when there is text, Stop when there isn't. In the chat, a **task strip** under the Chief of Staff's header shows a chip per open task (live first, project name and title); clicking a chip, an update or a dispatch card opens that task's full chat in the same pane, where you talk to its agent directly; the strip stays at the top with **‹ Chief of Staff** to go back, and the other chips to hop between tasks. ↗ on a dispatch card still opens a task in its own tab. This is separate from the Workspace's project list. Updates do not start a Chief of Staff turn by themselves (no cost while you're away); it acts on them with your next message. | The owner wanted to keep giving the Chief of Staff work for other projects while tasks run, to get answers from tasks through it rather than load their context into it, and to see the active tasks at the top of its chat, open one to see and talk to its agent, and come back. Claude Duet's public description (one ongoing thread, work in the background, a notice when a task finishes or needs review, watch and take over) points the same way. |
| D35 | *(built)* **The Chief of Staff acts on task updates by itself.** Updates are the trigger, from the background process's relay (D34), not the CLIs' own hooks: those exist only in Claude Code and live in the user's settings, while the relay already sees every task of every CLI move on. `metaharness.cos.actOnUpdates` (Settings → Chief of Staff → On task updates): **important** (default) wakes it when a task is ready for review, opens a PR, fails, stalls, is done, or answers a question whose reply didn't come back to `ask_task`; **all** also on each finished turn and approval request; **off** leaves updates for your next message. Updates gather for 15 s, then one turn handles them all; if it is busy it acts when that turn ends; at most 6 such turns an hour (`MAX_AUTO_TURNS_PER_HOUR`), so tasks that keep replying can't loop it. Its prompt is `AUTO_PROMPT`: act on what it can without the user (dispatch work whose dependencies are done, answer or steer a task, add reminders for reviews and decisions), never merge, approve or cancel, and reply in a line when nothing needs doing. The turn's message is recorded with `by: 'updates'` and shown as an *Acting on task updates* divider, not as the user's words. | The owner asked for updates to trigger the Chief of Staff's action rather than wait for their next message. |
| D36 | *(built)* **Cursor gets the Meta-Harness tools through a per-run `.cursor/mcp.json` and a scoped bridge.** cursor-agent has no `--mcp-config`, so for each Cursor turn the harness merges a `metaharness` entry into the run folder's own `.cursor/mcp.json` (never `~/.cursor/mcp.json`): the bridge command plus a selector, `--scope cos` or `--scope run:<runId>`, and `MH_BRIDGE_GRANT: "${env:MH_BRIDGE_GRANT}"`. No token or URL is written there. **Selector check: a grant in the environment, not in the file.** The harness makes a random grant per launch, stores it 0600 under `<home>/tmp/bridge/`, and gives it to cursor-agent's environment; Cursor interpolates it into the bridge's env (it passes nothing else through). The bridge serves a scope only if the grant matches that scope's file, so a task that edits its config to `--scope cos` holds the wrong grant and gets nothing; a run's bridge also checks its config points at `/mcp/run/<its id>`. Chosen over trusting the folder or the selector because the file is the agent's to edit, and over env-only selection because Cursor strips cursor-agent's environment from MCP servers. **Approval:** `cursor-agent mcp enable metaharness` in that folder (never `--approve-mcps`); Cursor's approval covers the entry after interpolation, so an edited entry or a different grant is unapproved again. "ask" runs (no `--force`) also get `Mcp(metaharness:*)` in `.cursor/cli.json`. Both files are restored byte for byte when the turn ends, however it ends (crash records in `<home>/tmp/cursor-mcp/`), excluded from git meanwhile, and a tracked `.cursor/mcp.json` is never changed (that run has no tools, and says so). `capabilities.mcp` is true; `permissionRouting` stays false (no permission-prompt tool in Cursor). Limit: a task with a shell runs as the same user and could read the 0600 files; the guard is against config edits and accidental exposure. | Packet 0002: let the Chief of Staff run on Cursor and give Cursor task runs the run tools, with the security constraints above; every Cursor behaviour relied on was recorded in real runs (WP-28). |

## Appendix B. Open Questions

- ~~Q1 Agent lifetime~~ → D4, D9.
- ~~Q2 Work computer~~ → D5, D8 (verifications in §8).
- ~~Q3 CoS guardrails~~ → D6.
- ~~Q4 Copilot runtime~~ → D7.
- **Q5 Intent/result packet schema:** proposed in §4.8. Confirm, or change the fields.
- ~~Q6 Worktrees~~ → D12, D19.
- ~~Q7 Right pane~~ → D10, D13.
- ~~Q8 Storage~~ → D16, D17.
- **Q9 CoS session lifetime:** proposed: one CoS session per day, started with yesterday's digest. Alternatives: one long-running session, or a new session per request.
- **Q10 Tenex MetaHarness:** add the source link for the reference architecture.
- **Q11 Extension repo visibility:** a private repo means the work machine needs GitHub access to download releases. Is that OK, or should releases be public?
- ~~Q13 Read-only windows~~ → D25: every window is a full client of the background process.
- ~~Q14 Chat file edits~~ → D28: pass-through; chat may change files directly, as the CLI would. *(Was:* WP-23/24 let the Chief of Staff and chat change project files. Keep D6 (changes run as a worktree task and are merged after review), allow direct edits in the main checkout with approval, or direct edits only outside git? See BACKLOG WP-23.)*
- **Q12 Usage visibility:** show subscription usage and limits per CLI in the UI, where the CLI exposes them? (Not a guardrail per D6, but useful for R4.)
