# M0 Capability Matrix

Replaces the unverified table in spec §4.3. Each cell says how it was checked.

**Checked on:** macOS 15.7 (x86_64), 2026-12-07 (Cursor: 2026-12-10). **Windows: not yet checked** (V1–V4 still need the work machine).

| | Claude Code 2.1.332 | Codex 0.166.0 | Cursor agent 2026.12.10 (WP-05, 2026-12-10) | Copilot CLI |
|---|---|---|---|---|
| Installed on dev Mac | ✅ `~/.local/bin/claude` (native binary) | ✅ `/usr/local/bin/codex` (npm) | ✅ `~/.local/bin/cursor-agent` | ❌ not installed |
| Structured output | ✅ **live**: `-p --output-format stream-json --verbose`. Events: `system/init` → `assistant{text\|tool_use}` → `user{tool_result}` → `result`. Also `rate_limit_event`. | ⚠️ **partial**: `exec --json`. Seen live: `thread.started{thread_id}`, `turn.started`, `error`, `turn.failed`. `item.*` / `turn.completed` not captured yet (login expired). | ✅ **live**: `-p --output-format stream-json`. Events: `system/init` → `user` → `thinking` deltas → `tool_call` started/completed → `assistant{text}` → `result`. Also `connection`/`retry` on reconnects (the step is replayed). | — |
| Prompt delivery | ✅ **live**: stdin (no prompt argument) | ✅ **live**: stdin with `-` as the prompt argument | ✅ **live**: stdin (no prompt argument) | — |
| Session ID | ✅ **live**: pre-assigned with `--session-id <uuid>`; stays the same on resume | ✅ **live**: `thread_id` in `thread.started` | ✅ **live**: `session_id` in `system/init`; stays the same on resume | — |
| Resume | ✅ **live**: `-p --resume <id>`; remembers earlier turns | ⚠️ help only: `codex exec resume <id> --json -` (accepts `-c`/`-m`; **not** `-s`/`-C`/`--add-dir`) | ✅ **live**: `-p --resume <id>`, prompt on stdin; remembers earlier turns. An unknown id starts a new chat under that id | — |
| System/handoff prompt | ✅ **live**: `--append-system-prompt-file <file>` | No flag: prepended to the first prompt | No flag: prepended to the first prompt | — |
| Sandbox / permissions | `--permission-mode bypassPermissions` (auto) or `default` (ask); `--add-dir` for the shared `.git` dir | `-c sandbox_mode="workspace-write"`, `-c approval_policy="never"`, `-c sandbox_workspace_write.writable_roots=[<git common dir>]`, `-c sandbox_workspace_write.network_access=true` (PR mode) | ✅ **live**: `--trust` (else Workspace Trust stops it); `--force` (auto) runs shell commands; without it shell is rejected and edits still go through; `--add-dir` for the shared `.git` dir; `--mode ask` is read-only | — |
| MCP attach | help only: `--mcp-config <file>` (+ `--strict-mcp-config`) | help only: `-c mcp_servers.*` / `codex mcp` | No config-file flag: only `.cursor/mcp.json` / `~/.cursor/mcp.json` (`--approve-mcps` untested) | — |
| Approval routing | help only: `--permission-prompt-tool` (M4) | None in `exec` mode | None in `-p` mode | — |
| Native session file | ✅ **live**: `~/.claude/projects/<cwd, every non-alphanumeric char → '-'>/<id>.jsonl` | ✅ **live**: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<thread_id>.jsonl` | ✅ **live**: `~/.cursor/projects/<cwd slug>/agent-transcripts/<id>/<id>.jsonl` | — |
| Terminal mode | `claude --resume <id>` | `codex resume <id>` | `cursor-agent --resume <id>` | — |
| Login check | No cheap check found | ⚠️ **live**: `codex login status` says "Logged in" (exit 0) even when the refresh token is dead; only a real turn shows it | ✅ **live**: `cursor-agent status --format json` → `isAuthenticated` (exits 0 either way) | — |
| End-to-end via Supervisor | ✅ `MH_SMOKE=1` test: worktree → commit on branch → resume → native copy (17 s, Haiku) | ❌ blocked: login expired | ✅ `MH_SMOKE=1` test: worktree → commit on branch → resume → native copy → merge (29 s, model Auto) | — |

## Findings that changed the design

1. **Codex blocks on stdin.** When stdin is a pipe, `codex exec` waits for EOF ("Reading additional input from stdin…") and hangs forever. `runProcess` always closes stdin after writing the prompt, and a test covers this.
2. **Codex's sandbox must include the shared `.git` dir.** A worktree's git metadata lives in `<repo>/.git/worktrees/…`, outside the worktree. Without `writable_roots`, commits fail under `workspace-write`. Push needs `network_access=true`.
3. **`codex exec resume` drops most flags**, so all sandbox settings go through `-c` overrides for both start and resume.
4. **Claude session IDs can be pre-assigned**, so a run that dies before `init` can still be resumed.
5. **Prompts go through stdin, and long system text goes in temp files.** This avoids Windows `.cmd` shim quoting (multi-line arguments break under `cmd.exe`) and the command-line length limit.
6. **Codex auth failures look like ordinary turn errors**, and `codex login status` doesn't catch an expired refresh token. The parser adds a "log out and back in" hint.
7. **Cursor replays a step after a reconnect**, so the same tool call can start and complete twice. The parser reports each call_id once.
8. **Cursor can't be handed an MCP config or route approvals**, so it can't be the Chief of Staff, and "ask" projects on Cursor simply have shell commands rejected.

## Still to verify

- **V1–V4 on Windows:** run `npm test` and `MH_SMOKE=1 npx vitest run test/smoke.claude.test.ts` on the work machine. Then do the same for Codex once a Codex smoke test exists.
- **Codex item events:** after `codex logout && codex login` (a plain `codex login` left the dead token in place on 2026-12-07), capture a tool-using turn into `test/fixtures/codex-turn1.jsonl` and replace the "unverified shapes" test.
- **Copilot (M2):** install it, capture its stream format, and replace `UnverifiedAdapter`.
- **Cursor on Windows**, and whether `--approve-mcps` plus a project `.cursor/mcp.json` could give it the Meta-Harness tools.
- **V6:** whether the work org allows the Copilot CLI.
