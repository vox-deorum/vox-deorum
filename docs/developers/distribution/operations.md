# Operations

This page is for a checkout that already builds and runs ([Setup](setup.md) covers getting there). For routine updates, run `git pull` and `npm install` from the repository root on your current branch. If dependencies, dashboard UI dependencies or submodules change, follow [Setup](setup.md) instead. The rest of this page covers the maintenance scripts, log locations and debugger attachment; read the cleanup options before running a manual update.

## Maintenance scripts

Script paths are relative to the repository root.

### Getting a working checkout

Install Python 3.11+ and standard 22-civ VP 5.5.1 with VP64 0.1b9 and EUI first. Close Civilization V. For a bundled installation without build tools, use the [Windows installer](../../players/getting-started.md).

#### `scripts/bootstrap.cmd`

Bootstrap runs the selected tag's installer, so the tag decides what [`install.cmd`](#scriptsinstallcmd) needs.

**Warning:** reusing an existing sibling `vox-deorum` Git checkout is destructive. The script fetches the selected tag into that checkout, rejects releases that use Git LFS, hard-resets the checkout to the tag and force-updates submodules. Use a fresh location or preserve work first.

The script installs Git for Windows if needed, shallow-clones the repository into a `vox-deorum` folder next to the script, initializes submodules and runs `install.cmd`. Pass an optional VP64-based release tag followed by `--debug` if needed. The default tag is the latest release from `release.txt` on `main`.

#### `scripts/install.cmd`

