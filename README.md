# Meta-Harness

A VS Code extension that runs Claude Code, Codex, Cursor and Copilot agents across many repos from one window. Each agent works in its own git worktree, and every session is recorded locally.

The spec is `docs/spec.md`, and the remaining work is in `docs/BACKLOG.md`. CLI verification results are in `docs/m0-capability-matrix.md`.

## Status

| Milestone | State |
|---|---|
| M0: verify CLIs | **Partly done.** Claude and Cursor fully verified on macOS; Codex partly (login expired); Copilot not installed; Windows not checked yet |
| M1: foundation + Claude | **Built.** Registry, tree, chat panel, Supervisor (queue, caps, auto-resume, single-window lock, kill switch), worktrees, intent packets, transcripts, terminal mode, Approval Drawer for "ask" projects |
| M2: other adapters | Cursor adapter **verified** (WP-05: tool turns, resume, errors, end-to-end smoke test). Cursor runs get the Meta-Harness tools through a per-run `.cursor/mcp.json` and a scoped stdio bridge, so the Chief of Staff can run on Cursor (WP-28, D36); no approval routing on Cursor. Codex adapter written (needs its item events verified); Copilot is a placeholder |
| M3: finish flows | **Built.** Finish → diff review → merge/discard (local), PR detection + 10-minute polling + cleanup (PR), worktree cleanup that never discards uncommitted work. Caps/queue/lock/kill switch/audit landed in M1 |
| M5: summaries | **Built.** Session summaries (result packets + CONTEXT.md after every task), History of every finished task, daily per-project summaries and a cross-project digest at 18:00 or on Close Day |
| M4: Chief of Staff | **Built.** MCP tool server in the background process; CoS chat that plans packets and dispatches them, with live cards. It keeps your Reminders (adds, reschedules, ticks off), adds and removes projects, and closes tasks; task agents can add reminders too (WP-25). It orchestrates without loading tasks' context: task updates in its thread, `ask_task` passes questions through, messages queue while it works, and a strip of its active tasks opens each one's chat and back (D34). It acts on important updates by itself (review, failure, done), at most 6 turns an hour (D35) |
| UI | Settings page (gear in Workspace): Neutral, Blue, Green and Night themes; Small/Medium/Large; rename the Chief of Staff, its agent and model (cheapest by default); replies read aloud in voice mode (D32) |
| Explorer | `~/MetaHarness/Projects` links every project (files stay put); open it with Meta-Harness: Open Projects Folder and each project is a folder in VS Code's Explorer (D33) |
| M6, M7 | Calendars still to come. Built: reminders, to-dos (▶ goes to the Chief of Staff), GitHub-issue intake, the week strip, focus blocks, schedules, release CI (VSIX on tag), Check for Updates. Remaining work: docs/BACKLOG.md |

## Develop (macOS)

```bash
npm install
npm run build        # or: npm run watch
npm test             # unit tests (no tokens)
MH_SMOKE=1 npx vitest run test/smoke.claude.test.ts   # real Claude run, a few Haiku tokens
```

Open this folder in VS Code and press **F5** ("Run Meta-Harness") to start an Extension Development Host.

## Preview the UI

    npm run build && npm run preview          # every page
    npm run preview -- tab-900 sidebar         # only names containing these

This renders each pane with mock data to `preview-out/*.png` (Meta-Harness tab at 1400, 900 and 520 px; side-bar sections at 340 px; empty and connecting states) using headless Chrome or Edge. Set `CHROME_PATH` to use another browser. A scenario can list `click` selectors to show a menu or form open, and `type` text into a field. The mock data is in `scripts/preview/fixtures.ts` and is typed against the real messages, so a protocol change breaks `npm run typecheck` until the fixtures follow.

## Try it in a sandbox

    npm run sandbox             # build, install, and open a separate test window
    npm run sandbox -- --reset  # start over with no projects or runs

This opens a separate VS Code window, with a green title bar, that uses its own profile and its own Meta-Harness home (~/MetaHarness-sandbox), so it never touches your normal window or ~/MetaHarness. It includes two small demo repos (notes-app and unit-convert), each with task ideas in its README. Agents are the real CLIs on your PATH.

## Work on it live in your own VS Code

    npm run dev:link   # your installed Meta-Harness now runs from this folder
    npm run watch      # rebuild on every save

Reload the VS Code window once after linking. From then on, saving a change to the panels (webview/) redraws the Workspace sidebar and any open chats on its own, with no reload. If the background code (src/) changes, VS Code shows a "Reload Window" prompt instead. `npm run dev:link -- --unlink` puts things back, after which you reinstall the VSIX.

## Building Meta-Harness with Meta-Harness

