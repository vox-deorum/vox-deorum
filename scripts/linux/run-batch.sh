#!/usr/bin/env bash
# Host launcher for one self-play worker. Run several copies to parallelize a batch.
set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 || ! $1 =~ ^(docker|apptainer)$ ]]; then
  echo "Usage: bash run-batch.sh docker|apptainer GAME_COUNT [SYNC_SEED:MAP_SEED]" >&2
  exit 2
fi
runtime=$1
shift
mkdir -p results
if [[ $runtime == docker ]]; then
  exec docker run --rm --init --network none --stop-timeout 60 \
    --user "$(id -u):$(id -g)" -v "$PWD/results:/results" \
    -e VOX_RL_CAPTURE vd-auto:local "$@"
fi

# The default contained /tmp can be smaller than a Wine prefix. Give each
# worker private node-local scratch and remove it after Apptainer exits.
scratch=$(mktemp -d "${TMPDIR:-/tmp}/vd-batch.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
apptainer run --containall --cleanenv --workdir "$scratch" \
  --bind "$PWD/results:/results" --env "VOX_RL_CAPTURE=${VOX_RL_CAPTURE:-0}" vd-auto.sif "$@"
