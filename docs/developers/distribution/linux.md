# Headless play on Linux and WSL

This walkthrough runs [headless self-play](../vox-agents/agents/strategists/game-session.md#headless-self-play) on Ubuntu 24.04 LTS x86-64 or WSL2. You export one folder on Windows, copy it over, run a one-time setup, and then start games with one command. After local setup the Linux machine needs no checkout, Windows machine, Steam, Civ V install, GPU, display or Xvfb.

```mermaid
flowchart LR
    Export["Windows: npm run package:linux"] --> Folder["scripts/dist/vox-deorum-linux"]
    Folder -->|copy| Setup["Linux: bash setup.sh (once, online)"]
    Folder -->|copy| Image["Docker build: Docker or Apptainer batches"]
    Setup --> Run["scripts/vox-deorum.sh strategist ... --headless"]
```

Only the game server runs under Wine. Bridge, MCP and Vox Agents run as native Linux Node processes. Bridge connects to the game over loopback TCP. The launcher picks the port and instance name for each run. The folder runs one game at a time and supports built-in AI and LLM strategists. It does not support human seats, `--wait` or visual production.

## 1. Export on Windows

You need a working Windows checkout ([Setup](setup.md)) with Civ V and the mods installed.

1. Build the Release standalone server. From PowerShell in the checkout:

   ```powershell
   cd civ5-dll
   .\build_vd.cmd --release
   cd ..
   ```

   By default, check for `temp\vp64\release\bin\VP64Server.exe`. To build while a local game is running, set `$env:VD_BUILD_DIR = "$PWD\temp\vp64-autoplay"` at the checkout root before step 1. Use an absolute path and keep it set for the game data fingerprint and Linux export. The package always uses the standard folder layout.

2. Start Civ V once with Community Patch, Vox Populi and Vox Deorum enabled in **Mods**, reach the mod menu, then exit. Civ V records this mod selection in its database. The export reads the installed mods and game files and builds its own game data; it does not copy the desktop cache.

   To choose the mods without starting Civ V, set `VD_GAMEDATA_MODS` to their IDs instead, as described in [Choosing the mods](../vox-agents/agents/strategists/game-session.md#choosing-the-mods). Keep it set through export.

3. Export:

   ```powershell
   npm run package:linux
   ```

   `package:linux` runs `npm run build:all` first. If that fails, fix the build before looking for exporter messages. The exporter groups prerequisite errors with fixes such as `Fix: cd civ5-dll; .\build_vd.cmd --release`. A later game data build may report just one error. Check mod selection, database and file access, and whether the Release server supports database-only mode.

   The exporter stages and validates the folder before replacing a previous export. Staging failures leave the old copy intact. Look for `Wrote <checkout>\scripts\dist\vox-deorum-linux`.

The [export allowlist](../../../vox-agents/src/portable/export.ts) includes:

- Compiled services, prompts, Lua, MCP strategy tables and tool cache, patches, optional UI and newspaper assets, and the checkout commit in `version.json`.
- Bridge and MCP settings, `vox-agents/.env.default` and the key-free `vox-agents/configs/self-play.json` from Git `HEAD`, ignoring local edits to those defaults.
- Manifest-checked server binaries, DLLs, game assets and selected mod scripts. `temp/gamedata/current.json` names the build in `temp/gamedata/<fingerprint>/` with `Civ5DebugDatabase.db`, `Localization-Merged.db`, `manifest.json` and `build.log`.

The export excludes `civ5save.exe`, symbols, `.env`, local config overrides, other session configs, seating progress, telemetry, logs from play, saves, desktop caches, store locks and `node_modules`.

## 2. Copy the folder

Use the Linux filesystem (avoid `/mnt/c`) and a path with only ASCII characters. The examples use `~/vox-deorum`, which must not exist yet; otherwise `cp -r` puts the folder inside it.

**WSL2.** Inside the WSL terminal, with the checkout on drive F: (change the path to yours):

```bash
cp -r "/mnt/f/vox-deorum/scripts/dist/vox-deorum-linux" ~/vox-deorum
cd ~/vox-deorum
```

**Another Linux machine.** On Windows, pack the folder, then copy it with any tool you use, such as `scp`:

```powershell
tar -czf vox-deorum-linux.tar.gz -C scripts\dist vox-deorum-linux
```

On Linux:

```bash
mkdir -p ~/vox-deorum && tar -xzf vox-deorum-linux.tar.gz -C ~/vox-deorum --strip-components=1
cd ~/vox-deorum
```

Check that `ls` shows `setup.sh`, `scripts`, `game`, `temp` and the three service folders. For Docker or Apptainer, continue at [Container batches](#container-batches). For local games, stay in the copied folder.

## 3. Install system packages and run setup

Install Node.js 22.23.3 or newer and 64-bit Wine. VP64 uses Wine's built-in C++ runtime. Ubuntu 24.04's default `nodejs` package is too old for setup. Use NodeSource on Ubuntu 24.04, including under WSL2, and check the installed versions:

```bash
sudo apt update
sudo apt install -y curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt update
sudo apt install -y nodejs
sudo apt install -y --no-install-recommends wine wine64
node -v
WINEDEBUG=-all wine --version
```

Check for Node `v22.23.3` or later and a Wine version. Then run setup once, online, from the copied folder:

```bash
bash setup.sh
```

Setup checks x86-64, Node, npm, `wine`, `wineserver` and `winepath`. It runs `npm ci --omit=dev --no-audit --no-fund` and `chmod +x setup.sh scripts/vox-deorum.sh`, then prepares a private 64-bit Wine prefix in `.wine` without a display. The Windows mutex package is optional.

Validation checks path conversion, required files, the shipped build pointer and fingerprint, manifest save list and Vox Deorum markers. It tests SQLite and DuckDB and imports other runtime modules.

Look for `Setup finished.` and an absolute launch command like `/home/me/vox-deorum/scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 2`. You can rerun setup. Later launches install and compile nothing.

## 4. Built-in AI self-play and repetition

```bash
scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 2
```

From elsewhere, use the absolute script path. Linux accepts the same strategist arguments as `scripts\vox-deorum.cmd`, strips `--keep-open` and starts the Node scripts directly. Look for these fragments:

1. `[INFO] Game link: loopback TCP port <port>, instance vd-<hex>`
2. `Started Bridge Service (PID`, `Started MCP Server (PID`, `Started Vox Agents (PID`, then `All services started.` The PID lines report process starts. The launcher waits for readiness only for Bridge and MCP.
3. Vox Agents' console log: `Starting VP64 in .../temp/runs/vd-...`, then turns advancing.
4. At the first victory, a new game starts with a different game ID. After the second game, `All services stopped.` and the shell prompt returns with exit code 0 (`echo $?`).

In `mcp-server/archive/self-play/`, look for `<gameID>_<timestamp>.Civ5Save` and `<gameID>_<timestamp>.db` per game. Timestamps can differ. Any `<gameID>-player-<N>.db` files are seat telemetry. Omit `--repetition 2` for the configured 1,000 games.

For large batches, add a `retention` section to the config to keep only a summary and the files you choose from each game. For example, `"retention": { "rlRecording": true }` leaves `<gameID>.json`, the final save and `<gameID>.zip` per game in `mcp-server/archive/self-play` and removes the game's other files. See [Keep selected files per game](../vox-agents/agents/strategists/game-session.md#keep-selected-files-per-game) for the options and what a failed game keeps.

Keys work as on Windows: **Ctrl+A** stops after the current game, **Ctrl+P** pauses or resumes, and **Ctrl+C** stops everything in order. A second Ctrl+C force-stops Vox Agents.

## 5. Save, resume and recovery

Each game rotates through five numbered autosave slots and a victory save in `Documents/My Games/Sid Meier's Civilization 5/ModdedSaves/single/auto`. For a transfer, put the playable save in `ModdedSaves/single` and make sure it is newest.

**Resume.** `--load` picks the newest nonempty save by modification time under `single`, skipping victory copies and numbered slots with a matching VD victory. Start a separate game after step 4:

```bash
scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 1
```

Wait for **this game** to write a numbered checkpoint in `auto`. In a second terminal, use `ls -lt` there to find a `VD-<new UUID>-<number>.Civ5Save` written after launch. Ignore the slots from step 4. Press Ctrl+C in the game terminal and wait for shutdown. Then run:

```bash
scripts/vox-deorum.sh strategist --config self-play.json --headless --load --repetition 1
```

Expected: the log shows `Starting VP64` with a `loadSave` path, and play continues from that save's turn.

Saves and recovery checkpoints from a game started on this export keep its mod list and pass the mod check. If the save header's mod IDs or versions differ from the shipped build, look for `Game data:`. Export and copy a build with the matching mods or start a new game. Changing Civ V's Mods menu alone cannot update a Linux copy.

**Crash recovery.** While the resumed game is active and has written a numbered checkpoint of its own, run this in a second terminal in the same folder. It stops **every process in this folder's private Wine prefix**.

```bash
WINEPREFIX="$PWD/.wine" wineserver -k
```

Look for `Game process crashed with exit code:` followed by the code, then `Attempting game recovery (attempt 1/3)` on the first recovery. Check that play resumes from the latest checkpoint.

A newly started game with no checkpoint retries fresh with the same seeds only if at most one turn has passed since its start turn, which can be later than zero. Each recovery uses one attempt. Each new turn reduces the used count by 0.5, down to zero. If a crash finds three or more attempts already used, the session stops. A restart can fail earlier. See [Crash recovery](../vox-agents/agents/strategists/game-session.md#crash-recovery).

## 6. LLM strategist play

1. Edit your provider key (copy the template only if needed), for example `OPENAI_API_KEY=...`:

   ```bash
   cp -n vox-agents/.env.default vox-agents/.env
   nano vox-agents/.env
   ```

2. Create or edit `vox-agents/config.json`. Merge the following example into any existing settings, choosing a [model](../vox-agents/models/configuration.md#the-config-file) available to your account: `{ "llms": { "default": "openai/gpt-5-mini" } }`.

3. Create or edit `vox-agents/configs/llm-play.json` to give seat 1 to the LLM and leave the rest to built-in AI. Preserve any existing custom settings.

   ```json
   {
     "name": "llm-play", "type": "strategist", "autoPlay": true, "repetition": 1,
     "llmPlayers": { "1": { "strategist": "simple-strategist" } }
   }
   ```

   ```bash
   scripts/vox-deorum.sh strategist --config llm-play.json --headless --repetition 1
   ```

Check the Vox Agents logs for player 1 calling the model. The Wine environment excludes provider keys.

## 7. Archives, recordings, shutdown and updates

| What | Where, relative to the folder |
| --- | --- |
| Archived games, unnamed runs | `mcp-server/archive/<config name>` |
| Game summaries, with `retention` | `mcp-server/archive/<config name>/<gameID>.json`, beside the files the config keeps |
| Files produced before a local named or retained game failed | Its run folders in `temp/runs/vd-*`, its saves in `Documents/My Games/Sid Meier's Civilization 5/ModdedSaves/single/auto` and its archive copies in `mcp-server/data/<gameID>-archive-*` |
| RL recordings, when `retention.rlRecording` is `true` | `Documents/My Games/Sid Meier's Civilization 5/VoxDeorumRL` while a game runs, then packaged into the archive |
| Saves | `Documents/My Games/Sid Meier's Civilization 5/ModdedSaves/single` |
| Launcher log | `logs/launcher.log` |
| Bridge and MCP console output | `logs/bridge-service.out.log`, `logs/mcp-server.out.log` |
| Service logs | `bridge-service/logs`, `mcp-server/logs`, `vox-agents/logs` |
| Telemetry | `vox-agents/telemetry` |
| Crash diagnostics of the server | `temp/runs/vd-*` |

RL capture defaults to off. For a local named worker, `VD_AUTOPLAY_DIR` selects the shared experiment directory for [published games](#results-and-retries). Working files stay local.

**Clean shutdown.** Press Ctrl+C once and wait for `All services stopped.` The launcher stops Vox Agents first, which closes the game. It then confirms that nothing is left in the folder's Wine prefix before it stops MCP and Bridge. It never stops Wine programs outside this folder.

### Updating

There is no updater. After changing mods, game files or the Release server, stop play, [export again](#1-export-on-windows) and copy to a fresh location such as `~/vox-deorum-new`. For containers, rebuild the private image from the fresh export and convert it again for Apptainer.

For local play, copy your configs and seating progress from `vox-agents/configs/` without lock files. The commands below skip existing settings, including the fresh `self-play.json`, and copy the contents of each data directory into its counterpart. Keep the new game files, binaries and `temp/gamedata`.

```bash
cd ~/vox-deorum-new
OLD=~/vox-deorum
U="Documents/My Games/Sid Meier's Civilization 5"
cp -n "$OLD"/vox-agents/configs/*.json vox-agents/configs/
for file in .env config.json; do
  if [ -f "$OLD/vox-agents/$file" ]; then cp -n "$OLD/vox-agents/$file" vox-agents/; fi
done
for path in mcp-server/data mcp-server/archive vox-agents/telemetry "$U/ModdedSaves" "$U/VoxDeorumRL"; do
  if [ -d "$OLD/$path" ]; then
    mkdir -p "$path" && cp -r "$OLD/$path/." "$path/"
  fi
done
diff "$OLD/bridge-service/config.json" bridge-service/config.json
diff "$OLD/mcp-server/config.json" mcp-server/config.json
diff "$OLD/vox-agents/configs/self-play.json" vox-agents/configs/self-play.json
```

Merge your custom settings into the fresh defaults. Check for copy errors and compare the transferred files, including optional settings and credentials. Rerun [setup](#3-install-system-packages-and-run-setup) and test play before deleting the old copy.

## Container batches

Use a fresh export on x86-64 Linux or WSL. From the copied folder, build once with Docker while online. The image built from a fresh export contains no provider keys. Keep the image private because it includes your local game files. Skip `setup.sh`.

```bash
docker build -t vd-auto:local .
bash run-batch.sh docker 10
```

This runs ten sequential built-in AI games. Each **anonymous worker** gets its own count and prints `Batch output: /results/batch.*`. Docker disables external networking for anonymous jobs. Apptainer uses host networking. Clear any `APPTAINERENV_` and `SINGULARITYENV_` overrides before anonymous Apptainer jobs: the launcher clears them only for named jobs.

For Apptainer, convert the same image on a machine with both tools:

```bash
apptainer build vd-auto.sif docker-daemon:vd-auto:local
bash run-batch.sh apptainer 10
```

On a cluster, copy just `vd-auto.sif` and `run-batch.sh` into the job directory. Set `TMPDIR` to writable node-local scratch (default `/tmp`); budget at least 2 GiB per worker and check actual usage. Workers have private temporary directories, Wine prefixes and event sockets. Linux assigns service ports. Choose a parallel example:

```bash
# Slurm: four five-game tasks, at most two at once
sbatch --array=0-3%2 --wrap='bash run-batch.sh apptainer 5'
# Local Docker: four workers with five games each
seq 4 | xargs -P 4 -I{} bash -c 'bash run-batch.sh docker 5 >worker-{}.log 2>&1'
```

Omit the seed for varied games. To reproduce one starting position, pass `sync:map` after the count, for example `bash run-batch.sh docker 1 2711673248:3991659078`. For RL recordings, use a named experiment with `"retention": {"rlRecording": true}` in its config. Add `--recordings DIR` to [publish them into their own folder](#publish-recordings-to-their-own-folder).

For named Docker workers, the VDRL launcher on WSL sets `VD_WORKER_CPUSET` per worker. The script passes it to Docker as `--cpuset-cpus`, for example `0,2`. Leave it unset for unrestricted placement when starting a worker directly.

### Tracking runtime

The image includes Node, Wine and the exported game and data build. Building also needs network access to install `wandb` in the separate Python environment at `/opt/vd-python`. Games do not use it. Keep the W&B key outside the image. See “Tracking on Puma” in the sibling `vox-deorum-rl` project's `docs/deployment/autoplay.md`.

### Share one experiment across workers

A **named experiment** shares one total across workers. From the same shared working directory, start one command per worker with the same name, config and repetition. For example, copy `vox-agents/configs/self-play.json` to a new `play.json` and choose either runtime for 1,000 games:

```bash
bash run-batch.sh docker --name hard-ai --config ./play.json --repetition 1000
bash run-batch.sh apptainer --name hard-ai --config ./play.json --repetition 1000
```

For a separate 20-game experiment shared by four Docker workers:

```bash
seq 4 | xargs -P 4 -I{} bash -c 'bash run-batch.sh docker --name short-ai --config ./play.json --repetition 20 >worker-{}.log 2>&1'
```

Omit `--repetition` for the config's `repetition` or use `auto` for one shared seating and seed cycle. Override seeds with `--seed SYNC:MAP`. Override the default `vd-auto:local` or `vd-auto.sif` with `--image`, for example `--image /data/images/vd-auto.sif`.

### Publish recordings to their own folder

A published recording, `<gameID>.zip`, sits beside its game in the experiment. A named run can publish recordings into a folder of their own instead, for example the one training preparation reads:

```bash
bash run-batch.sh docker --name hard-ai --config ./play.json --recordings /data/recordings
```

The launcher creates the folder, mounts it at `/recordings` and checks it from inside the image before any game. Each completed recording then goes there, and the experiment holds no ZIP or link to it. The summary and other selected files stay in the experiment.

| Launch check fails because | Fix |
| --- | --- |
| The folder cannot be written | Fix its permissions |
| The image was built before recording publication | Export, build the image again and rerun |
| The container does not see the folder's files | Use a folder the runtime can see, or run with Apptainer |

Publication writes `<gameID>.zip.partial`, flushes it and renames it, so a reader that takes only `.zip` files never sees half a recording. Publishing the same recording again succeeds. A different file already under that name is left as it is. When publication fails, the game does not count, and the worker logs the file and cause, plays on and exits with a failure status. An installed recording stays, even if the worker stops before the game counts.

### Mounts and permissions

Workers need write access to `./results` (mounted at `/results`), the `--recordings` folder when given (mounted at `/recordings`), local scratch and closely synchronized clocks. Docker uses your UID and GID. Named runs require exclusive file creation and atomic file rename on shared storage. The worker must be able to read the host config, mounted read-only at `/opt/vd-config.json` and copied into its private `vox-agents/configs/`.

### Provider settings and network

Anonymous runs request no provider settings. The launcher explicitly forwards only nonempty values of these settings to named workers, even with built-in AI:

- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `CHUTES_API_KEY`, `SYNTHETIC_API_KEY`, `OPENROUTER_API_KEY`
- `OPENAI_COMPATIBLE_URL`, `OPENAI_COMPATIBLE_API_KEY`, `LLM_FIRST_TOKEN_TIMEOUT_MS`, `LLM_STREAM_TIMEOUT_MS`

Docker gets `-e NAME`; Apptainer gets `APPTAINERENV_NAME` through `--cleanenv`. The launcher passes values through the environment, leaving them out of command arguments. Treat worker environments and logs as sensitive. The list excludes `WANDB_API_KEY`, Codex login settings, Vertex settings (`GOOGLE_GENAI_USE_VERTEXAI`, `GOOGLE_VERTEX_BASE_URL`), `TYPESAFE_AI_API_KEY` and AWS Bedrock credentials.

| Provider settings | Docker network | Apptainer network |
| --- | --- | --- |
| None, only empty values, or only the two timeouts | Off | Host |
| Any nonempty listed API key, such as `OPENAI_API_KEY` | On | Host |
| Nonempty `OPENAI_COMPATIBLE_URL`, even without a key | On | Host |

For an LLM experiment, export `OPENAI_API_KEY` in your shell and specify an available model for each LLM seat in the host config, since the image lacks your local `config.json`:

```bash
bash run-batch.sh docker --name llm --config ./llm-play.json
```

For a keyless server, `OPENAI_COMPATIBLE_URL=http://models:11434/v1` alone enables Docker networking. Use a container-reachable address: Docker's `127.0.0.1` refers to the container. With Apptainer, `http://127.0.0.1:11434/v1` reaches the host.

### Stopping workers

Use Ctrl+C or SIGTERM and wait for exit. Docker forwards the signal and waits. For Apptainer, signal the whole process group as terminal Ctrl+C does. For example, use `kill -TERM -- -PID` if the launcher leads its background process group in an interactive shell. SIGTERM to Bash alone takes effect only after Apptainer exits. The launcher then removes its scratch.

### Results and retries

**Anonymous:** Under each `results/batch.*`, check `mcp-server/archive/self-play/` for completed games and `temp/runs/vd-*/turn-times.tsv` for progress. [Logs and saves](#7-archives-recordings-shutdown-and-updates) use the same relative paths. Stopping preserves these files. Relaunching creates a new batch.

**Named:** `--name hard-ai` selects one directory under `results/`. The config's JSON `name` still determines the archive path, for example:

```text
results/hard-ai/seating.json
results/hard-ai/mcp-server/archive/self-play/<gameID>_<timestamp>.db
```

Follow progress in `results/hard-ai/seating.json` while workers run. Check entry and exit counts such as `Experiment "hard-ai": 600/1000 completed, 32 in play, 0 given up` and watch for failures. A game counts once the file named by `gameFile` appears, even if the worker dies before marking the place complete. Temporary copies in `staging/` do not count. Without `retention`, expect the game database, final seat snapshots and victory save. See [Named headless workers](../vox-agents/agents/strategists/game-session.md#named-headless-workers) for publication and [Keep selected files per game](../vox-agents/agents/strategists/game-session.md#keep-selected-files-per-game) for summaries and file selection.

Named container workers discard private scratch on normal exit, including failed-game files, logs, turn times and unpublished recordings. To continue, reuse the same name and config with any worker count. Config changes are not checked. Increase `--repetition` to extend the total; completed games still count.

**Claims and lost workers.** A worker claims a place in the experiment for each game and renews the claim every minute. A claim not renewed for five minutes is abandoned: the next worker looking for work checks whether its game was already published, and otherwise counts one failure and retries the game from scratch unless the place has reached five failures. At five failures it reports the place as given up. If a worker disappears and you submit the same command again before five minutes pass, the new workers can play free places but may exit with the abandoned game still in play. Run the command again after the claim expires to retry it.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `wine not found` or `winepath not found` during setup | Run the install commands in step 3. If WineHQ installed the tools there, add `/opt/wine-stable/bin` to `PATH`. |
| `npm ci` fails while building `better-sqlite3` | Check whether npm fell back to compiling from source. Run `sudo apt install -y build-essential python3`, then `bash setup.sh` again. |
| `Setup has not finished` when launching | Run `bash setup.sh` in the folder. |
| `Another launcher is using this folder` | Stop that launcher with Ctrl+C in its terminal. Only one launcher can use a folder at a time. |
| `Stopping processes left by a launcher that did not shut down` | An earlier launcher was killed while its services ran. The new launcher stops them before it touches the game; nothing to do. |
| `Processes from an earlier launch are still running` | Run the `kill -9` command the message names, then start again. |
| `Vox Agents (PID n) could not be stopped` | The launcher left the prefix alone because Vox Agents might restart the game. Start the launcher again; it stops both first. |
| `Start headless games on Linux with scripts/vox-deorum.sh` | Vox Agents was started directly. Use the launcher, which owns the Wine prefix. |
| `Missing ...`, `The shipped game data build ... is incomplete`, or `Fix: Export the folder again` | The copy is incomplete or its shipped game data build is missing or inconsistent. Export again on Windows with `npm run package:linux` and copy the whole folder over. See [Updating](#updating). |
| `Bridge Service exited during startup` | Read `logs/bridge-service.out.log`. Another program may be using port 5000 (`ss -ltnp | grep 5000`). The same applies to MCP on port 4000. |
| The game never connects | Read `vox-agents/logs` and the newest `temp/runs/vd-*` folder. Check that `.wine` was created by this folder's setup. |
| `Cannot confirm that the game stopped` | Run `WINEPREFIX="$PWD/.wine" wineserver -k` in the folder, then start again. |

## Assumptions only a Linux run confirms

- [Setup](#3-install-system-packages-and-run-setup) finds suitable packages, loads native modules and prepares Wine without a display.
- [Self-play](#4-built-in-ai-self-play-and-repetition) advances turns, archives both games and shuts down cleanly.
- [Resume and recovery](#5-save-resume-and-recovery) continue from the expected checkpoints.
- For [containers](#container-batches), check scratch capacity, shared output and retries under your scheduler.

Ordinary play alone cannot verify how Linux releases a launcher lock or how the launcher identifies orphaned services. See the [Linux supervisor](../../../vox-agents/src/portable/supervisor.ts).
