#!/usr/bin/env bash
# Opens Meta-Harness in a separate, throwaway VS Code window for testing.
#
#   npm run sandbox            build, install and open the sandbox
#   npm run sandbox -- --reset wipe the sandbox (projects, runs, demo repos) first
#
# The sandbox has its own VS Code profile, extensions folder and Meta-Harness home,
# so it never touches your normal VS Code window or ~/MetaHarness, and the two
# windows don't fight over which one runs agents. Agents are the real CLIs on your
# PATH (claude, codex, ...), signed in as you normally are.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SANDBOX="${MH_SANDBOX:-$HOME/MetaHarness-sandbox}"

if [[ "${1:-}" == "--reset" ]]; then
  echo "Resetting $SANDBOX"
  rm -rf "$SANDBOX"
fi

CODE="$(command -v code || true)"
if [[ -z "$CODE" ]]; then
  for c in "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
           "$HOME/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"; do
    [[ -x "$c" ]] && CODE="$c" && break
  done
fi
[[ -n "$CODE" ]] || { echo "Can't find VS Code's 'code' command. Install it from VS Code: Shell Command: Install 'code' command in PATH."; exit 1; }

echo "Building the extension…"
(cd "$ROOT" && npm run --silent package >/dev/null)
VSIX="$ROOT/metaharness-$(node -p "require('$ROOT/package.json').version").vsix"

mkdir -p "$SANDBOX/user-data/User" "$SANDBOX/extensions" "$SANDBOX/home" "$SANDBOX/repos"

# Settings for the sandbox profile only.
cat > "$SANDBOX/user-data/User/settings.json" <<JSON
{
  "metaharness.home": "$SANDBOX/home",
  "metaharness.revealOnStartup": true,
  "security.workspace.trust.enabled": false,
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
  "update.mode": "none",
  "extensions.autoUpdate": false,
  "telemetry.telemetryLevel": "off",
  "window.title": "Meta-Harness sandbox — \${rootName}",
  "workbench.colorCustomizations": {
    "titleBar.activeBackground": "#cfe3d5",
    "titleBar.activeForeground": "#1d2a23",
    "titleBar.inactiveBackground": "#dfece3",
    "titleBar.inactiveForeground": "#4d6155"
  }
}
JSON

# Two small demo repos to register as projects and give tasks to.
make_repo() {
  local dir="$SANDBOX/repos/$1"
  [[ -d "$dir/.git" ]] && return
  mkdir -p "$dir"
  (
    cd "$dir"
    git init -q -b main
    git config user.name "Sandbox"
    git config user.email "sandbox@localhost"
    "$2"
    git add -A
    git commit -q -m "Initial commit"
  )
}

notes_app() {
  cat > README.md <<'MD'
# notes-app

A tiny command-line notes tool.

    node notes.js add "buy milk"
    node notes.js list

Task ideas for an agent:
- Add a `remove <n>` command.
- Add a `--json` flag to `list`.
- Write tests for notes.js using node:test.
MD
  cat > notes.js <<'JS'
const fs = require('fs');
const FILE = __dirname + '/notes.json';

function load() {
  return fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
}

function save(notes) {
  fs.writeFileSync(FILE, JSON.stringify(notes, null, 2));
}

const [cmd, ...rest] = process.argv.slice(2);
const notes = load();
if (cmd === 'add') {
  notes.push({ text: rest.join(' '), at: new Date().toISOString() });
  save(notes);
  console.log(`Added note ${notes.length}`);
} else if (cmd === 'list') {
  notes.forEach((n, i) => console.log(`${i + 1}. ${n.text}`));
} else {
  console.log('Usage: node notes.js add <text> | list');
}
JS
  printf 'notes.json\n' > .gitignore
}

unit_convert() {
  cat > README.md <<'MD'
# unit-convert

Converts between a few units.

    python3 convert.py 10 km mi

Task ideas for an agent:
- Add Celsius and Fahrenheit.
- Print a helpful error for unknown units instead of a traceback.
- Add tests with unittest.
MD
  cat > convert.py <<'PY'
import sys

TO_METERS = {"m": 1.0, "km": 1000.0, "mi": 1609.344, "ft": 0.3048}


def convert(value: float, src: str, dst: str) -> float:
    return value * TO_METERS[src] / TO_METERS[dst]


if __name__ == "__main__":
    value, src, dst = float(sys.argv[1]), sys.argv[2], sys.argv[3]
    print(f"{convert(value, src, dst):.3f} {dst}")
PY
}

make_repo notes-app notes_app
make_repo unit-convert unit_convert

echo "Installing into the sandbox…"
"$CODE" --user-data-dir "$SANDBOX/user-data" --extensions-dir "$SANDBOX/extensions" \
  --install-extension "$VSIX" --force >/dev/null

echo "Opening the sandbox window…"
"$CODE" --user-data-dir "$SANDBOX/user-data" --extensions-dir "$SANDBOX/extensions" \
  --disable-workspace-trust --new-window "$SANDBOX/repos"

cat <<TXT

Sandbox ready: $SANDBOX
  Demo repos:  $SANDBOX/repos/notes-app, $SANDBOX/repos/unit-convert
  If the sandbox window was already open, run "Developer: Reload Window" in it
  to pick up the new build.
TXT
