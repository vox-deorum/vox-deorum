#!/usr/bin/env bash
# One container runs one sequential batch. Keep mutable state off the read-only image.
set -euo pipefail
if [[ $# -lt 1 || $# -gt 2 || ! $1 =~ ^[1-9][0-9]{0,8}$ ]]; then
  echo "Usage: batch.sh GAME_COUNT [SYNC_SEED:MAP_SEED]" >&2
  exit 2
fi
if ! mountpoint -q /results || [[ ! -w /results ]]; then
  echo "Bind a writable output directory to /results." >&2
  exit 2
fi

work=$(mktemp -d /tmp/vd.XXXXXXXX)
out=$(mktemp -d /results/batch.XXXXXXXX)
echo "Batch output: $out"
cd "$work"
cp -R /opt/vd/{bridge-service,mcp-server,vox-agents,Documents,scripts,temp,version.json,package.json} .
ln -s /opt/vd/{node_modules,game,docs} .
userdir="Documents/My Games/Sid Meier's Civilization 5"
for path in logs bridge-service/logs mcp-server/{logs,archive,data} vox-agents/{logs,telemetry} temp/runs \
            "$userdir/ModdedSaves" "$userdir/VoxDeorumRL"; do
  mkdir -p "$out/$path"
  ln -s "$out/$path" "$path"
done
cp version.json "$out/"

# Wine needs a private writable home and a prefix owned by the calling UID.
export HOME="$work" WINEPREFIX="$work/.wine" WINEARCH=win64 WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml="
unset DISPLAY WAYLAND_DISPLAY
wine wineboot --init
wineserver -w

# Apptainer shares host TCP ports even with a private /tmp.
export PORT=0 MCP_PORT=0 WEBUI_PORT=0 WEBUI_ENABLED=false
args=(strategist --config self-play.json --headless --repetition "$1")
if [[ $# == 2 ]]; then args+=(--seed "$2"); fi
exec bash scripts/vox-deorum.sh "${args[@]}"
