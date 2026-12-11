# Backlog

These are the remaining work for Meta-Harness, split into work packages that each fit one agent task. Each package starts from a to-do in the Meta-Harness Reminders pane (▶), runs in its own worktree, and is merged after review. Packages are listed roughly in build order. A package's **Needs** line names the packages that have to land first.

**Status values:**
- **Ready:** can start now.
- **Blocked (owner):** needs something only the owner can do, such as an install, a login or a decision.
- **Done:** built. Leave the section in place and add a one-line "As built" note.

Every package also has to meet the house rules in `AGENTS.md`:
- `npm run typecheck`, `npm test` and `npm run build` pass.
- New core logic has unit tests.
- When the package is done, the README Status table and `docs/spec.md` are updated.

---

## WP-01 Preview harness for the panes · Done

**Why:** agents (and the owner) need to see UI changes without launching VS Code.

**Build:**
- `npm run preview` renders each page to PNG with mock data, using headless Chrome (find it on macOS and Windows, or honour `CHROME_PATH`).
- Pages to cover: the Meta-Harness tab (`dist/app.js`) at 1400, 900 and 520 px wide; the side-bar Workspace, Chat and Reminders at 340 px; and the empty states.
- Mock data lives in `scripts/preview/fixtures.ts`, typed against the real message types (`ToWorkspace`, `ToWebview`, `ToReminders`), so it breaks when the protocol changes.
- A mock `acquireVsCodeApi` answers `ready` on each channel.
- Output goes to `preview-out/` (gitignored).

**Done when:** one command writes the PNGs; a fixture with a type error fails `npm run typecheck`; and the README gains a short "Preview the UI" section.

**As built:** `scripts/preview/{fixtures.ts,mock.ts,run.mjs}`. Each page renders inside an iframe of the exact size, because headless Chrome won't make a window narrower than about 500 px. Arguments filter by name. The first run caught side panes overflowing a 900 px tab (fixed: they now shrink to 220 px before Chat does).

## WP-02 Pick up registry and state changes from other windows · Done

**Why:** `projects.json` and `state.json` are only read at activation or on Refresh. A read-only window, or an edit by hand, goes stale.

**Build:**
- Watch both files (debounced `fs.watch`, with polling as a fallback on network drives).
- Reload when the file's mtime changes and the write wasn't our own (the same pattern as `TodoStore.reloadIfChanged`).
- Push the new state to every page.

**Done when:** unit tests show that a write by another `ProjectRegistry` instance is picked up, and that our own writes don't cause a reload loop.

**As built:** the daemon (D25) already relays changes between windows. This adds the rest: `watchFile` in `src/core/fsutil.ts` (debounced folder watch plus a 5 s poll) runs in the daemon for `projects.json` and `todos.json`, and announces real changes to every window. Both stores compare an mtime+size stamp, so announced and own writes don't echo. A file that doesn't parse mid-edit is ignored instead of read as empty. Windows also re-check both files every 30 s in case they lose the daemon. `state.json` is the daemon's alone now, so it isn't watched. Tests: `test/watch.test.ts`.

## WP-03 Codex adapter: verify item events (M2) · Blocked (owner): Codex sign-in expired; run `codex logout` then `codex login`

**Why:** the Codex adapter was written from the documentation. Its event parsing hasn't been checked against real `codex exec --json` output (README, M0 matrix).

**Build:**
- Record real `codex exec --json` output to fixtures under `test/fixtures/codex/`: a turn with a shell call, a file edit, an error, and a resumed session.
- Make the parser emit the same `HarnessEvent`s that the Claude adapter does for equivalent actions.
- Check that resuming by session id works.

**Done when:** fixture-driven parser tests pass; the capability matrix in `docs/m0-capability-matrix.md` is updated; and a real Codex task runs to idle from the Meta-Harness tab (note the result in your final message).

## WP-04 Shared adapter contract tests (M2) · Done

**Build:**
- One test suite that any adapter runs against its recorded fixtures.
- It covers: `session` before `turn_end`; every `tool_call` paired with a `tool_result`; usage reported; error turns marked; and resume arguments built correctly.
- Wire Claude and Codex into it.

**Done when:** adding an adapter means adding fixtures plus one line in the suite.

**As built:** `test/adapterContract.test.ts`. Each adapter is one entry: its parser, the fixtures of normal turns and error turns, and the adapter itself.
- **Every turn:** a session event comes before `turn_end`; `turn_end` comes last, once; every `tool_call` has a later `tool_result` and the other way round.
- **Normal turns:** usage is reported, and the turn ends `done` with no error.
- **Error turns:** an error message appears and the turn ends `error`.
- **All lines:** lines the parser doesn't know stay `raw`.
- **Resume:** it passes the session id, keeps the cwd, and sends the prompt on stdin.

To check arguments without starting a CLI, the adapters now expose `startSpec` and `resumeSpec`. New fixture: `claude-model-error.jsonl`, a real Claude error turn (unknown model), with the init line cut down to the fields the parser reads. Codex is wired in with its recorded error turn. Its tool turns get added when WP-03 can record them: on 2026-12-08, `codex exec` still failed with "refresh token was already used", even though `codex login status` said it was signed in.

