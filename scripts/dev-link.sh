#!/usr/bin/env bash
# Make your everyday VS Code run Meta-Harness straight from this folder, so panel
# changes show up live while `npm run watch` rebuilds. Undo with --unlink (then
# reinstall the VSIX).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EXT_DIR="${VSCODE_EXTENSIONS:-$HOME/.vscode/extensions}"
VERSION="$(node -p "require('$ROOT/package.json').version")"
TARGET="$EXT_DIR/local.metaharness-$VERSION"

if [[ "${1:-}" == "--unlink" ]]; then
  [[ -L "$TARGET" ]] && rm "$TARGET" && echo "Unlinked. Reinstall with: code --install-extension metaharness-$VERSION.vsix --force"
  exit 0
fi

if [[ -e "$TARGET" && ! -L "$TARGET" ]]; then
  BACKUP="$(mktemp -d)/local.metaharness-$VERSION"
  mv "$TARGET" "$BACKUP"
  echo "Moved the installed copy to $BACKUP"
fi
ln -sfn "$ROOT" "$TARGET"
(cd "$ROOT" && node esbuild.mjs >/dev/null)
echo "Linked $TARGET -> $ROOT"
echo "Run 'npm run watch', then reload the VS Code window once."
