#!/usr/bin/env bash
# Vox Deorum launcher for the exported Linux folder. Takes the same arguments as
# scripts\vox-deorum.cmd, for example:
#   scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 2
set -euo pipefail

SCRIPT="$(readlink -f "${BASH_SOURCE[0]}")"
ROOT="$(cd "$(dirname "$SCRIPT")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js not found. Install it, then run: bash \"$ROOT/setup.sh\"" >&2
  exit 1
fi

exec node "$ROOT/vox-agents/dist/portable/supervisor.js" "$@"