## WP-05 Cursor Agent adapter (M2) · Done

**Build:** verify Cursor Agent the same way as WP-03 (`cursor-agent -p --output-format stream-json`), then implement the adapter and add it to the contract suite. Flip `verified` only once real runs pass.

**As built:** `src/adapters/cursor.ts`, verified against cursor-agent 2026.12.10 on macOS. Launch: `cursor-agent -p --output-format stream-json --trust [--force] [--model m] [--add-dir <git dir>]`, with the prompt on stdin. `--trust` is always passed, so a new worktree doesn't stop on Workspace Trust. Resume adds `--resume <id>`; terminal mode is `cursor-agent --resume <id>`. Findings:
- Stream: `system/init` → `user` (the prompt echoed) → `thinking` deltas (each block ends with `completed`) → `tool_call` `started`/`completed` (payload `{readToolCall|shellToolCall|editToolCall: {args, result}}`) → `assistant{text}` → `result{usage}`. Tool results are `success`, `failure` (shell exit ≠ 0), `error{errorMessage}` (e.g. a missing file) or `rejected`.
- When the connection drops, Cursor sends `connection`/`retry` events and replays the step, so a call_id can start and complete twice. The parser reports each one once.
- A bad `--model` and a signed-out CLI stream nothing. They print to stderr and exit 1, so `runProcess` reports them; the adapter adds a "run `cursor-agent login`" hint. An unknown `--resume` id isn't an error: Cursor starts a new chat under that id.
- `cursor-agent status` exits 0 signed in or out, so `detect()` reads `status --format json` → `isAuthenticated`.
- Permissions: "auto" adds `--force`. "ask" leaves it off, and Cursor then rejects every shell command without asking; file edits still go through. So `permissionRouting` is false.
- Cursor has no flag for an MCP config file, so `mcp` was false and the Chief of Staff refused to run on Cursor. *Since WP-28:* Cursor runs get the tools through a per-run `.cursor/mcp.json` and the stdio bridge, `mcp` is true, and the Chief of Staff runs on Cursor. There's no system-prompt flag either, so the handoff is prepended to the first prompt (as for Codex). The summarizer uses `--mode ask` (read-only), not "no tools".
- Native transcript: `~/.cursor/projects/<cwd slug>/agent-transcripts/<id>/<id>.jsonl`. The slug isn't documented, so the adapter searches for it.

Fixtures: `cursor-turn1.jsonl` (read, edit and shell calls, with a reconnect), `cursor-resume.jsonl` (resumed via stdin, with a missing file and a failing command), `cursor-shell-rejected.jsonl` (no `--force`), and `cursor-model-error.capture.json` / `cursor-logged-out.capture.json` (stdout, stderr and exit code, replayed through `runProcess` by the contract suite). `MH_SMOKE=1 npx vitest run test/smoke.cursor.test.ts` passed: worktree → commit on the branch → resume → native copy → merge, in 29 s. Not verified: MCP, permission routing, multi-turn stdin, `--approve-mcps`, Windows.

## WP-06 GitHub Copilot CLI adapter (M2) · Blocked (owner): `npm i -g @github/copilot` and sign in

**Build:** the same as WP-05 for Copilot CLI (D7).

## WP-07 MCP server for the Chief of Staff (M4, part 1) · Done

**Spec:** §4.7, D2, D6, D11.

**Build:**
- A streamable HTTP MCP server on `127.0.0.1:<random port>`, with a bearer token generated each time the extension activates. Only the window that runs agents starts it.
- Tools: `list_projects`, `get_project_status`, `create_packet`, `dispatch`, `cancel`, `read_result`, `list_runs`.
- Guardrails are enforced in the server: the caps, pause, the dependency checks and the worktree-only rule.
- Ship the small stdio→HTTP bridge script for CLIs that only speak stdio.
- Use `@modelcontextprotocol/sdk` if it bundles cleanly with esbuild; otherwise write a minimal JSON-RPC handler.

**Done when:** unit tests call each tool against a Supervisor with fake adapters; a bad token gets a 401; and `dispatch` refuses while paused.

**As built:** `src/daemon/mcp.ts`, a minimal JSON-RPC handler with no SDK. It runs in the background process (D25), not a window, on `127.0.0.1:<random>/mcp`, with a new token each start. The connection goes to `~/MetaHarness/cos/mcp.json` (mode 600, Claude `--mcp-config` format). Packet ids are `<project>/<id>`, because ids count per project. The Supervisor gained `createPacket` and `dispatchPacket` (`createRun` now uses the same path). Over the cap, `dispatch` queues (D6) rather than refusing. It refuses while paused and while a `depends_on` packet isn't done (a done run, or a result packet with status done). Requests with a foreign `Origin` get 403. The stdio bridge is `dist/mcp-bridge.js --config <home>/cos/mcp.json`, which re-reads the config for every message. Tests: `test/mcp.test.ts`.

## WP-08 Chief of Staff chat (M4, part 2) · Done

**Spec:** §3.2 CoS mode, §4.7, US-11, US-12, and Q9 (default: one CoS session per day).

