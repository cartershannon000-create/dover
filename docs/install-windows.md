# Install Meta-Harness on Windows

Meta-Harness is a VS Code extension. Install it from a release file (a `.vsix`); it isn't on the Marketplace.

## What you need first

- **VS Code** 1.90 or later.
- **Git for Windows.** Meta-Harness gives each task its own git worktree.
- **At least one agent CLI**, signed in:
  - Claude Code: install it, then run `claude` once in a terminal and sign in.
  - Codex: `npm i -g @openai/codex`, then `codex login`.
- **Optional:** the GitHub CLI (`gh`), signed in with `gh auth login`. Pull-request projects and GitHub-issue intake use it when VS Code isn't signed in to GitHub.

## Install

1. Open the [latest release](https://github.com/cartershannon000-create/dover/releases/latest) and download `metaharness-<version>.vsix`.
2. Install it, either:
   - in a terminal: `code --install-extension metaharness-<version>.vsix`
   - or in VS Code: Extensions view → **⋯** → **Install from VSIX…**, then pick the file.
3. Reload VS Code. Meta-Harness appears in the activity bar.

## First run

- **Add a project:** pick a folder that is a git repository.
- **Long paths:** worktree paths can pass Windows' 260-character limit. When you add a project, Meta-Harness offers to turn on git's `core.longpaths` for that repository. Say yes.
- **Agent locations:** if an agent CLI isn't found, set its path in Settings: `metaharness.agents.claude.path` or `metaharness.agents.codex.path`.
- **WSL:** to run an agent inside WSL instead, turn on `metaharness.agents.<agent>.useWsl`.

Meta-Harness keeps its files in `%USERPROFILE%\MetaHarness`. Agents keep running in a background process when you reload or close the window.

## Updates

Run **Meta-Harness: Check for Updates** from the command palette. If a newer release exists, choose **Install**, then **Reload Window**. Agents that are working carry on in the background.
