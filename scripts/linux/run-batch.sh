#!/usr/bin/env bash
# Host launcher for one container worker. Run several copies to parallelize anonymous batches or share a named experiment.
set -euo pipefail

# Print launcher usage.
usage() {
  echo "Usage: bash run-batch.sh docker|apptainer GAME_COUNT [SYNC_SEED:MAP_SEED]" >&2
  echo "       bash run-batch.sh docker|apptainer --name EXPERIMENT --config FILE [--repetition COUNT|auto] [--seed SYNC_SEED:MAP_SEED] [--image IMAGE]" >&2
}

# Provider settings Vox Agents reads from its environment. Named workers receive the nonempty ones by name only,
# so their values never appear in arguments or logs.
provider_settings=(OPENAI_API_KEY ANTHROPIC_API_KEY GOOGLE_GENERATIVE_AI_API_KEY CHUTES_API_KEY SYNTHETIC_API_KEY
  OPENROUTER_API_KEY OPENAI_COMPATIBLE_URL OPENAI_COMPATIBLE_API_KEY LLM_FIRST_TOKEN_TIMEOUT_MS LLM_STREAM_TIMEOUT_MS)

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
image=''
providers=()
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
      --image) [[ $# -ge 2 ]] || { usage; exit 2; }; image=$2; shift 2 ;;
      *) usage; exit 2 ;;
    esac
  done
  for setting in "${provider_settings[@]}"; do
    if [[ -n ${!setting:-} ]]; then providers+=("$setting"); fi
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
    # A nonempty API key or compatible URL means a seat may call its model provider, so the worker goes online.
    network=(--network none)
    forward=()
    for setting in "${providers[@]}"; do
      forward+=(-e "$setting")
      if [[ $setting == *_API_KEY || $setting == OPENAI_COMPATIBLE_URL ]]; then network=(); fi
    done
    # Stay attached so a stop signal reaches the container and the launcher exits only after it does.
    exec docker run --rm --init "${network[@]}" --stop-timeout 60 \
      --user "$(id -u):$(id -g)" -v "$PWD/results:/results" \
      -v "$config_path:/opt/vd-config.json:ro" \
      -e "VD_CONFIG_NAME=$config_name" "${forward[@]}" \
      -e VOX_RL_CAPTURE "${image:-vd-auto:local}" "${args[@]}"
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
  # --cleanenv still passes APPTAINERENV_ and legacy SINGULARITYENV_ variables, without the values appearing in the
  # arguments. Any set for other work are dropped, so the worker receives only the listed nonempty settings.
  for setting in ${!APPTAINERENV_@} ${!SINGULARITYENV_@}; do unset "$setting"; done
  for setting in "${providers[@]}"; do export "APPTAINERENV_$setting=${!setting}"; done
  # A stop signal to the process group also reaches apptainer. Bash runs these traps after apptainer exits, and the
  # EXIT trap then removes the scratch before the launcher ends.
  trap 'exit 143' TERM
  trap 'exit 130' INT
  apptainer run --containall --cleanenv --workdir "$scratch" \
    --bind "$PWD/results:/results" \
    --bind "$config_path:/opt/vd-config.json:ro" \
    --env "VD_CONFIG_NAME=$config_name" \
    --env "VOX_RL_CAPTURE=${VOX_RL_CAPTURE:-0}" "${image:-vd-auto.sif}" "${args[@]}"
else
  apptainer run --containall --cleanenv --workdir "$scratch" \
    --bind "$PWD/results:/results" --env "VOX_RL_CAPTURE=${VOX_RL_CAPTURE:-0}" vd-auto.sif "$@"
fi
