#!/usr/bin/env bash
# Host launcher for one container worker. Run several copies to parallelize anonymous batches or share a named experiment.
set -euo pipefail

# Print launcher usage.
usage() {
  echo "Usage: bash run-batch.sh docker|apptainer GAME_COUNT [SYNC_SEED:MAP_SEED]" >&2
  echo "       bash run-batch.sh docker|apptainer --name EXPERIMENT --config FILE [--repetition COUNT|auto] [--seed SYNC_SEED:MAP_SEED] [--image IMAGE] [--recordings DIR]" >&2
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
recordings=''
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
      --recordings) [[ $# -ge 2 && -n $2 ]] || { usage; exit 2; }; recordings=$2; shift 2 ;;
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

# Runs inside the image with the probe's file name: the image must know --recordings, see the host's folder and be
# able to write it. Exit statuses 3, 4 and 5 name which of these failed.
recordings_check='grep -qF -- "--recordings)" /opt/vd/batch.sh || exit 3
[[ -f /recordings/$1 ]] || exit 4
probe=$(mktemp /recordings/.vd-probe.XXXXXXXX) && rm -f -- "$probe" || exit 5'

# Check the recordings folder from inside the image before any game, and exit naming the fix when it cannot be used.
# It lives here because Sloth sends only this script and runs it with an image built earlier.
check_recordings() {
  local probe status=0 checked
  if ! mkdir -p -- "$recordings" || ! probe=$(mktemp "$recordings/.vd-probe.XXXXXXXX"); then
    echo "Cannot write the recordings folder $recordings. Fix the folder's permissions." >&2
    exit 2
  fi
  recordings=$(realpath -- "$recordings")
  if [[ $runtime == docker ]]; then
    checked=${image:-vd-auto:local}
    docker run --rm --network none --user "$(id -u):$(id -g)" -v "$recordings:/recordings" \
      --entrypoint /bin/bash "$checked" -c "$recordings_check" vd-check "${probe##*/}" || status=$?
  else
    checked=${image:-vd-auto.sif}
    apptainer exec --containall --cleanenv --bind "$recordings:/recordings" \
      "$checked" /bin/bash -c "$recordings_check" vd-check "${probe##*/}" || status=$?
  fi
  rm -f -- "$probe"
  case $status in
    0) return ;;
    3) echo "The image $checked was built before recording publication. Refresh the image: export, build it again and rerun." >&2 ;;
    4) echo "The container does not see the files in $recordings. Use a recordings folder $runtime can see, or run with apptainer." >&2 ;;
    5) echo "The container cannot write the recordings folder $recordings. Fix the folder's permissions." >&2 ;;
    *) echo "Could not check the recordings folder $recordings with image $checked. See the $runtime error above." >&2 ;;
  esac
  exit 2
}

# Named workers publish recordings straight into this folder when the caller gives one.
if [[ -n $recordings ]]; then
  check_recordings
  args+=(--recordings /recordings)
fi

mkdir -p results
if [[ $runtime == docker ]]; then
  if [[ $named == 1 ]]; then
    # A nonempty API key or compatible URL means a seat may call its model provider, so the worker goes online.
    online=0
    options=(-e "VD_CONFIG_NAME=$config_name")
    if [[ -n ${VD_WORKER_CPUSET:-} ]]; then options+=(--cpuset-cpus "$VD_WORKER_CPUSET"); fi
    for setting in "${provider_settings[@]}"; do
      if [[ -z ${!setting:-} ]]; then continue; fi
      options+=(-e "$setting")
      if [[ $setting == *_API_KEY || $setting == OPENAI_COMPATIBLE_URL ]]; then online=1; fi
    done
    if [[ $online == 0 ]]; then options+=(--network none); fi
    if [[ -n $recordings ]]; then options+=(-v "$recordings:/recordings"); fi
    # Stay attached so a stop signal reaches the container and the launcher exits only after it does.
    exec docker run --rm --init --stop-timeout 60 \
      --user "$(id -u):$(id -g)" -v "$PWD/results:/results" \
      -v "$config_path:/opt/vd-config.json:ro" "${options[@]}" \
      "${image:-vd-auto:local}" "${args[@]}"
  fi
  exec docker run --rm --init --network none --stop-timeout 60 \
    --user "$(id -u):$(id -g)" -v "$PWD/results:/results" \
    vd-auto:local "${args[@]}"
fi

# The default contained /tmp can be smaller than a Wine prefix. Give each
# worker private node-local scratch and remove it after Apptainer exits.
scratch=$(mktemp -d "${TMPDIR:-/tmp}/vd-batch.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
if [[ $named == 1 ]]; then
  # --cleanenv still passes APPTAINERENV_ and legacy SINGULARITYENV_ variables, without the values appearing in the
  # arguments. Any set for other work are dropped, so the worker receives only the listed nonempty settings.
  for setting in ${!APPTAINERENV_@} ${!SINGULARITYENV_@}; do unset "$setting"; done
  for setting in "${provider_settings[@]}"; do
    if [[ -n ${!setting:-} ]]; then export "APPTAINERENV_$setting=${!setting}"; fi
  done
  binds=(--bind "$PWD/results:/results")
  if [[ -n $recordings ]]; then binds+=(--bind "$recordings:/recordings"); fi
  # A stop signal to the process group also reaches apptainer. Bash runs these traps after apptainer exits, and the
  # EXIT trap then removes the scratch before the launcher ends.
  trap 'exit 143' TERM
  trap 'exit 130' INT
  apptainer run --containall --cleanenv --workdir "$scratch" \
    "${binds[@]}" \
    --bind "$config_path:/opt/vd-config.json:ro" \
    --env "VD_CONFIG_NAME=$config_name" \
    "${image:-vd-auto.sif}" "${args[@]}"
else
  apptainer run --containall --cleanenv --workdir "$scratch" \
    --bind "$PWD/results:/results" vd-auto.sif "$@"
fi