The remaining work is listed in docs/BACKLOG.md as packages (WP-01, WP-02, …), each sized for one agent task. The spec is docs/spec.md, and agents follow AGENTS.md.

1. Register this repo as a project (default agent Claude Code, "Review & merge here").
2. Each package that's ready has a to-do in Reminders. Press ▶ to start it. The agent works in its own worktree and commits there.
3. When it's ready, use Finish → review the diff → Merge. The merge lands in this checkout, and `npm run watch` rebuilds it, so the panes update live. If the background code changed, VS Code asks you to reload.
4. Keep this checkout clean (commit your own edits), because Merge refuses to run on a dirty checkout.

If a merged change breaks the copy of Meta-Harness you're running, go back to the packaged build with `npm run dev:link -- --unlink` and then `code --install-extension metaharness-0.1.0.vsix --force`, and fix forward from the sandbox.

## Install on another machine (e.g. the Windows work computer)

1. Download `metaharness-<version>.vsix` from the [latest release](https://github.com/cartershannon000-create/dover/releases/latest). Windows steps: [docs/install-windows.md](docs/install-windows.md).
2. In VS Code: **Extensions → ⋯ → Install from VSIX…**, or run `code --install-extension metaharness-<version>.vsix`. Later, **Meta-Harness: Check for Updates** finds and installs newer releases.
3. Install and log in to the agent CLIs you want (`claude`, `codex login`, …). **Meta-Harness: Agent CLI Status** shows what it can find.

## Release

CI (`.github/workflows/ci.yml`) runs typecheck, tests and the build on macOS and Windows for every push to `main` and every pull request. To release, bump `version` in `package.json`, commit, and push a matching tag (`git tag v0.2.0 && git push origin v0.2.0`). `release.yml` then builds the VSIX and attaches it to a GitHub Release.

## Use

1. **Meta-Harness** icon in the Activity Bar → **Add Project**. Pick a folder, an agent (your main one is preselected), and a finish mode (local review or PR). If the folder isn't a git repo yet, Meta-Harness offers to make it one.
   - Click a project's name to see its overview in Chat: branch, uncommitted changes, open tasks, notes (`CONTEXT.md`) and recent results, with a box to start a task.
   - In **Agents**, choose your main agent (**Make main**) and its default model (the dropdown next to it). New tasks start with them; the agent · model dropdown under a new task picks another for that task.
2. **▶** on a project → choose an agent, give a title and a task. The harness then:
   - creates `<repo>.wt/<id>-<slug>` on branch `mh/<id>-<slug>`
   - writes the intent packet
   - starts the agent there
3. The chat panel streams the run. Between turns you can send follow-ups or switch to the CLI's own **Terminal**.
4. When the work is done, click **Finish…**:
   - **Local projects:** the run moves to *review* and every changed file opens in a diff editor. Then **Merge…** merges into the base branch in your main checkout (which must be on that branch and clean), or **Discard…** throws the work away. Either way the worktree and branch are removed. Nothing is pushed.
   - **PR projects:** the agent pushes and opens a PR, and the run moves to *PR open*. Open PRs are checked every 10 minutes, and once a PR merges or closes the worktree is removed. PR lookups use the GitHub CLI (`gh`).
   - **Uncommitted changes** block both Finish and Discard. Use **Ask Agent to Commit**.
5. To stop everything, run **Stop All Agents** (title bar), or click the status bar item to pause dispatch.

Reloading the window resumes interrupted agents automatically. After three interrupts in a row, a run is marked stalled instead.

## Background process

Agents run in a small Meta-Harness background process, not in a VS Code window (D25). Every window can do everything, and agents keep working when you reload or close a window. The process starts on its own when a window needs it, and stops after 10 minutes with no windows and no work. Its log is `~/MetaHarness/daemon.log`.

## Where things are stored

- `~/MetaHarness/`: `projects.json`, `state.json`, `supervisor.lock`, `audit/dispatch.jsonl`, `cos/`
- `<repo>/.metaharness/` (excluded via `.git/info/exclude`): `CONTEXT.md`, `packets/`, `sessions/<runId>/{meta.json, transcript.jsonl, native/}`

> Don't run `git clean -fdx` in a registered repo. It deletes `.metaharness/` history (spec risk R2).

## Layout

```text
src/core/       no vscode imports → unit-testable (supervisor, registry, git, packets, state, lock, transcript)
src/adapters/   one adapter per CLI + shared process runner (cross-spawn, stdin, kill-tree, WSL bridge)
src/ui/         tree view + chat webview host
webview/        React chat UI (bundled by esbuild)
test/           vitest; fixtures are real CLI output captured in M0
```
