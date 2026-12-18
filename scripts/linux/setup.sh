#!/usr/bin/env bash
# One-time setup for the exported Vox Deorum Linux folder. Run it online from anywhere:
#   bash setup.sh
# It installs production dependencies, prepares a private 64-bit Wine prefix
# and checks the folder. Launches install nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
cd "$ROOT"

say() { printf '[setup] %s\n' "$*"; }
fail() { printf '[setup] ERROR: %s\n' "$*" >&2; exit 1; }

APT_FIX="sudo apt install -y --no-install-recommends wine wine64"

say "1/4 Checking system prerequisites"
[ "$(uname -m)" = "x86_64" ] || fail "This folder needs x86-64 Linux. Found $(uname -m)."
command -v node >/dev/null 2>&1 || fail "Node.js not found. Install Node.js 22.23.3 or newer (see the walkthrough)."
node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&(b>23||(b===23&&c>=3)))?0:1)' \
  || fail "Node.js $(node -v) is too old. Install 22.23.3 or newer."
command -v npm >/dev/null 2>&1 || fail "npm not found. Install it with Node.js."
for tool in wine wineserver winepath; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool not found. Install it with: $APT_FIX"
done
say "Node $(node -v), $(WINEDEBUG=-all wine --version)"

say "2/4 Installing production dependencies"
npm ci --omit=dev --no-audit --no-fund
chmod +x setup.sh scripts/vox-deorum.sh

say "3/4 Preparing the Wine prefix in $ROOT/.wine"
export WINEPREFIX="$ROOT/.wine" WINEARCH=win64 WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml="
unset DISPLAY WAYLAND_DISPLAY
wine wineboot --init >/dev/null 2>&1 || fail "Could not initialize 64-bit Wine. Check the Wine installation: $APT_FIX"
wineserver -w || fail "wineserver did not stop after creating the prefix."

say "4/4 Checking the folder"
converted="$(winepath -w "$ROOT/game" 2>/dev/null)" || fail "winepath failed in $WINEPREFIX."
case "$converted" in
  [A-Za-z]:\\*) ;;
  *) fail "winepath could not convert $ROOT/game (got '$converted')." ;;
esac
node vox-agents/dist/portable/validate.js --runtime

say "Setup finished. Start two built-in AI games with:"
say "  $ROOT/scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 2"