**Build:**
- A **Chief of Staff** entry at the top of Workspace, with its chat in the Chat pane.
- The CoS runs in `~/MetaHarness/cos/` with `AGENTS.md`/`CLAUDE.md` instructions and the MCP server from WP-07 configured.
- Each dispatch shows as a card (packet id, project, agent, live status) that opens that run.
- A `metaharness.cos.agent` setting picks the CLI.

**Done when:** typing "fix X in project A and Y in project B" in the CoS chat produces two packets and two runs, shown as cards that update live.

**As built:** `src/core/cos.ts` (`ChiefOfStaff`) runs in the background process. Its instructions are `cos/AGENTS.md` and `CLAUDE.md`, kept current until the user deletes the marker line. Claude runs with `--tools "" --strict-mcp-config --allowedTools mcp__metaharness`, so it has no file, shell or web access, only the Meta-Harness tools. Codex gets the stdio bridge and a read-only sandbox. Sessions:
- One CLI session per day (Q9). The first message of a day carries the latest `cos/daily/*.md` digest.
- **New conversation** starts over within a day.
- One turn at a time, with **Stop**.

Its runs have `source: chat`. The Chat view (`CosView`) renders tool calls as plain-words steps, and each `dispatch` as a live card that opens the run in its own tab. Assistant messages now render Markdown, tables included. Workspace has a Chief of Staff entry, and the command palette has **Meta-Harness: Chief of Staff**. Verified end to end with the real Claude CLI (Sonnet): one request became `list_projects` → 2× `get_project_status` → 2× `create_packet` → 2× `dispatch`, giving two runs in their own worktrees, in about 18 s. Schedules (WP-15) still start their runs directly: they already carry a full intent, and going through the CoS would add cost and a model in the loop for no gain. Tests: `test/cos.test.ts`.

## WP-09 Summarizer: result packets and CONTEXT.md (M5) · Done

**Spec:** §4.8 result packet, §4.11, US-19, US-22.

**Build:**
- When a run ends (done, failed or cancelled), or a terminal session closes, run the project's agent headless with no write tools.
- Its input is the condensed transcript, the intent packet and the current `CONTEXT.md`.
- It returns the result packet and the new `CONTEXT.md`, and **the harness writes both files**.
- Fallback: if it fails, write a minimal result packet from metadata and flag it for re-summarizing.
- Use a queue so summaries don't compete with work for agent slots.

**Done when:** core tests cover condensing (tool output truncated to 2 KB), parsing the summarizer's output, and the fallback. A finished run in the sandbox gets a result packet, and its project's `CONTEXT.md` changes.

**As built:** `src/core/summarizer.ts`, run by the daemon on the Supervisor's new `ended` event (finish, cancel, failure, terminal closed). The agent runs with `toolless` (Claude `--tools ""`; Codex read-only sandbox) in a scratch folder, and answers between `<<<RESULT>>>`/`<<<CONTEXT>>>` markers; it may downgrade `done` to `partial`. A fallback packet carries `needs_summary: true` and is retried when the daemon next starts. Commits are read from the branch, or from the merge commit once the branch is gone. Settings: `metaharness.summarizer.{enabled,agent,model}` (default: the run's agent; Haiku for Claude). Checked against the real Claude CLI: about 12 s per summary with Haiku.

## WP-10 Daily summaries and Close Day (M5) · Done

**Spec:** §4.11, US-20, D14, D15.

**Build:**
- Daily summaries run at `metaharness.daily.time` (default 18:00), or from a **Close Day** button in Reminders.
- Write a per-project `daily/<date>.md`, then the cross-project `cos/daily/<date>.md`.
- Re-running a day overwrites it (idempotent). Up to 7 missed days are caught up on activation.

**Done when:** tests cover idempotency and catch-up.

**As built:** `src/core/daily.ts` (`DailySummaries`), running in the background process.
- **What it reads:** result packets, grouped by the local day in their `finished` time.
- **What it writes:** for each project with results that day, `.metaharness/daily/<day>.md` (Done / Not finished / Open questions / Tomorrow). Then `cos/daily/<day>.md`, which adds the runs still open, and which the Chief of Staff is primed with the next day.
- **How:** with the same toolless model call as session summaries (`askToolless`; `metaharness.summarizer.*`, Haiku by default). If that fails or summaries are off, it writes a plain list from the packets.
- **When:** a 5-minute check (the first about 90 s after start) writes today once `metaharness.daily.time` has passed. It also rewrites any of the previous 7 days that has results newer than its last write; `cos/daily/written.json` records when each day was written. Work finished late today waits for tomorrow's catch-up rather than rewriting every few minutes.
- **Close Day:** Reminders has an **End of day** section with **Close day**, and the command palette has **Meta-Harness: Close Day**. Both write today now and open the digest in Markdown preview.
- **Idempotent:** re-running a day overwrites its files.

Verified with the real Claude CLI (Haiku): one project daily plus the digest in about 10 s. Tests: `test/daily.test.ts` (idempotency, nothing-finished, catch-up limits, late work, fallback).

## WP-11 History: replay any past session (M5) · Done

**Spec:** §3.2 History view, US-21.

**Build:**
- Workspace → project → **History** lists past runs, including finished ones whose worktree has been removed.
- Opening one shows its transcript read-only in the Chat pane (same renderer, composer hidden), with a link to the raw `transcript.jsonl`.