**Pending publication:** until a maintainer [publishes and pins the desktop pair](releasing.md#the-pre-built-desktop-pair), Release mode stops at its first step. `--debug` and [native deployment](../civ5-dll/building.md#live-deployment) still work.

The script refreshes live code and assets in an existing VP64 installation of Steam build 4390913; see [Installing into your game](setup.md#installing-into-your-game) for prerequisites and folder overrides.

- **Release** (default) requires a clean `civ5-dll` at the committed revision. It downloads the [pinned desktop pair](releasing.md#the-pre-built-desktop-pair), verifies both SHA-256 digests and deploys without compiling.
- **`--debug`** builds both binaries locally in Debug and deploys them the same way.

Verified downloads are kept in `scripts/.dll-cache/vd-x64-<commit>/desktop/bin/` and checked on every run. A damaged or missing file downloads again. If a fresh download still fails the check, deleting the cache will not help; report the release to a maintainer. The official VP64 package is cached separately under `temp/vp64/cache/` (or `VD_BUILD_DIR`); if it fails its check, remove the file the message names and retry.

Only after deployment succeeds does the script check whether Node is on `PATH` (including `node/`) and install it if missing, without checking its version. It then installs workspace and dashboard dependencies, builds MCP and creates `vox-agents/.env` if needed.

### Updating an existing checkout

#### `scripts/manual-update.cmd`

**Warning:** manual update deletes raw DLL captures and service logs before it checks out, pulls or installs, so a failure in a later step does not bring them back. Save local changes and back up captures and logs first. While the [desktop pair is unpublished](#scriptsinstallcmd), add `--debug` or the install step fails.

Run it from the `scripts/` directory so it can find its cleanup commands. It accepts `--debug` for the installer and `--clear-cache` for optional AI cache cleanup.

Stop Vox Agents, any standalone Codex proxies, and Claude Code before using `--clear-cache`. The option runs first and calls `scripts/maintenance/clear-ai-cache.ps1`, which clears data across all projects:

| Tool | What is cleared |
| --- | --- |
| Codex proxy | Continuation state, session transcripts, logs, shell snapshots, and model caches in each proxy instance under `%USERPROFILE%\.codex-openai-proxy`: the per-root folders (`<16 hex digits>`) and their per-port folders (`ipv4-<port>` or `ipv6-<port>`). Legacy `state` and `codex-home` folders directly under `.codex-openai-proxy` are untouched. To clear them by hand, remove only `state` and, inside `codex-home`, `sessions`, `archived_sessions`, `logs`, `shell_snapshots` and `models_cache.json`; `codex-home` may hold more than caches. |
| Claude Code | Caches, pasted text and images saved with prompt history, and debug logs under `%USERPROFILE%\.claude` (or `CLAUDE_CONFIG_DIR`), plus `%USERPROFILE%\.cache\claude` (or `XDG_CACHE_HOME\claude`) and `%LOCALAPPDATA%\claude-cli-nodejs\Cache`. |

Credentials, configuration, and memory are kept. Proxy state or Codex homes stored elsewhere need separate cleanup. If a link (junction or symbolic link) sits on or inside one of these cleanup paths, the script stops and asks you to clear that path manually. An AI cache cleanup error stops the update; the data and log cleanup commands do not check for failure.

After optional cache cleanup, it runs these steps in order:

1. `cleanup-data` deletes raw DLL captures (see below).
2. `cleanup-logs` targets standalone service logs (see below).
3. `git checkout main` switches the checkout to `main`.
4. `git pull --ff-only` fast-forwards `main`.
5. `git submodule update` updates the submodules.
6. It reads the Node.js minimum from the updated root `package.json`, preferring the portable copy under `node/` on `PATH`. If Node is missing or outdated, it downloads and verifies a portable copy into `node/` without administrator rights; a failed runtime update stops the script.
7. It calls `install.cmd` with the selected build mode.

#### `scripts/cleanup-data.cmd`

Recursively clears raw DLL capture files in `Documents\My Games\Sid Meier's Civilization 5\VoxDeorumRL`. MCP data and telemetry caches are preserved. The Documents path follows Windows folder redirection, including OneDrive. If Documents cannot be located, the script reports that capture cleanup was skipped.

When the external `recycle` command-line tool is on your `PATH`, the files go to the Recycle Bin. That tool is not bundled with the repository, so when it is missing the script says so and deletes permanently instead.

#### `scripts/cleanup-logs.cmd`

Attempts to delete every file directly under `bridge-service/logs`, `mcp-server/logs`, and `vox-agents/logs` with `del`. These files are permanently removed. Errors are suppressed, so files that cannot be deleted, such as logs still held open, may remain. The script leaves logs in per-run `temp\instances\<id>\` folders untouched.

#### `scripts/uninstall-mods.cmd`

Older installer uninstall logs can still call this script. It directs players to the Vox Deorum uninstaller in Windows Settings, which restores VP64 settings before removing the mods.

## Logs

Only a started service writes logs. With `VD_INSTANCE_DIR` set, each service writes to `<VD_INSTANCE_DIR>/<service>/logs/`; the Windows launcher sets it to the run's `temp\instances\<id>` folder for desktop and headless runs, so the table below is relative to that folder. Without `VD_INSTANCE_DIR`, a service writes to `logs/` in its process working directory; starting a standalone service from its own folder puts logs under that folder in the installation root.

| Service        | Log directory          |
| -------------- | ---------------------- |
| Bridge Service | `bridge-service/logs/` |
| MCP Server     | `mcp-server/logs/`     |
| Vox Agents     | `vox-agents/logs/`     |

Each service writes `error.log` (errors only) and `combined.log` alongside its console output. Both rotate at 10 MiB (10485760 bytes) per file; `error.log` keeps up to 5 files and `combined.log` up to 10, including the active file.

`LOG_LEVEL` sets console verbosity for each service and defaults to `info`. Each service defines its file transports in `src/utils/logger.ts`; `combined.log` is fixed at `debug`, so it records debug output regardless of `LOG_LEVEL`. The Bridge Service also reads `logging.level` from its `config.json`, which sets its shared logger level and is overridden by `LOG_LEVEL` ([bridge configuration](../bridge-service/configuration.md)).

Vox Agents also streams logs to its web dashboard over SSE. For tracing and the live log view, see [observability](../vox-agents/framework/observability.md).

## Running the Codex proxy in the foreground

When Codex login or startup misbehaves, run the managed proxy by hand in a terminal so you can watch its structured stderr directly.

```bat
npx --yes codex-openai-proxy@0.1.0-rc.38 serve --root C:\absolute\temporary\codex-root --port 8787 --log-level info --login device-code --request-timeout 300000ms --shutdown-timeout 10000ms
```

This mirrors the invocation Vox Agents builds. The `--root` path and `--port` number above are examples; replace them with your own. `--login device-code` forces device-code sign-in. For redacted app-server diagnostics and readiness-probe request logs, change the command's flag to `--log-level debug`. When Vox Agents manages the proxy, it selects this flag from `LOG_LEVEL`. The adapter supplies a `local` placeholder as the API key; authentication uses the ChatGPT sign-in. See [updating the Codex proxy pin](../vox-agents/models/codex.md#updating-the-pin) for the pin-update workflow.

## Attaching a debugger

Some npm scripts open a Node inspector. The MCP Server and Vox Agents scripts pass `--inspect=0`, so Node chooses a free port at startup instead of using a fixed one.

| Service | Scripts that open an inspector |
| --- | --- |
| MCP Server | `start`, `start:dist` |
| Vox Agents | `start`, `strategist`, `telepathist`, `oracle`, `narrator`, and their `:dist` variants |
| Bridge Service | none |

The MCP Server's `npm run dev` and Vox Agents' `npm run dev` and `archivist` entry point do not open an inspector.

Read the port from the process's startup line: `Debugger listening on ws://127.0.0.1:<port>/...`. In Chrome, open `chrome://inspect`, add the printed host and port as a Node target, and inspect it. In VS Code, use "Attach to Node Process" or a Node `attach` configuration with that port. Each process chooses its own port.

For DLL debugging, see [civ5-dll/building.md](../civ5-dll/building.md) for building a debug DLL and attaching Visual Studio, and the submodule's [Minidump Guide](../../../civ5-dll/docs/minidumps.md) for reading a crash dump.
