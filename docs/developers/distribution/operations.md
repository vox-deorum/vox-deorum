# Operations

This page is for a checkout that already builds and runs ([Setup](setup.md) covers getting there). It documents the maintenance scripts under `scripts/`, where each service's logs land, and how to attach a debugger. Read the cleanup options before running a manual update.

## Maintenance scripts

All paths are relative to the repository root.

### Getting a working checkout

Install Python 3.11+ and standard 22-civ VP 5.5.1 with VP64 0.1b9 and EUI first. Close Civilization V. For a bundled installation without build tools, use the [Windows installer](../../players/getting-started.md).

#### `scripts/bootstrap.cmd`

Installs Git for Windows if needed, shallow-clones the repository into a `vox-deorum` folder next to the script, initializes submodules and runs `install.cmd`. Pass an optional VP64-based release tag followed by `--debug` if needed. The default is the latest release tag.

#### `scripts/install.cmd`

From a source checkout, downloads the [pinned x64 DLL](releasing.md#the-pre-built-dll), verifies its SHA-256 and refreshes live code and assets. Use `--debug` for a local Debug build with the [native toolchain](../civ5-dll/building.md). See [deployment](../civ5-dll/building.md) for folder overrides. It then installs Node if missing, installs workspace and dashboard dependencies, builds MCP and creates `vox-agents/.env` if needed.

### Updating an existing checkout

#### `scripts/manual-update.cmd`

**Warning:** this script deletes raw DLL captures and service logs, switches to `main` and pulls with fast-forward only. Save local changes before updating.

Run it from the `scripts/` directory so it can find its cleanup commands. It accepts `--debug` for the installer and `--clear-cache` for optional AI cache cleanup.

Stop Vox Agents, any standalone Codex proxies, and Claude Code before using `--clear-cache`. The option runs `scripts/maintenance/clear-ai-cache.ps1`, which clears data across all projects:

| Tool | What is cleared |
| --- | --- |
| Codex proxy | Continuation state, session transcripts, logs, shell snapshots, and model caches in each proxy instance under `%USERPROFILE%\.codex-openai-proxy`: the per-root folders (`<16 hex digits>`) and their per-port folders (`ipv4-<port>` or `ipv6-<port>`). The `state` and `codex-home` folders directly under `.codex-openai-proxy`, left by older proxy versions, are not cleared; delete them by hand if present. |
| Claude Code | Caches, pasted text and images saved with prompt history, and debug logs under `%USERPROFILE%\.claude` (or `CLAUDE_CONFIG_DIR`), plus `%USERPROFILE%\.cache\claude` (or `XDG_CACHE_HOME\claude`) and `%LOCALAPPDATA%\claude-cli-nodejs\Cache`. |

Credentials, configuration, and memory are kept. Proxy state or Codex homes stored elsewhere need separate cleanup. If a link (junction or symbolic link) sits inside one of these folders, the script stops and asks you to clear that path manually. A cleanup error stops the update.

After optional cache cleanup, it runs these steps in order:

1. `cleanup-data` deletes raw DLL captures from the Civilization V user folder in Documents.
2. `cleanup-logs` deletes standalone service logs.
3. `git checkout main --force` resets the checkout onto `main`.
4. `git pull` updates `main`.
5. `git submodule update` updates the submodules.

It then reads the Node.js minimum from the updated root `package.json`, preferring the portable copy under `node/`. If Node is missing or outdated, the script downloads a compatible portable copy there without requiring administrator rights. A failed runtime update stops the script. Finally, it calls `install.cmd` with the selected build mode.

For routine updates, run `git pull` and `npm install` on your current branch.

#### `scripts/cleanup-data.cmd`

Recursively clears raw DLL capture files in `Documents\My Games\Sid Meier's Civilization 5\VoxDeorumRL`. MCP data and telemetry caches are preserved. The Documents path follows Windows folder redirection, including OneDrive. If Documents cannot be located, the script reports that capture cleanup was skipped.

When the external `recycle` command-line tool is on your `PATH`, the files go to the Recycle Bin. That tool is not bundled with the repository, so when it is missing the script says so and deletes permanently instead.

#### `scripts/cleanup-logs.cmd`

Deletes every file directly under `bridge-service/logs`, `mcp-server/logs`, and `vox-agents/logs` with `del`. These are permanently removed. The script leaves Windows launcher logs under `temp\instances\<id>\` untouched.

#### `scripts/uninstall-mods.cmd`

Older installer logs may call this script, so it now directs players to Windows Settings. Use the Vox Deorum uninstaller there to restore VP64 settings before removing the mods.

Other scripts in `scripts/` are covered elsewhere: `vox-deorum.cmd` and building the three services in [Setup](setup.md), and `packaging/build-installer.cmd` and `maintenance/generate-docs.cmd` in [Releasing](releasing.md).

## Logs

Every Windows launcher run, desktop or headless, writes the paths below relative to its own `temp\instances\<id>\` folder. Standalone starts use the installation root instead.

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
