# Operations

This page is for a checkout that already builds and runs ([Setup](setup.md) covers getting there). It documents the maintenance scripts under `scripts/`, where each service's logs land, and how to attach a debugger. One script below discards local changes, so read its entry before running it.

## Maintenance scripts

All paths are relative to the repository root.

### Getting a working checkout

For VP64 development, follow [Setup](setup.md#building-the-dll). The bootstrap, install and manual update scripts below install the Win32 release and can replace the VP64 proxy.

#### `scripts/bootstrap.cmd`

A source installer for a machine without a checkout. It installs Git for Windows if needed, shallow-clones the repository into a `vox-deorum` folder next to the script, initializes submodules, and runs `install.cmd`.

Pass an optional release tag first, then `--line X.Y` and `--debug` in either order. The script uses the latest release tag by default. For an older tag that uses Git LFS, download its Windows installer from the [release page](https://github.com/CIVITAS-John/vox-deorum/releases). If you already have a current checkout, run `install.cmd` directly.

#### `scripts/install.cmd`

First-run setup for a source checkout. It accepts `--line X.Y` and `--debug` in either order, using the default line from `scripts/vp-lines.txt` when none is given. It:

1. Validates the selected line and its committed `scripts/dll-release-info-<line>.txt` pin.
2. Downloads the matching prebuilt DLL without switching the `civ5-dll` submodule.
3. Prints repair commands for the matching `vox-deorum-<line>` branch when the source checkout differs from the pin.
4. Finds Steam and Civilization V, installing Steam first if needed.
5. Replaces the installed Community Patch, Vox Populi, and Vox Deorum mod folders, the EUI compatibility folder, the VPUI and UI_bc1 DLC folders, and the DLL.
6. Installs Node.js if it is missing, falling back to a portable copy under `node/` when there are no admin rights or the installer fails.
7. Runs `npm install` from the root and in `vox-agents/ui`, then creates `vox-agents/.env` from `.env.default` if it does not exist.

| Option | Effect |
| --- | --- |
| `--line X.Y` | Selects a Vox Populi line. The default comes from `scripts/vp-lines.txt`. |
| `--debug` | Uses the debug DLL build instead of the release build. |

The packaged installer that [Getting Started](../../players/getting-started.md) walks a player through ships a compiled build. `install.cmd` sets up a working Civilization V install for someone building from source.

### Updating an existing checkout

#### `scripts/manual-update.cmd`

**Warning:** this script deletes raw DLL captures and service logs, and it runs `git checkout main --force` before updating. That discards uncommitted local changes and switches to `main`, whatever branch you were on. Use it only to reset to a clean `main`, for example to reproduce an issue against upstream.

Run it from the `scripts/` directory so it can find its cleanup commands. It accepts `--line X.Y` and `--debug` for the installer, plus `--clear-cache` for optional AI cache cleanup. For example, `manual-update.cmd --clear-cache --line 5.5` clears the caches before updating and installing VP 5.5.

Stop Vox Agents, any standalone Codex proxies, and Claude Code before using `--clear-cache`. The option runs `scripts/maintenance/clear-ai-cache.ps1`, which clears data across all projects:

| Tool | What is cleared |
| --- | --- |
| Codex proxy | Continuation state, session transcripts, logs, shell snapshots, and model caches in each proxy instance under `%USERPROFILE%\.codex-openai-proxy`: the per-root folders (`<16 hex digits>`) and their per-port folders (`ipv4-<port>` or `ipv6-<port>`). The `state` and `codex-home` folders directly under `.codex-openai-proxy`, left by older proxy versions, are not cleared; delete them by hand if present. |
| Claude Code | Caches, pasted text and images saved with prompt history, and debug logs under `%USERPROFILE%\.claude` (or `CLAUDE_CONFIG_DIR`), plus `%USERPROFILE%\.cache\claude` (or `XDG_CACHE_HOME\claude`) and `%LOCALAPPDATA%\claude-cli-nodejs\Cache`. |

Credentials, configuration, and memory are kept. Proxy state or Codex homes stored elsewhere need separate cleanup. If a link (junction or symbolic link) sits inside one of these folders, the script stops and asks you to clear that path manually. A cleanup error stops the update.

After optional cache cleanup, it runs these steps in order:

1. `cleanup-data` deletes raw DLL captures from the Civilization V user folder in Documents.
2. `cleanup-logs` deletes the service logs.
3. `git checkout main --force` resets the checkout onto `main`.
4. `git pull` updates `main`.
5. `git submodule update` updates the submodules.

It then reads the Node.js minimum from the updated root `package.json`, preferring the portable copy under `node/`. If Node is missing or outdated, the script downloads a compatible portable copy there without requiring administrator rights. A failed runtime update stops the script. Finally, it calls `install.cmd` with the line and debug selection.

For routine updates, run `git pull` and `npm install` on your current branch.

#### `scripts/cleanup-data.cmd`

Recursively clears raw DLL capture files in `Documents\My Games\Sid Meier's Civilization 5\VoxDeorumRL`. MCP data and telemetry caches are preserved. The Documents path follows Windows folder redirection, including OneDrive. If Documents cannot be located, the script reports that capture cleanup was skipped.

When the external `recycle` command-line tool is on your `PATH`, the files go to the Recycle Bin. That tool is not bundled with the repository, so when it is missing the script says so and deletes permanently instead.

#### `scripts/cleanup-logs.cmd`

Deletes every file directly under `bridge-service/logs`, `mcp-server/logs`, and `vox-agents/logs` with `del`. These are permanently removed.

#### `scripts/uninstall-mods.cmd`

Removes the Community Patch, Vox Populi, and Vox Deorum mod folders from your Civilization V install. The script also removes the VPUI and UI_bc1 DLC folders from common Steam library paths. The packaged uninstaller runs this script automatically and uses the same game discovery as the installer to find those DLC folders in custom Steam libraries. Your repository checkout and other mods are not changed.

Other scripts in `scripts/` are covered elsewhere: `vox-deorum.cmd` and building the three services in [Setup](setup.md), and `packaging/build-installer.cmd`, `install/download-dll.cmd`, and `maintenance/generate-docs.cmd` in [Releasing](releasing.md).

## Logs

All three services log through the same Winston setup (each service's own `src/utils/logger.ts`), writing to a `logs/` folder under the service directory:

| Service        | Log directory          |
| -------------- | ---------------------- |
| Bridge Service | `bridge-service/logs/` |
| MCP Server     | `mcp-server/logs/`     |
| Vox Agents     | `vox-agents/logs/`     |

Each service writes `error.log` (errors only) and `combined.log` alongside its console output. Both rotate at 10 MB per file; `error.log` keeps up to 5 files and `combined.log` up to 10, including the active file.

`LOG_LEVEL` sets console verbosity for a service and defaults to `info`. The `combined.log` file transport is fixed at `debug`, so it records debug output regardless of `LOG_LEVEL`. These logging settings live in the service's `src/utils/logger.ts`; the Bridge Service also reads `logging.level` from its `config.json`, which `LOG_LEVEL` overrides ([bridge configuration](../bridge-service/configuration.md)).

Vox Agents also streams logs to its web dashboard over SSE. For tracing and the live log view, see [observability](../vox-agents/framework/observability.md).

## Running the Codex proxy in the foreground

When Codex login or startup misbehaves, run the managed proxy by hand in a terminal so you can watch its structured stderr directly.

```text
npx --yes codex-openai-proxy@0.1.0-rc.38 serve --root C:\absolute\temporary\codex-root --port 8787 --log-level info --login device-code --request-timeout 300000ms --shutdown-timeout 10000ms
```

This mirrors the invocation Vox Agents builds. `--login device-code` forces device-code sign-in. For redacted app-server diagnostics and readiness-probe request logs, change the command's flag to `--log-level debug`. When Vox Agents manages the proxy, it selects this flag from `LOG_LEVEL`. The adapter supplies a `local` placeholder as the API key; authentication uses the ChatGPT sign-in. `npm run update:codex-proxy` updates the version pin. See [vox-agents/models/codex.md](../vox-agents/models/codex.md) for the pin-update workflow.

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