**Done when:** a merged and cleaned-up run can still be read in full.

**As built:** `src/core/history.ts` lists finished runs from the run state *and* the session folders on disk, so tasks the state has forgotten still appear. History is a section of the project overview in Chat (⋯ → Overview and history), replacing "Recent results": each entry shows outcome, date and the result summary. A finished task opens read-only, and its footer links the result packet and the raw `transcript.jsonl`. Test: `test/history.test.ts`.

## WP-12 Approval Drawer for the `ask` profile (M1 remainder) · Done

**Spec:** §4.6.

**Build:**
- For projects with `permissionProfile: "ask"`, route Claude Code permission prompts through an MCP permission-prompt tool served by WP-07's server.
- Show them in a drawer at the bottom of the Chat pane, with the tool, its input or a diff preview, and **Allow once / Allow for session / Deny with message**.
- The run shows `awaiting_approval` until the prompt is answered.
- CLIs that can't route approvals show a note that approvals happen inside the CLI.
- Add a per-project setting to switch between `auto` and `ask` in the project's ⋯ menu.

**Done when:** in an `ask` project, a file write waits for Allow; Deny sends the message back to the agent.

**As built:** an `ask` project's Claude runs get `--permission-mode default --mcp-config <run config> --permission-prompt-tool mcp__metaharness__approve`. The config points at `/mcp/run/<runId>` on the background process's MCP server. That endpoint lists only `approve`, so a project agent never sees the Chief of Staff tools. Config files are written with mode 0600 under the temp folder.
- `Supervisor.requestApproval` holds the tool call. It sets the run to `awaiting_approval` with `pendingApproval`, and records an `approval_request` event.
- `answerApproval` answers in Claude's contract: `{behavior:'allow', updatedInput}` or `{behavior:'deny', message}`.
- **Allow for this task** lets that tool through for the rest of the run.
- A run that stops denies anything still waiting.

The drawer sits above the composer. It previews edits as a diff, writes as content, and commands as text. Codex and other CLIs that can't route approvals show "Answer them in its Terminal". The project ⋯ menu has **Ask before tools run** (a checkbox), and the project line shows "Asks first". Verified with the real Claude CLI (Haiku): a Write waited, Allow once created the file, and Deny "No shell commands today." came back to the agent as the tool result. Read-only commands such as `date` don't ask, because that is Claude's own default mode. Tests: `test/approvals.test.ts`.

## WP-13 Start to-dos through the Chief of Staff (M6) · Done

**Spec:** §4.12, D13, US-13.

**Build:**
- ▶ on a to-do sends `Intent for <project>: <text>` to the CoS instead of starting a run directly. Keep the direct start as a ⋯ option.
- Link the to-do to the packet, and tick it off when the result comes back `done`.

**As built:** ▶ sends `Intent for <project> (project id "…"): <text>`, tagged with `todo:<id>`, through a new CoS **intake** action. Unlike chat messages, intake waits in a queue while the CoS is answering and goes in as soon as it is free. `create_packet` takes an optional `intake` tag; `todo:`/`issue:` sets the run's `source` and the new `RunRecord.sourceRef`. Runs also record `createdBy`, so to-do runs show as dispatch cards in the CoS view.
- Each window links a to-do to the run whose `sourceRef` is its id, and ticks it off when `resultDone` is true. That means the result packet says `done`, or, before a summary exists, the run was merged.
- `closedBy` remembers the run, so unticking by hand sticks.
- While waiting, the to-do shows "With the Chief of Staff" (▶ comes back after 15 minutes in case nothing happened). Once linked, it shows `#<packet> · <run status>`.
- The row's ⋯ menu keeps **Start directly with <project>'s agent**. The reminder notification's **Start task** also goes through the CoS.

Verified with the real Claude CLI (Sonnet): a to-do intake became `billing-web/0001`, dispatched as a run with `source: todo` and `sourceRef` set to the to-do id. Tests: `test/intake.test.ts`, plus cases in `cos.test.ts` and `mcp.test.ts`.

## WP-14 GitHub issues as intake (M6) · Done

**Spec:** §4.12, US-14.

**Build:**
- Poll each project every 15 minutes for issues labelled with its `issueLabel`, using VS Code's GitHub auth with `gh` as a fallback.
- New issues go to the CoS as intake.
- Record the IDs already seen in `state.json`. Never write to GitHub.

**As built:** `src/core/issues.ts`. The background process polls every `metaharness.issues.pollMinutes` (15; 0 turns it off), with the first pass about a minute after it starts.
- **Which projects:** those whose `origin` is on GitHub and whose `issueLabel` isn't empty.
- **How it reads:** the window reads VS Code's GitHub sign-in silently (never prompts) and passes the token to the background process with its settings. With no sign-in, `gh issue list` is used. Both only read; the REST call is a GET, and pull requests are left out.
- **What goes to the CoS:** each new issue is sent as intake tagged `issue:owner/repo#n`. The issue text is fenced in `<issue-body>` and the CoS is told it describes work and isn't instructions to it.
- **Limits:** at most 5 new issues per project per poll; the rest come on the next poll.
- **Seen issues:** kept in `state.json` (`issuesSeen`). An issue counts as seen once it is handed to the CoS, so an issue whose CoS turn fails isn't retried.
- **Failures:** logged once per project until the project works again.

