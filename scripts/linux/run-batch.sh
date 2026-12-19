#!/usr/bin/env bash
# Host launcher for one container worker. Run several copies to parallelize anonymous batches or share a named experiment.
set -euo pipefail

# Print launcher usage.
usage() {
  echo "Usage: bash run-batch.sh docker|apptainer GAME_COUNT [SYNC_SEED:MAP_SEED]" >&2
  echo "       bash run-batch.sh docker|apptainer --name EXPERIMENT --config FILE [--repetition COUNT|auto] [--seed SYNC_SEED:MAP_SEED]" >&2
}

if [[ $# -lt 2 || ! $1 =~ ^(docker|apptainer)$ ]]; then
  usage
  exit 2
fi
runtime=$1
shift

name=''
config=''
repetition=''
seed=''
config_path=''
config_name=''
args=()
named=0
if [[ $1 == --* ]]; then
  named=1
  while [[ $# -gt 0 ]]; do
    case $1 in
      --name) [[ $# -ge 2 ]] || { usage; exit 2; }; name=$2; shift 2 ;;
      --config) [[ $# -ge 2 ]] || { usage; exit 2; }; config=$2; shift 2 ;;
      --repetition) [[ $# -ge 2 ]] || { usage; exit 2; }; repetition=$2; shift 2 ;;
      --seed) [[ $# -ge 2 ]] || { usage; exit 2; }; seed=$2; shift 2 ;;
      *) usage; exit 2 ;;
    esac
  done
  if [[ -z $config || ! -f $config || ! -r $config ]]; then
    echo "Named runs require a readable --config file: ${config:-missing}" >&2
    usage
    exit 2
  fi
  config_path=$(realpath -- "$config")
  config_name=$(basename -- "$config")
  args=(--name "$name" --config /opt/vd-config.json)
  if [[ -n $repetition ]]; then args+=(--repetition "$repetition"); fi
  if [[ -n $seed ]]; then args+=(--seed "$seed"); fi
else
  if [[ $# -lt 1 || $# -gt 2 ]]; then
    usage
    exit 2
  fi
  args=("$@")
fi

mkdir -p results
if [[ $runtime == docker ]]; then
  if [[ $named == 1 ]]; then
    exec docker run --rm --init --network none --stop-timeout 60 \
      --user "$(id -u):$(id -g)" -v "$PWD/results:/results" \
      -v "$config_path:/opt/vd-config.json:ro" \
      -e "VD_CONFIG_NAME=$config_name" \
      -e VOX_RL_CAPTURE vd-auto:local "${args[@]}"
  fi
  exec docker run --rm --init --network none --stop-timeout 60 \
    --user "$(id -u):$(id -g)" -v "$PWD/results:/results" \
    -e VOX_RL_CAPTURE vd-auto:local "${args[@]}"
fi

# The default contained /tmp can be smaller than a Wine prefix. Give each
# worker private node-local scratch and remove it after Apptainer exits.
scratch=$(mktemp -d "${TMPDIR:-/tmp}/vd-batch.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
if [[ $named == 1 ]]; then
  apptainer run --containall --cleanenv --workdir "$scratch" \
    --bind "$PWD/results:/results" \
    --bind "$config_path:/opt/vd-config.json:ro" \
    --env "VD_CONFIG_NAME=$config_name" \
    --env "VOX_RL_CAPTURE=${VOX_RL_CAPTURE:-0}" vd-auto.sif "${args[@]}"
else
  apptainer run --containall --cleanenv --workdir "$scratch" \
    --bind "$PWD/results:/results" --env "VOX_RL_CAPTURE=${VOX_RL_CAPTURE:-0}" vd-auto.sif "$@"
fi
