# Working on Meta-Harness

Meta-Harness is a VS Code extension that runs agent CLIs (Claude Code, Codex, Cursor, Copilot) across repos. It builds itself: work is handed to agents from its own Reminders pane. You are probably one of those agents, working in a git worktree of this repo.

- **Spec:** `docs/spec.md`. Decisions are in Appendix A (D1–D24), and open questions are in Appendix B.
- **Backlog:** `docs/BACKLOG.md`. A task named `WP-xx` means: read that section of the backlog first and build exactly that, meeting its acceptance criteria.
- **Status:** the Status table in `README.md`.

## Set up a worktree

A fresh worktree has no `node_modules`. Borrow the main checkout's (fast, read-only use):

    ln -s "$(git worktree list --porcelain | head -1 | cut -d' ' -f2)/node_modules" node_modules

If your change adds or upgrades a dependency, first delete that symlink (`rm node_modules`), then run `npm ci` and `npm install <pkg>`. Never run `npm install` through the symlink: it would write into the main checkout.

## Check your work

Run these before every commit:

    npm run typecheck
    npm test          # vitest. The real-CLI smoke test is skipped unless MH_SMOKE=1; leave it off.
    npm run build     # esbuild: the extension plus the four webview bundles

For UI changes, also run `npm run preview` (after `npm run build`). It renders every pane with mock data to PNGs in `preview-out/`; look at them. Add a scenario to `scripts/preview/fixtures.ts` for any new state you build.

## Layout

    src/core/       no `vscode` imports; unit-tested (supervisor, registry, git, finish, todos, transcripts)
    src/adapters/   one adapter per CLI behind the contract in spec §4.2
    src/ui/         VS Code glue: side-bar views, Meta-Harness tabs (appPanel), chat, finish flow, hub
    src/extension.ts  wiring and commands
    webview/        React panes (workspace, chat, reminders), shared bridge + glass styles
    webview/entries/  one bundle per page; app.tsx is the Meta-Harness tab
    test/           vitest

- **Style:** the visual language is in `webview/glass.ts` (neutral "liquid glass" after Legora: grey field, frosted white slabs, white chips, black primary; see D27). Reuse its tokens and classes; don't introduce new colours or fonts. Colours are theme tokens (`var(--surface)`, `rgba(var(--ink-rgb), …)`, `--g1`…`--g4`) so Blue, Green and Night work (D32): never hard-code `#fff` or black for a surface or text, and check new UI with a `theme: 'night'` preview scenario. To pick one value from a list, use the `Dropdown` / `AgentModelMenu` in `webview/menu.tsx`, not tiles or a native `<select>`.
- **UI over pop-ups:** use inline forms in the webviews, not chains of quick-picks.
- **Messages:** pages talk to the extension through typed messages (`ToWorkspace`, `FromWebview`, …). Shared state goes through `StateHub` (`src/ui/hub.ts`), so every tab and the side bar stay in sync.
- **Platforms:** it runs on macOS and Windows. Use `cross-spawn`, `path.join`, and no shell strings (spec §4.14).

## Rules

- Stay inside your worktree. Never touch the main checkout, `~/.vscode`, `~/MetaHarness`, or VS Code settings. Never run `npm run dev:link`, `npm run sandbox` or `npm run package`.
- Don't edit `dist/`. It's build output, and the owner's running copy of the extension loads from the main checkout's `dist/`.
- Commit when you reach stable points, with clear messages. Don't push.
- When a work package is done:
  - mark it **Done** in `docs/BACKLOG.md`
  - update the README Status table
  - add an "As built" note or decision to `docs/spec.md` wherever you departed from or settled the spec
- If something needs the owner (an install, a login, a decision listed as an open question), stop and say so plainly in your final message rather than guessing.
