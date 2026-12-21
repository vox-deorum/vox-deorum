# Headless play on Linux and WSL

This walkthrough runs [headless self-play](../vox-agents/agents/strategists/game-session.md#headless-self-play) on Ubuntu 24.04 LTS x86-64 or WSL2. You export one folder on Windows, copy it over, run a one-time setup, and then start games with one command. After setup the Linux machine needs no checkout, Windows machine, Steam, Civ V install, GPU, display or Xvfb.

```mermaid
flowchart LR
    Export["Windows: npm run package:linux"] --> Folder["scripts/dist/vox-deorum-linux"]
    Folder -->|copy| Setup["Linux: bash setup.sh (once, online)"]
    Setup --> Run["scripts/vox-deorum.sh strategist ... --headless"]
```

Only the game server runs under Wine. Bridge, MCP and Vox Agents run as native Linux Node processes and reach the game over loopback TCP. The launcher picks the port and instance name for each run. The folder runs one game at a time and supports built-in AI and LLM strategists. It does not support human seats, `--wait` or visual production.

For automated games on Docker or Apptainer, complete steps 1 and 2 and go directly to [Container batches](#container-batches). The image includes Node, 64-bit Wine, the exported game files and the shipped game data build, plus a separate Python with `wandb` for [experiment tracking](#tracking-runtime).

## Verification commands

These are the checks to run in order. Each is explained in the numbered steps below.

| Step | Where | Command | Expected |
| --- | --- | --- | --- |
| [1](#1-export-on-windows) | Windows, checkout root | `npm run package:linux` | `Wrote ...\scripts\dist\vox-deorum-linux` |
| [3](#3-install-system-packages-and-run-setup) | Linux, folder root | `bash setup.sh` | `Setup finished.` |
| [4](#4-built-in-ai-self-play-and-repetition) | Linux, folder root | `scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 2` | Two games finish and archive, then `All services stopped.` |
| [5](#5-save-resume-and-recovery) | Linux, folder root | `scripts/vox-deorum.sh strategist --config self-play.json --headless --load --repetition 1` | The newest save resumes |
| [5](#5-save-resume-and-recovery) | Second Linux terminal, folder root | `WINEPREFIX="$PWD/.wine" wineserver -k` | The game relaunches from its last checkpoint |
| [6](#6-llm-strategist-play) | Linux, folder root | `scripts/vox-deorum.sh strategist --config llm-play.json --headless --repetition 1` | Seat 1 is played by the LLM strategist |

## 1. Export on Windows

You need a working Windows checkout ([Setup](setup.md)) and a game prepared for Windows headless play.

1. Build the Release standalone server. From PowerShell in the checkout:

   ```powershell
   cd civ5-dll
   .\build_vd.cmd --release
   cd ..
   ```

   By default, check for `temp\vp64\release\bin\VP64Server.exe`. To build while a local game is running, set `$env:VD_BUILD_DIR = "$PWD\temp\vp64-autoplay"` at the checkout root before step 1. Use an absolute path and keep it set for the game data fingerprint and Linux export. The package always uses the standard folder layout.

2. Start Civ V once with Community Patch, Vox Populi and Vox Deorum enabled in **Mods**, reach the mod menu, then exit. Civ V records this mod selection in its database. The export reads the installed mods and game files and builds its own game data; it does not copy the desktop cache.

   To choose the mods without starting Civ V, set `VD_GAMEDATA_MODS` to their IDs instead, as described in [Choosing the mods](../vox-agents/agents/strategists/game-session.md#choosing-the-mods). Like `VD_BUILD_DIR`, keep it set for the game data fingerprint and the export:

   ```powershell
   $env:VD_GAMEDATA_MODS = 'd1b6328c-ff44-4b0d-aad7-c657f83610cd,8411a7a8-dad3-4622-a18e-fcc18324c799,24923240-e4fb-4bf6-8f0e-6e5b6cf4d3c2,04c67ca5-d408-4b9e-be1b-bbc00e67fd8e'
   ```

3. Export:

   ```powershell
   npm run package:linux
   ```

   Expected: the services build, then `[INFO] Wrote <checkout>\scripts\dist\vox-deorum-linux. Copy this whole folder to Linux or WSL and run: bash setup.sh`.

   If something is missing, each `[ERROR]` line names it and the next line gives the fix, for example `Fix: cd civ5-dll; .\build_vd.cmd --release`. All missing inputs are listed in one run, including the Release build and compiled services when the VP64 install cannot be found. Game data build failures name the cause and fix, such as a mod not enabled in Civ V's Mods menu, an unreadable mod database, a refused `VD_GAMEDATA_MODS` entry, a file missing from a listed mod, a missing game file or a Release server without database-only mode. The previous export, if any, stays in place.

The export takes compiled services with their prompts, Lua scripts and MCP strategy tables (`mcp-server/docs/strategies`), the standalone game files, and the game data build in `temp/gamedata/<fingerprint>/` (`Civ5DebugDatabase.db`, `Localization-Merged.db`, `manifest.json` and `build.log`) with `temp/gamedata/current.json` naming that folder. It copies only the server binaries and DLLs recorded in the build manifest, and only the game assets and selected mod scripts recorded there, checking their bytes against it. The Release `bin` save utility `civ5save.exe` and symbols stay behind. It also adds a key-free built-in AI config as `vox-agents/configs/self-play.json`, and records the checkout's commit in `version.json` because the folder has no Git. For the remaining copied folders it takes only the expected file types: `.js` from compiled services, `.md` prompts, `.lua` scripts and `.patch` files. It never copies `.env` files, local `config.json` overrides, other configs, seating progress, telemetry, session logs, saves, desktop caches, store locks or `node_modules`.

## 2. Copy the folder

Keep the folder on the Linux filesystem, not under `/mnt/c`, and use a path with only ASCII characters. The examples use `~/vox-deorum`, which must not exist yet; otherwise `cp -r` puts the folder inside it.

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

Expected: `ls` shows `setup.sh`, `scripts`, `game`, `temp` and the three service folders.

## Container batches

Use a fresh export on x86-64 Linux or WSL. From the copied folder, build once with Docker while online. Keep the image private because it includes your local game files. Skip `setup.sh`.

```bash
docker build -t vd-auto:local .
bash run-batch.sh docker 10
```

The image copies `temp/gamedata/current.json` and the four files of the build it names, plus the Release server binaries. After changing mods, game files or the Release server on Windows, run `npm run package:linux` again and rebuild the image with the new export before running more batches.

This runs ten built-in AI games in sequence with external networking disabled. Each invocation is an independent anonymous worker: it creates a separate `results/batch.*` folder, printed at startup, and runs its own game count. Look under `mcp-server/archive/self-play/` there for the save and database per completed game. Check `temp/runs/vd-*/turn-times.tsv` for progress. [Logs and autosaves](#7-archives-recordings-shutdown-and-updates) use the same paths relative to that batch folder, because the worker links its working folders into it. Stopping a worker keeps its results. A new invocation starts a fresh batch.

For Apptainer, convert the same image on a machine with both tools:

```bash
apptainer build vd-auto.sif docker-daemon:vd-auto:local
bash run-batch.sh apptainer 10
```

On a cluster, copy just `vd-auto.sif` and `run-batch.sh` into the job directory. Set `TMPDIR` to writable local scratch with at least 2 GiB free per worker. The launcher gives each worker a private temporary directory, Wine prefix and event socket. Linux assigns the service ports. For example, submit four Slurm tasks with five games each, up to two tasks at once:

```bash
sbatch --array=0-3%2 --wrap='bash run-batch.sh apptainer 5'
```

For four local Docker workers with five games each, run:

```bash
seq 4 | xargs -P 4 -I{} bash -c 'bash run-batch.sh docker 5 >worker-{}.log 2>&1'
```

Omit the seed for varied games. To reproduce one starting position, pass `sync:map` after the count, for example `bash run-batch.sh docker 1 2711673248:3991659078`. For RL recordings, use a named experiment with `"retention": {"rlRecording": true}` in its config.

### Tracking runtime

The image also installs Ubuntu's Python 3 with `wandb` in `/opt/vd-python`, apart from the exported files, and creates the empty folders `/opt/vd-tracker` and `/opt/vd-wandb`. The games never use it. VDRL's Puma workers run their W&B tracker from the same SIF as the games, as a separate contained `apptainer exec` that receives only the W&B key, as "Tracking on Puma" in the sibling `vox-deorum-rl` checkout's `docs/deployment/autoplay.md` describes. The build installs `wandb` from PyPI, so it needs the network, and checks that `/opt/vd-python/bin/python` imports it. The image holds no W&B key. An image built before this runtime still plays games; VDRL's tracking reports it and asks for a rebuild.

### Share one experiment across workers

A named experiment plays one total game count across any number of workers, and resubmitting its name continues the same work. Run one command per worker from the folder that holds the shared `results/` directory. All workers of one experiment need the same `--name`, config file and `--repetition` value. These two commands do the same work with Docker and Apptainer:

```bash
bash run-batch.sh docker --name hard-ai --config ./play.json --repetition 1000
bash run-batch.sh apptainer --name hard-ai --config ./play.json --repetition 1000
```

One invocation starts one worker. `--repetition 1000` is the total for the experiment, not games per worker: one worker plays all 1,000 games in sequence, and 32 workers share the same 1,000 games between them. Start as many copies of the command as you want workers; for example, four Docker workers share 20 games:

```bash
seq 4 | xargs -P 4 -I{} bash -c 'bash run-batch.sh docker --name hard-ai --config ./play.json --repetition 20 >worker-{}.log 2>&1'
```

Omit `--repetition` to use the config's `repetition`, or pass `auto` for one shared seating and seed cycle. Keep the optional `--seed` override. `--name` selects a single folder directly under `results/` and leaves the config's JSON `name` alone; a config named `self-play` still archives its games under `self-play`. `--image` selects the Docker tag or SIF file, for example `--image /data/images/vd-auto.sif`; the defaults are `vd-auto:local` and `vd-auto.sif` in the current folder.

**Resume and extend.** Stop the workers and run the same command again with the same `--name` and config to continue. Completed games stay and are never played again, and unfinished games from stopped workers start again after their claims expire. The new launch can use a different number of workers. Raising `--repetition` extends the experiment; already completed games still count toward the larger total. Changing the config between launches is not checked.

**Mounts and permissions.** The launcher mounts `./results` at `/results` writable and the worker creates the one folder `results/<name>` for the experiment. Pass the host config file with `--config`; the launcher mounts that file read-only at `/opt/vd-config.json`, and the worker copies it into its private `vox-agents/configs/` folder before starting the normal headless strategist. The results filesystem must support exclusive file creation and atomic directory rename, the config file must be readable by the worker user, and workers need local scratch space and clocks close enough for claim renewal. Apptainer keeps its private node-local scratch as for anonymous runs; set `TMPDIR` to scratch with at least 2 GiB free per worker. Stopping the launcher with SIGTERM or Ctrl+C stops the worker: Docker passes the signal to the container and waits for it, and the Apptainer launcher waits for Apptainer to exit before removing its scratch. For Apptainer, the signal must reach the launcher's whole process group, as Ctrl+C in its terminal does. To send SIGTERM yourself, signal the group, for example `kill -TERM -- -PID` for a launcher started in the background of an interactive shell, where `PID` is the launcher's process ID. A SIGTERM to the Bash process alone takes effect only after Apptainer exits on its own.

**Provider keys and network.** The image holds no keys. A named worker receives the nonempty values of these provider settings from the launcher's environment, the same for built-in AI and LLM seats: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `CHUTES_API_KEY`, `SYNTHETIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_COMPATIBLE_URL`, `OPENAI_COMPATIBLE_API_KEY`, `LLM_FIRST_TOKEN_TIMEOUT_MS` and `LLM_STREAM_TIMEOUT_MS`. Other settings stay out of the worker, including `WANDB_API_KEY` (VDRL's tracker container receives it instead), the Codex login settings, the Vertex AI settings (`GOOGLE_GENAI_USE_VERTEXAI`, `GOOGLE_VERTEX_BASE_URL`), `TYPESAFE_AI_API_KEY` and AWS Bedrock credentials. Docker receives each setting as `-e NAME`, which reads the value from the launcher's environment, and Apptainer as `APPTAINERENV_NAME`, which `--cleanenv` lets through. The Apptainer launcher first drops any `APPTAINERENV_` or `SINGULARITYENV_` variables already set in the shell, so a setting exported that way for other work never reaches a named worker. Vox Agents reads them as environment variables. The values stay out of the launcher's arguments, the image, the logs, printed output and published games; the container runtime holds them in the worker's environment.

| Provider settings | Docker network | Apptainer network |
| --- | --- | --- |
| None, only empty values, or only the two timeouts | Off | Host |
| Any nonempty listed API key, such as `OPENAI_API_KEY` | On | Host |
| Nonempty `OPENAI_COMPATIBLE_URL`, even without a key | On | Host |

For example, with `OPENAI_API_KEY` exported in the shell, `bash run-batch.sh docker --name llm --config ./llm-play.json` lets the Docker worker reach OpenAI, and `OPENAI_COMPATIBLE_URL=http://models:11434/v1` alone is enough for a keyless model server. With Docker, the address must be reachable from inside the container, where `127.0.0.1` is the container itself. Apptainer shares the host's network, so there `http://127.0.0.1:11434/v1` reaches a server on the same machine. Name each LLM seat's model in the config, because the image has no local `config.json`. Anonymous runs keep Docker offline and receive no provider settings.

**Private scratch and progress.** Named workers keep their Wine prefixes, saves, run folders, service logs, game and telemetry databases and recordings on local scratch, not in `results/`. Only `seating.json` and published games reach the shared folder. The scratch and any failed-game files are removed when the worker exits; a retry starts the game fresh. Each worker logs shared progress on entry and exit, for example `Experiment "hard-ai": 600/1000 completed, 32 in play, 0 given up`, and names its failures. Progress is also in `results/hard-ai/seating.json`; per-game turn times stay in the worker's private `temp/runs/vd-*/turn-times.tsv`.

**Claims and lost workers.** A live worker renews each claim once a minute. A claim not renewed for five minutes is abandoned: the next worker looking for work checks whether its game was already published, and otherwise counts one failed attempt, reclaims the place and starts that game fresh. A place can fail up to five attempts before it is given up and reported. If a worker disappears and you submit the same command again before five minutes pass, the new workers can play free places but may exit with the abandoned game still in play. Run the command again after the claim expires to retry it.

**What counts as a game.** A game is complete only after its folder is published by the rename below. The worker copies the game's output from private scratch into a temporary folder under `results/hard-ai/staging/` without holding the seating lock. Under the lock it confirms its claim still owns the attached game ID, renames that folder into the archive without replacing an existing game folder, and records the place completed. Staging folders never count. A published folder counts even if the worker stops before updating `seating.json`; the next worker records it as completed.

With a `retention` section, the renamed folder holds the `<gameID>.json` summary and the files the section selects, as described in [Keep selected files per game](../vox-agents/agents/strategists/game-session.md#keep-selected-files-per-game). Without `retention`, it holds the full game archive: the game database, final seat snapshots and the victory save, with no summary or recording. An ordinary victory notification alone does not count because the copies can fail or the database can still be refreshed.

For experiment `hard-ai` and a config whose JSON `name` is `self-play`, the shared layout is:

```text
results/hard-ai/seating.json
results/hard-ai/mcp-server/archive/self-play/<gameID>/
```

`results/hard-ai/staging/` holds temporary copies while a worker publishes; copies left by a lost worker are removed when another worker reclaims the place.

## 3. Install system packages and run setup

Install Node.js 22.23.3 or newer and 64-bit Wine. VP64 uses Wine's built-in C++ runtime. Ubuntu's own `nodejs` package is too old, so use NodeSource. On a fresh Ubuntu 24.04 or WSL install:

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

Expected: `node -v` prints `v22.23.3` or later, and `wine --version` prints a version such as `wine-9.0`.

Then run setup once, online, from the folder:

```bash
bash setup.sh
```

Setup prints four steps:

| Step | What it does |
| --- | --- |
| `1/4` | Checks x86-64, Node, npm, `wine`, `wineserver`, and `winepath`. |
| `2/4` | Runs `npm ci --omit=dev`. Native modules download Linux builds. The Windows-only `windows-mutex-prebuilt` is optional, so its failed install is skipped. |
| `3/4` | Creates the folder's own 64-bit Wine prefix in `.wine` without a display. |
| `4/4` | Checks path conversion, every required file, the shipped game data pointer, fingerprint, build files, manifest save list and Vox Deorum markers, and loads SQLite and DuckDB. |

Expected last lines: `[setup] Setup finished.` followed by the command for step 4. If a check reports `Missing ...` or a shipped game data build problem, export again on Windows with `npm run package:linux` and copy the whole folder over. Rerunning setup is safe. Later launches install and compile nothing.

## 4. Built-in AI self-play and repetition

```bash
scripts/vox-deorum.sh strategist --config self-play.json --headless --repetition 2
```

The launcher accepts the same arguments as `scripts\vox-deorum.cmd` and works from any directory. Expected output, in order:

1. `[INFO] Game link: loopback TCP port <port>, instance vd-<hex>`
2. `Started Bridge Service`, `Started MCP Server`, `Started Vox Agents`, then `All services started. Press Ctrl+C to stop.`
3. Vox Agents' console log: `Starting VP64 in .../temp/runs/vd-...`, then turns advancing.
4. At the first victory, a new game starts with a different game ID. After the second game, `All services stopped.` and the shell prompt returns with exit code 0 (`echo $?`).

Then check the archive:

```bash
ls mcp-server/archive/self-play
```

Expected: a `.Civ5Save` and a `.db` for each game ID. To run the configured batch of 1,000 games, leave out `--repetition 2`.

For large batches, add a `retention` section to the config to keep only a summary and the files you choose from each game. For example, `"retention": { "rlRecording": true }` leaves `<gameID>.json`, the final save and `<gameID>.zip` per game in `mcp-server/archive/self-play` and removes the game's other files. See [Keep selected files per game](../vox-agents/agents/strategists/game-session.md#keep-selected-files-per-game) for the options and what a failed game keeps.

Keys work as on Windows: **Ctrl+A** stops after the current game, **Ctrl+P** pauses or resumes, and **Ctrl+C** stops everything in order. A second Ctrl+C force-stops Vox Agents.

## 5. Save, resume and recovery

Each game keeps up to five numbered autosaves and a victory save in `Documents/My Games/Sid Meier's Civilization 5/ModdedSaves/single/auto`. Copy a save from another machine into `ModdedSaves/single` to load it.

When a save's header lists different mod IDs or versions from the export's shipped game data build, the launch refuses to load it with a `Game data:` line. Civ V's Mods menu cannot change a Linux export's build. Export again on Windows with the mod versions the save lists, copy the new folder over, or start a new game. A save or crash recovery checkpoint made from a game started on that export keeps its mod list and passes this check.

**Resume.** Start a run, stop it with Ctrl+C after a few turns, then:

```bash
scripts/vox-deorum.sh strategist --config self-play.json --headless --load --repetition 1
```

Expected: the log shows `Starting VP64` with a `loadSave` path, and play continues from that save's turn.

**Crash recovery.** While a game runs, open a second terminal in the folder and kill the server inside this folder's Wine prefix only:

```bash
WINEPREFIX="$PWD/.wine" wineserver -k
```

Expected in the first terminal: `Game process crashed`, then `Attempting game recovery (attempt 1/3)`, and the game resumes from its newest checkpoint. A game killed on turn zero or one, before its first checkpoint, restarts fresh with the same seeds. After three failed recoveries the session stops.

## 6. LLM strategist play

1. Add your key. Copy the template and set the key for your provider, for example `OPENAI_API_KEY=...`:

   ```bash
   cp vox-agents/.env.default vox-agents/.env
   nano vox-agents/.env
   ```

2. Choose the model in `vox-agents/config.json` ([model names](../vox-agents/models/configuration.md#the-config-file)):

   ```bash
   cat > vox-agents/config.json <<'EOF'
   { "llms": { "default": "openai/gpt-5-mini" } }
   EOF
   ```

3. Give seat 1 to an LLM strategist and leave the rest to the built-in AI:

   ```bash
   cat > vox-agents/configs/llm-play.json <<'EOF'
   {
     "name": "llm-play",
     "type": "strategist",
     "autoPlay": true,
     "repetition": 1,
     "llmPlayers": { "1": { "strategist": "simple-strategist" } }
   }
   EOF
   scripts/vox-deorum.sh strategist --config llm-play.json --headless --repetition 1
   ```

Expected: the log shows the strategist for player 1 calling the model each turn. The key stays in Vox Agents; the game server never receives it.

## 7. Archives, recordings, shutdown and updates

| What | Where, relative to the folder |
| --- | --- |
| Archived games, unnamed runs | `mcp-server/archive/<config name>` |
| Game summaries, with `retention` | `mcp-server/archive/<config name>/<gameID>.json`, beside the files the config keeps |
| Files of a failed named or retained game | Its run folders in `temp/runs/vd-*`, its saves in `Documents/My Games/Sid Meier's Civilization 5/ModdedSaves/single/auto` and its archive copies in `mcp-server/data/<gameID>-archive-*` |
| RL recordings, when `retention.rlRecording` is `true` | `Documents/My Games/Sid Meier's Civilization 5/VoxDeorumRL` while a game runs, then packaged into the archive |
| Saves | `Documents/My Games/Sid Meier's Civilization 5/ModdedSaves/single` |
| Launcher log | `logs/launcher.log` |
| Bridge and MCP console output | `logs/bridge-service.out.log`, `logs/mcp-server.out.log` |
| Service logs | `bridge-service/logs`, `mcp-server/logs`, `vox-agents/logs` |
| Telemetry | `vox-agents/telemetry` |
| Crash diagnostics of the server | `temp/runs/vd-*` |

To record for RL, set `"retention": {"rlRecording": true}` in the headless session config. A false or missing setting leaves capture off, regardless of the environment.

For named headless workers, including the container launcher's `--name` mode, `VD_AUTOPLAY_DIR` selects the shared results directory, for example `/results/hard-ai`. The published games go in `mcp-server/archive/<config name>/<gameID>/` under that directory, and the shared count lives in `seating.json`. A game counts when its complete directory is published. All working files still belong to the individual worker. See [named headless workers](../vox-agents/agents/strategists/game-session.md#named-headless-workers) for the file selection and completion rules.

**Clean shutdown.** Press Ctrl+C once and wait for `All services stopped.` The launcher stops Vox Agents first, which closes the game. It then confirms that nothing is left in the folder's Wine prefix before it stops MCP and Bridge. It never stops Wine programs outside this folder.

**Updating.** There is no updater. Stop the launcher, export a new folder on Windows and copy it to a new location such as `~/vox-deorum-new`. Then move your data across and run setup again:

```bash
cd ~/vox-deorum-new
OLD=~/vox-deorum
U="Documents/My Games/Sid Meier's Civilization 5"
cp "$OLD"/vox-agents/configs/*.json vox-agents/configs/
cp "$OLD"/vox-agents/.env "$OLD"/vox-agents/config.json vox-agents/ 2>/dev/null || true
for path in mcp-server/data mcp-server/archive vox-agents/telemetry "$U/ModdedSaves" "$U/VoxDeorumRL"; do
  if [ -e "$OLD/$path" ]; then mkdir -p "$(dirname "$path")" && cp -r "$OLD/$path" "$(dirname "$path")/"; fi
done
```

If you changed Bridge or MCP settings in the old folder, such as their ports, compare them with the new defaults:

```bash
diff "$OLD"/bridge-service/config.json bridge-service/config.json
diff "$OLD"/mcp-server/config.json mcp-server/config.json
```

When a `diff` shows your own changes, copy that file over the new one, for example `cp "$OLD"/mcp-server/config.json mcp-server/`. Then run setup:

```bash
bash setup.sh
```

This keeps your configs and seating progress (`vox-agents/configs/*.seating.json`, without the `.lock` files of a running launcher), credentials, MCP game knowledge, archives, telemetry, saves and recordings. It keeps the new shipped game data build under `temp/gamedata`, game files and binaries. When everything works, delete the old folder.

After changing mods, game files or the Release server on Windows, run `npm run package:linux` again to build and validate a fresh shipped game data build under `temp/gamedata`, then copy the new folder. The export writes `temp/gamedata/current.json` and one `temp/gamedata/<fingerprint>/` folder. For containers, rebuild the image from the new export with `docker build -t vd-auto:local .`, and convert it to a new SIF for Apptainer, because the image contains a copy of the shipped build.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `wine not found` or `winepath not found` during setup | Run the install commands in step 3. With WineHQ packages instead, add `/opt/wine-stable/bin` to `PATH`. |
| `npm ci` fails while building `better-sqlite3` | Its Linux download failed and it tried to compile. Run `sudo apt install -y build-essential python3`, then `bash setup.sh` again. |
| `Setup has not finished` when launching | Run `bash setup.sh` in the folder. |
| `Another launcher is using this folder` | Stop that launcher with Ctrl+C in its terminal. Only one launcher can use a folder at a time. |
| `Stopping processes left by a launcher that did not shut down` | An earlier launcher was killed while its services ran. The new launcher stops them before it touches the game; nothing to do. |
| `Processes from an earlier launch are still running` | Run the `kill -9` command the message names, then start again. |
| `Vox Agents (PID n) could not be stopped` | The launcher left the game alone so Vox Agents cannot restart it. Start the launcher again; it stops both first. |
| `Start headless games on Linux with scripts/vox-deorum.sh` | Vox Agents was started directly. Use the launcher, which owns the Wine prefix. |
| `Missing ...`, `The shipped game data build ... is incomplete`, or `Fix: Export the folder again` | The copy is incomplete or its shipped game data build is missing or inconsistent. Export again on Windows with `npm run package:linux` and copy the whole folder over. Rebuild container images from the new export. |
| `Bridge Service exited during startup` | Read `logs/bridge-service.out.log`. Another program may be using port 5000 (`ss -ltnp | grep 5000`). The same applies to MCP on port 4000. |
| The game never connects | Read `vox-agents/logs` and the newest `temp/runs/vd-*` folder. Check that `.wine` was created by this folder's setup. |
| `Cannot confirm that the game stopped` | Run `WINEPREFIX="$PWD/.wine" wineserver -k` in the folder, then start again. |

## Assumptions only a Linux run confirms

The Windows tests cover the launcher, host and exporter with fakes. These points depend on Wine and Linux and are confirmed by the steps above:

- `npm ci --omit=dev` installs Linux builds of `better-sqlite3` and DuckDB from the Windows-generated lockfile, skips `windows-mutex-prebuilt`, and applies the `patch-package` patch (step 3).
- Wine 9 initializes a 64-bit prefix using its built-in C++ runtime without a display (step 3).
- `wineserver -k` and `wineserver -w` stop and confirm an empty prefix, including after the Wine wrapper exits before the game (steps 4 and 5).
- VP64 reads `Z:\...` paths from `winepath`, including the apostrophe and spaces in the Civ V folder name, and reads the exported `game` folder without writing to it (step 4).
- The server needs no display and listens on the launcher's loopback TCP port, where Bridge connects (step 4).
- Case-sensitive file names in the exported game files match what the server and map scripts request (step 4).
- MCP reaches Bridge's event socket at `/tmp/app.vox-deorum-events` (step 4).
- The launcher lock is an abstract Unix socket that Linux frees when the launcher dies. The `VOX_DEORUM_PACKAGE` marker in `/proc/<pid>/environ` identifies services an earlier launcher left running (steps 4 and 5).
- The Release `bin` files named by the game data manifest are enough at run time; `civ5save.exe` and symbols are not needed (step 4).