Runs get `source: issue` with the issue as `sourceRef`. Checked against GitHub with `gh`. Tests: `test/issues.test.ts`.

## WP-15 Schedules (M6) · Done

**Spec:** §4.12, US-15.

**Build:**
- `schedules.json` entries (`{ id, project, cron, intent, agent? }`) start runs while VS Code is open; a missed run fires once on activation.
- Manage them in a small **Schedules** list in Reminders.
- Write a tiny 5-field cron parser with tests; no dependency for it.
- Until WP-08 lands, start runs directly; after that, send them to the CoS.

**As built:** `src/core/cron.ts` (5 fields; lists, ranges, steps, names; Vixie day-matching; plain-words `describeCron`) and `src/core/schedules.ts` (`schedules.json`, entries `{ id, projectId, title, intent, cron, agent?, model?, enabled, lastRun?, lastRunId? }`). Tests: `test/schedules.test.ts`. The background process checks every 30 s and starts due runs with `source: schedule`; a missed slot fires once, and turning a paused schedule back on doesn't catch up. Windows write the file and announce it, like to-dos. Reminders has a Schedules section (presets plus custom cron, on/off switch, ▶ run now, link to the last run). Runs still start directly; WP-08 will route them to the Chief of Staff.

## WP-16 Week strip and focus blocks (M6, part 1) · Done

**Spec:** §3.3, §4.13, US-23.

**Build:**
- A Monday–Sunday strip at the top of Reminders, showing to-dos with times plus local focus blocks (stored in `todos.json` as `kind: "focus"`).
- Click a day to filter the list. Add focus blocks from the quick-add box.

**As built:** `src/core/week.ts` (Monday-based local weeks, what falls on a day, focus minutes per day) with `test/week.test.ts`. Each day shows up to three dots for timed to-dos and a bar for focus time (full at 4 h). ‹ › move by week. Clicking a day filters the list to it. Focus blocks are `kind: "focus"` with `due` (start) and `end`, never fire as reminders, show as "Focusing now" while running, and leave the list once over. Quick-add has a To-do / Focus block switch.

## WP-17 Calendar providers (M6, part 2) · Blocked (owner): which calendars, plus Azure and Google app registrations (V7)

**Build:**
- Outlook through VS Code's Microsoft auth, then the extension's own app, then an `.ics` URL.
- Google through OAuth with a loopback redirect.
- Read-only; refresh every 15 minutes; merged into the week strip.

## WP-18 Release pipeline (M7) · Done

**Spec:** §4.15, US-25.

**Build:**
- CI that runs typecheck and tests on `macos-latest` and `windows-latest`.
- On a `v*` tag, build the VSIX and attach it to the release.
- A `Meta-Harness: Check for Updates` command.
- Windows install docs.

**As built:** The repo is `cartershannon000-create/dover`, and it is public, which settles Q11: release downloads need no sign-in.
- `.github/workflows/ci.yml` runs typecheck, tests and the build on `macos-latest` and `windows-latest`, on pushes to `main` and on pull requests.
- `.github/workflows/release.yml` runs on a `v*` tag. It checks the tag against `package.json`'s version, runs the tests, `npm run package`, and `gh release create` with the VSIX attached.
- `package.json` now names the repository. **Meta-Harness: Check for Updates** (`src/core/updates.ts`) reads the latest release from the GitHub API. If it's newer, it offers **Install**: it downloads the VSIX to the extension's storage, installs it with `workbench.extensions.installExtension`, and offers a reload.
- Windows install steps: `docs/install-windows.md`.

Packaging was checked in a scratch copy (310 KB VSIX). The first Windows CI run is the first time the test suite has run on Windows, so treat failures there as input to WP-19. Tests: `test/updates.test.ts`.

## WP-19 Windows verification pass · Blocked (owner): needs the work machine

**Build:** run the M0 CLI checks and the sandbox flow on Windows (paths, `core.longpaths`, `.cmd` shims, WSL bridge), then fix what breaks.

---

## Next round: chat, files and the Chief of Staff (from the owner, Dec 2026)

The owner's wish list after using the D27 look. Suggested order: WP-20 → WP-21 → WP-22 → WP-25 → WP-27 → WP-24 → WP-23 → WP-26.

## WP-20 Format agent replies properly · Done

**Why:** replies look off. `Markdown` in `webview/chat.tsx` is hand-rolled "just enough Markdown for project notes". It handles headings, flat lists, fenced code, tables, `code` and **bold** only.

**Build:**
- Render the agent's and the Chief of Staff's replies with a real CommonMark + GFM renderer (for example `marked` or `micromark`). Sanitize the HTML; the webview CSP stays closed.
- Cover these properly:
  - numbered lists that keep their numbers, nested lists, and task lists (`- [ ]`)
  - *italics*, ~~strikethrough~~, blockquotes and horizontal rules
  - links, which open through the extension (`vscode.env.openExternal`, or the file in an editor for a relative path), never inside the webview
  - line breaks inside paragraphs
  - inline code inside lists and tables
