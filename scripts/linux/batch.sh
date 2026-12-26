#!/usr/bin/env bash
# One container runs one sequential batch or one worker of a named experiment. Keep mutable state off the read-only image.
set -euo pipefail

# Print batch usage.
usage() {
  echo "Usage: batch.sh GAME_COUNT [SYNC_SEED:MAP_SEED]" >&2
  echo "       batch.sh --name EXPERIMENT --config FILE [--repetition COUNT|auto] [--seed SYNC_SEED:MAP_SEED] [--recordings DIR]" >&2
}

if [[ $# -lt 1 ]]; then
  usage
  exit 2
fi
name=''
config=''
repetition=''
seed=''
config_name=''
recordings=''
if [[ $1 == --* ]]; then
  while [[ $# -gt 0 ]]; do
    case $1 in
      --name) [[ $# -ge 2 ]] || { usage; exit 2; }; name=$2; shift 2 ;;
      --config) [[ $# -ge 2 ]] || { usage; exit 2; }; config=$2; shift 2 ;;
      --repetition) [[ $# -ge 2 ]] || { usage; exit 2; }; repetition=$2; shift 2 ;;
      --seed) [[ $# -ge 2 ]] || { usage; exit 2; }; seed=$2; shift 2 ;;
      --recordings) [[ $# -ge 2 ]] || { usage; exit 2; }; recordings=$2; shift 2 ;;
      *) usage; exit 2 ;;
    esac
  done
  if [[ -z $name || -z $config ]]; then
    echo "Named runs require --name and --config." >&2
    usage
    exit 2
  fi
  if [[ $name == . || $name == .. || $name == */* || $name == *\\* ]]; then
    echo "Experiment name must be a single directory name: $name" >&2
    exit 2
  fi
  if [[ -n $repetition && $repetition != auto && ! $repetition =~ ^[1-9][0-9]{0,8}$ ]]; then
    echo "--repetition must be a positive number or auto." >&2
    exit 2
  fi
  if [[ ! -f $config || ! -r $config ]]; then
    echo "Config file is not readable: $config" >&2
    exit 2
  fi
  config_name=${VD_CONFIG_NAME:-$(basename -- "$config")}
  if [[ -z $config_name || $config_name == . || $config_name == .. || $config_name == */* || $config_name == *\\* ]]; then
    echo "Config file name is invalid: $config_name" >&2
    exit 2
  fi
else
  if [[ $# -gt 2 || ! $1 =~ ^[1-9][0-9]{0,8}$ ]]; then
    usage
    exit 2
  fi
fi
if ! mountpoint -q /results || [[ ! -w /results ]]; then
  echo "Bind a writable output directory to /results." >&2
  exit 2
fi
# With a recordings folder, Vox Agents publishes each recording there instead of into the experiment.
if [[ -n $recordings ]]; then
  if ! mountpoint -q "$recordings" || [[ ! -w $recordings ]]; then
    echo "Bind a writable recordings directory to $recordings." >&2
    exit 2
  fi
  export VD_RECORDINGS_DIR="$recordings"
else
  unset VD_RECORDINGS_DIR
fi

work=$(mktemp -d /tmp/vd.XXXXXXXX)
if [[ -n $name ]]; then
  experiment="/results/$name"
  if ! mkdir -p "$experiment" || [[ ! -w $experiment ]]; then
    echo "Cannot write experiment directory: $experiment" >&2
    exit 2
  fi
  export VD_AUTOPLAY_DIR="$experiment"
  unset VD_CONFIG_NAME
else
  out=$(mktemp -d /results/batch.XXXXXXXX)
  echo "Batch output: $out"
  unset VD_AUTOPLAY_DIR
fi
cd "$work"
# temp carries the shipped game data build and server binaries; each worker gets its own copy.
cp -R /opt/vd/{bridge-service,mcp-server,vox-agents,scripts,temp,version.json,package.json} .
ln -s /opt/vd/{node_modules,game,docs} .
userdir="Documents/My Games/Sid Meier's Civilization 5"
# The image does not ship empty Documents folders, so create the private user tree before linking.
mkdir -p "$userdir"
for path in logs bridge-service/logs mcp-server/{logs,archive,data} vox-agents/{logs,telemetry} temp/runs \
            "$userdir/ModdedSaves" "$userdir/VoxDeorumRL"; do
  if [[ -n $name ]]; then
    mkdir -p "$path"
  else
    mkdir -p "$out/$path"
    ln -s "$out/$path" "$path"
  fi
done
if [[ -n $name ]]; then
  mkdir -p vox-agents/configs
  cp -- "$config" "vox-agents/configs/$config_name"
else
  cp version.json "$out/"
fi

# Wine needs a private writable home and a prefix owned by the calling UID.
export HOME="$work" WINEPREFIX="$work/.wine" WINEARCH=win64 WINEDEBUG=-all WINEDLLOVERRIDES="mscoree,mshtml="
unset DISPLAY WAYLAND_DISPLAY
wine wineboot --init
wineserver -w

# Apptainer shares host TCP ports even with a private /tmp.
export PORT=0 MCP_PORT=0 WEBUI_PORT=0 WEBUI_ENABLED=false
if [[ -n $name ]]; then
  args=(strategist --config "$config_name" --headless)
  if [[ -n $repetition ]]; then args+=(--repetition "$repetition"); fi
  if [[ -n $seed ]]; then args+=(--seed "$seed"); fi
else
  args=(strategist --config self-play.json --headless --repetition "$1")
  if [[ $# == 2 ]]; then args+=(--seed "$2"); fi
fi
exec bash scripts/vox-deorum.sh "${args[@]}"
