# Meta-Harness

A VS Code extension that runs Claude Code, Codex, Cursor and Copilot agents across many repos from one window. Each agent works in its own git worktree, and every session is recorded locally.

The spec is `vscode-metaharness.md`, one folder up from this repo. CLI verification results are in `docs/m0-capability-matrix.md`.

## Status

| Milestone | State |
|---|---|
| M0: verify CLIs | **Partly done.** Claude fully verified on macOS; Codex partly (login expired); Cursor and Copilot not installed; Windows not checked yet |
| M1: foundation + Claude | **Built.** Registry, tree, chat panel, Supervisor (queue, caps, auto-resume, single-window lock, kill switch), worktrees, intent packets, transcripts, terminal mode |
| M2: other adapters | Codex adapter written (needs its item events verified); Cursor and Copilot are placeholders |
| M3: finish flows | **Built.** Finish → diff review → merge/discard (local), PR detection + 10-minute polling + cleanup (PR), worktree cleanup that never discards uncommitted work. Caps/queue/lock/kill switch/audit landed in M1 |
| M4–M7 | Not started (Chief of Staff, summarizer, planning pane, release CI) |

## Develop (macOS)

```bash
npm install
npm run build        # or: npm run watch
npm test             # unit tests (no tokens)
MH_SMOKE=1 npx vitest run test/smoke.claude.test.ts   # real Claude run, a few Haiku tokens
```

Open this folder in VS Code and press **F5** ("Run Meta-Harness") to start an Extension Development Host.

## Try it in a sandbox

    npm run sandbox             # build, install, and open a separate test window
    npm run sandbox -- --reset  # start over with no projects or runs

This opens a separate VS Code window, with a green title bar, that uses its own profile and its own Meta-Harness home (~/MetaHarness-sandbox), so it never touches your normal window or ~/MetaHarness. It includes two small demo repos (notes-app and unit-convert), each with task ideas in its README. Agents are the real CLIs on your PATH.

## Install on another machine (e.g. the Windows work computer)

1. `npm run package` produces `metaharness-<version>.vsix`. Later, CI will attach it to a GitHub Release (M7).
2. In VS Code: **Extensions → ⋯ → Install from VSIX…**, or run `code --install-extension metaharness-0.1.0.vsix`.
3. Install and log in to the agent CLIs you want (`claude`, `codex login`, …). **Meta-Harness: Agent CLI Status** shows what it can find.

## Use

1. **Meta-Harness** icon in the Activity Bar → **Add Project**. Pick a git repo, a default agent, and a finish mode (local review or PR).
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