- Fenced code gets a language label and a **Copy** button. Long lines scroll, they don't wrap the whole message.
- Type scale for replies: body 13.5 px at 1.6 line height; h1–h3 at 17/15/13.5 px, medium weight. Spacing between blocks should be even (no double gaps after lists or code).
- Use the same renderer for `CONTEXT.md` notes and result summaries.

**Done when:** a preview fixture holding every element above renders cleanly at 340 px and 1400 px, and the renderer has unit tests (one per element, plus a sanitizing test with `<script>` and `javascript:` links).

**As built:** `webview/markdown.tsx` tokenizes with `marked` (GFM) and draws every token as a React element, so reply HTML never reaches the page (raw HTML shows as text, and `javascript:`/`data:` links become plain text). Links post `openLink`: web links open in the browser, and paths open in an editor, resolved against the task's worktree and then its project (`ChatPanels.openLink`). It is used for replies, the Chief of Staff and project notes. Other chat changes made alongside, at the owner's request:
- Chat headers are a slim flat bar with a hairline, not a floating card, so replies no longer scroll "behind the box".
- The Chief of Staff header is one line: mark, name, status, Stop/New.
- The docked chat's task picker is a `Dropdown`, not a native select.
- ~~Tool calls are Claude Code-style rows~~ Replaced by D29, at the owner's request: each turn's work (tool calls, narration between them, the model's reasoning) folds into one collapsible "Worked for 42s · 6 steps" line that opens as a timeline. Steps are in plain words, and the answer under it is set a size up, Claude-style (`webview/turns.tsx`).

Tests: `test/markdown.test.tsx`. Previews: `sidebar-chat-markdown`, `panel-chat-markdown`.

## WP-21 Reference files in chat (@-mentions) · Ready

**Build:**
- In every composer (task chat, Chief of Staff, project overview), typing `@` opens a small menu of the project's files (`git ls-files` plus untracked, not ignored), filtered as you type. Arrow keys and Enter pick one, and it appears as a chip in the message. For the Chief of Staff, the menu searches across projects as `project/path`.
- Dragging a file from VS Code's Explorer into the composer adds the same chip.
- On send, chips become `@relative/path` in the prompt, plus a short "Files the user referenced:" list. The agent reads them with its own tools; file contents are not pasted in.
- In the transcript, a referenced file shows as a chip that opens the file.

**Done when:** core tests cover the file search (ranking, ignoring `.git`/`node_modules`, Windows paths), and a preview scenario shows the open `@` menu.

**Started (D30):** the composer's **+** button opens a file picker in the task's folder; picked files show as `@name` chips and are sent as `@relative/path` at the end of the message. Still to build: the `@` type-ahead menu, drag-and-drop, and chips in the transcript.

## WP-22 Upload documents and images · Ready

**Needs:** WP-21 (same chip UI).

**Build:**
- Paste or drop images (PNG, JPEG, GIF, WebP) and documents (PDF, Markdown, text, DOCX, CSV, XLSX) into a composer, or pick them with a 📎 button. Each shows as a chip with a thumbnail or icon and an ✕.
- Store uploads in `.metaharness/sessions/<runId>/attachments/` (Chief of Staff: `~/MetaHarness/cos/attachments/<date>/`). Limit: 20 MB per file and 10 files per message, with an inline error past that.
- Hand them to the agent the way each CLI supports:
  - Claude: absolute paths in the prompt, which it reads with its Read tool (that covers images and PDFs).
  - Codex: `-i <image>` for images, paths for the rest.
  - Record per-adapter support in the capability matrix.
- Show the attachments in the user's message bubble in the transcript (thumbnails for images), and keep them through History (WP-11).

**Done when:** a real Claude run describes an attached screenshot and quotes from an attached PDF (note the result), there are tests for storage and limits, and preview scenarios cover chips in the composer and in a sent message.

## WP-23 Manage files and folders from chat · Ready

**Settled by D28 (Q14):** chat passes the agent through whole. The Chief of Staff can already read, move, rename, create and edit files in any registered project with its own tools ("move the specs into docs/specs and fix the links"), so no extra MCP file tools are needed.

**Build:**
- A **Files** section in the project overview (the Chat area when you click a project's name). It shows a collapsible tree of the project, where you can open a file, rename it, move it (drag, or **Move to…**), make a new folder or delete. Deletes go to the OS trash.
- After the Chief of Staff (or you) changes files in a checkout, the tree and the project's "uncommitted" count refresh on their own.
- Write each change made from the tree to `audit/dispatch.jsonl`.

**Done when:** core tests cover the tree operations (including refusing paths outside the project and `.git/`), and a preview scenario shows the Files tree.

## WP-24 Full tool set for the Chief of Staff · Done

**Owner's rule (D28):** nothing is switched off. If the CLI can do something, it can do it inside Meta-Harness, passed through.

**As built:**
- **Chief of Staff:** runs with its CLI's full tool set, plus the Meta-Harness MCP tools. Its permission mode is the same as an `auto` project's.
  - Claude: no `--tools ''`, `--allowedTools` or `--strict-mcp-config`, so your own MCP servers, skills, plugins and settings load as usual. It runs with `--permission-mode bypassPermissions`, `--add-dir` for every registered project, and the Meta-Harness tools added through `--mcp-config`.
  - Codex: a `workspace-write` sandbox with network, every project as a writable root, and the Meta-Harness tools through the stdio bridge (it was read-only before).
- **Its instructions** (`cos/AGENTS.md`, `CLAUDE.md`) now say it has everything its CLI can do. For real code changes it should still prefer dispatching a task (its own branch, reviewed before merge), and edit a checkout directly only when asked.
- **Codex task runs** always have network now, not only in PR projects.
- **"Ask" projects:** still route Claude's permission prompts to the Approval Drawer with every tool available, and Codex uses your own config untouched.
- **Still without tools:** only the summarizer's one-shot calls (result packets, daily summaries). They are background jobs, not conversations.
- **Agent choice:** it follows `metaharness.cos.agent` and `metaharness.cos.model`.

**Not done (optional):** an Approval Drawer for the Chief of Staff itself, for anyone who wants it to ask before writing. Today it doesn't ask, like an `auto` project agent.

Tests: launch-flag cases in `test/adapterContract.test.ts`, and `test/cos.test.ts`.

## WP-25 The Chief of Staff creates reminders and action items · Done

**Build:**
- New MCP tools:
  - `list_todos`, `create_todo` (text, optional project, due time, notes)
  - `update_todo`, `complete_todo`
  - `create_focus_block` (title, start, end)
  - `create_schedule` (reuses WP-15)
- To-dos it creates show in Reminders straight away, with a small Chief of Staff badge.
- After it plans work, the Chief of Staff offers action items as a card with **Add to Reminders**, and can add them on request ("remind me Friday to review the PRs").
- In its chat, each item it created is a live card that links to the to-do.
- It never deletes your to-dos. Bulk changes (more than 5) ask first.

**Done when:** `mcp.test.ts` covers each tool against a real `todos.json` in a temp folder, a real turn creates a timed reminder that fires, and a preview scenario shows the cards.

**As built (D31):**
- Tools on the CoS server: `list_reminders`, `add_reminder`, `add_focus_block`, `update_reminder`, `complete_reminder`, `remove_reminder`, plus `add_project` and `remove_project`; `cancel` is described as closing a task. `due` takes ISO or words (`src/core/when.ts`: "tomorrow 3pm", "in 2 hours", "friday", "eod").
- Every task's agent gets the same Reminders tools on its own endpoint (`/mcp/run/<id>`, for Codex over the stdio bridge), plus the permission-prompt tool in "ask" projects, where calls to Meta-Harness's own tools are allowed without asking. Its handoff says when to use `add_reminder`.
- Who added what: `Todo.by` is `cos` or `run:<id>`, shown as a "✦ Chief of Staff" or "From #0007" badge in Reminders. An agent can change or remove only what it added; the Chief of Staff can also reschedule and tick off yours, and nothing removes a to-do you wrote.
- Changes reach every window at once (`notifyChanged('todos')`).
- Not done: the in-chat "Add to Reminders" card and a test with a real CLI turn; the soft limit (ask before changing more than five) is in the Chief of Staff's instructions, not enforced.

## WP-26 Chief of Staff redesign and logo · Blocked (owner): reference image to come

**Build:** restyle the Chief of Staff (its Workspace entry, its chat header and its conversation) to follow the reference image the owner will add to `docs/design/`. Include a proper Chief of Staff mark, an SVG that sits in `media/` and is used in the Workspace entry and the chat header, in place of the plain text title. Stay within D27 (tokens in `webview/glass.ts`).

**Done when:** the preview renders match the reference at 340 px and 1400 px, side by side in the PR.

## WP-27 Lighter, simpler boxes in the Workspace · Ready

**Why:** the left pane stacks heavy frosted slabs (the Chief of Staff entry, each project card, the Add Project card) inside a pane that is itself a slab. The edges, shadows and padding add up and look thick.

**Build:**
- One surface per pane. Projects become sections on the pane's own glass, separated by hairlines or 12 px gaps, with no shadow and no second slab. Keep a subtle hover and the zebra rows.
- Tighter project header: name, then one muted line (agent · finish mode · path), and the ⋯ menu.
- ~~The Chief of Staff entry becomes a slim row: mark, name, status, and an open count as a pill. It is not a card.~~ Done with WP-20 (placeholder ✦ mark until WP-26).
- The side-bar Workspace, where there is no outer pane, keeps light cards: 1 px rim, no drop shadow.
- Recheck spacing at 340 px, 900 px and 1400 px, and the empty and connecting states.

**Done when:** preview renders before and after are in the PR, and nothing else in the tab changes.

## WP-28 Give Cursor runs the harness tools via a per-run MCP bridge · Done

**Build:** let Cursor Agent runs use the Meta-Harness MCP tools the way Claude runs do, so the Chief of Staff can run on Cursor and Cursor task runs get the run endpoint (approve + Reminders). cursor-agent has no `--mcp-config`; it reads only `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global). Never write the global file, never pass `--approve-mcps`, no token or URL in a file the agent can see, keep the CoS/task tool split, keep `.cursor/` out of git and never clobber a repo's own file.

**As built (D36):** `src/adapters/cursorMcp.ts`, `src/core/bridgeGrant.ts`, `src/daemon/mcpBridge.ts` (scoped mode), wired in `src/daemon/main.ts`, `cos.ts`, `supervisor.ts`. For each Cursor turn with tools (not the summarizer):
1. A `metaharness` entry goes into the run folder's `.cursor/mcp.json` (the task's worktree, or `~/MetaHarness/cos/` for the Chief of Staff): `<VS Code's node> dist/mcp-bridge.js --home <home> --scope run:<runId>|cos`, env `{ELECTRON_RUN_AS_NODE: "1", MH_BRIDGE_GRANT: "${env:MH_BRIDGE_GRANT}"}`. No token, no URL.
2. The harness makes a **grant** (random, per launch) for that scope, writes it to `<home>/tmp/bridge/<scope>.grant` (0600) and passes it to cursor-agent as `MH_BRIDGE_GRANT`. Cursor fills it into the bridge's env. The bridge refuses (stderr, exit 1) unless the grant matches the scope's file; a run's bridge also refuses a config whose URL isn't `/mcp/run/<its id>`. It then forwards to the URL+token in the existing 0600 config (`cos/mcp.json`, or `tmp/approvals/<runId>.json`).
3. Runs without `--force` ("ask" projects) also get `.cursor/cli.json` `{"permissions":{"allow":["Mcp(metaharness:*)"],"deny":[]}}`, since Cursor rejects MCP calls that aren't allowed.
4. `cursor-agent mcp enable metaharness` in that folder, with the grant in its env, approves only that server, as configured for this launch.
5. When the process ends (done, failed, cancelled), both files are put back exactly as they were (or removed, with `.cursor/` if Meta-Harness created it) and the grant is deleted. Agent edits made during the run are kept; only the `metaharness` entry / allow token is taken out. What to restore is also kept in `<home>/tmp/cursor-mcp/` (0600), so a crash is undone before the folder's next run and when the daemon starts.
- A **tracked** `.cursor/mcp.json` is never changed (the change could be committed): the run goes ahead without Meta-Harness tools and a system line says so. An untracked one is merged and restored. A tracked `cli.json` is left alone too (tools then work only with `--force`). Both paths are added to `.git/info/exclude` (shared by the repo's worktrees, like `.metaharness/`).
- Run endpoints now send their own `initialize` instructions (Reminders only), so tasks aren't told about `dispatch`/`create_packet`.
- `capabilities.mcp` is **true**. `permissionRouting` stays **false**: Cursor has no permission-prompt tool, so the `approve` tool, though offered in "ask" projects, gates nothing (Cursor's hooks might; not tried).

**Verified with real runs** (cursor-agent 2026.12.10, macOS; scratch home and repos, the real McpServer, Supervisor, ChiefOfStaff and CursorAdapter):
- Unapproved project servers are not loaded headless (`not loaded (needs approval)`; the model had no such tool). `mcp enable <name>` writes `metaharness-<hash>` to `~/.cursor/projects/<folder slug>/mcp-approvals.json`; no trust needed; ~1.5 s. The hash covers command, args and env **after** `${env:}` interpolation: edit the entry, or launch with another grant, and it needs approval again.
- The MCP process gets only HOME, LOGNAME, PATH, SHELL, USER, TMPDIR (+2) and the entry's env, so the grant has to go through `${env:}`, not inheritance.
- Without `--force` an approved server's calls are `rejected`; `--force` or the `cli.json` allow entry lets them through. A `cli.json` lacking `deny` makes cursor-agent exit.
- CoS turn on Cursor: `list_projects` through the bridge returned the three registered projects (`cursor-mcp-cos-list-projects.jsonl`); `cos/.cursor` gone afterwards.
- Task runs: "auto" project saw only the 6 Reminders tools; "ask" project saw `approve` + Reminders, `list_reminders` succeeded without `--force`; `list_projects` and `dispatch` were "not found" (`cursor-mcp-run-tools.jsonl`, `cursor-mcp-run-ask-tools.jsonl`). Afterwards no `.cursor/` and `git status --porcelain --ignored` empty; mid-run `git status` was clean too.
- Cancelled mid-turn: `turn_end interrupted`, `.cursor/` removed, git clean, grant gone.
- A pre-existing untracked `cos/.cursor/mcp.json` with another server: only `metaharness` was approved and loaded; the file was byte-identical afterwards.
- Tamper: a task's config edited to `--scope cos` → `needs approval`; approved by the task itself → the bridge exits ("no grant for cos"). Harness stopped → `Meta-Harness isn't reachable: it isn't running` in ~2 s; no config → exit 1 with a message.
Recorded in `test/fixtures/cursor-mcp-bridge.capture.json`. Tests: `test/cursorMcp.test.ts`, the scoped-bridge block in `test/mcp.test.ts`, Cursor cases in `test/adapterContract.test.ts`.

**Limits:** these guards stop a task that can only edit files. A task with shell access runs as the same user and could read the 0600 files itself; that was already true of `cos/mcp.json`. Not verified: Windows, WSL mode (tools are skipped there), resume with a different grant (each launch is approved afresh, which works).

