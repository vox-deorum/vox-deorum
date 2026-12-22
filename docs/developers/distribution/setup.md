# Setup

This page covers building Vox Deorum from source and running the whole stack end to end. It is for contributors who want to change the code.

If you only want to _play_, the installer does all of this for you. See the players' [Getting Started](../../players/getting-started.md) guide instead.

The stack is five components ([architecture.md](../architecture.md)): a C++ game DLL, a Civ V mod, and three Node.js/TypeScript services managed as npm workspaces. Most day-to-day work is in the TypeScript and the mod's Lua/SQL. You only rebuild the DLL when you change its C++.

## Prerequisites

| Requirement | Why |
| --- | --- |
| **Windows 10 or 11** | The game, the named-pipe IPC, and the launch scripts are Windows-only. |
| **Civilization V** with both expansions, standard 22-civ VP 5.5.1 and VP64 0.1b9 | Required for live deployment and play. |
| **Node.js ≥ 22.23.3** and npm | Runs the three services. The installer bundles a portable Node; for development use a system install. Older Node 22 releases break workspace file writes on Windows. |
| **Git** | Cloning the repository and its submodules. |
| **Python 3.11+** | DLL builds and mod tools. |
| **Visual Studio 2022 Community, CMake, Ninja and LLVM 20.1.8** | Only for local C++ builds. Run `scripts/install.cmd` to deploy the pinned Release DLL without a compiler. See [Building the DLL](#building-the-dll). |
| **At least one LLM provider credential** | Use an API key for API-backed providers, a local endpoint, or ChatGPT device login for Codex. |

## Clone and install

The repository uses git submodules (the DLL is one) and npm workspaces. Clone recursively and install once from the root:

```bash
git clone --recursive https://github.com/CIVITAS-John/vox-deorum.git
cd vox-deorum
npm install --include=dev
```

Dependencies for `bridge-service`, `mcp-server`, and `vox-agents` install together from the root through npm workspaces. Run installs and package additions from the root. The dashboard is a separate package outside those workspaces, so also run `npm install --prefix vox-agents/ui --include=dev` before building it.

Build every workspace with:

```bash
npm run build:all
```

The command builds every npm workspace, and the vox-agents build also builds the web UI. The UI's dependencies install separately, as shown above. The matching root scripts are `npm run test:all`, `npm run lint:all`, and `npm run clean:all`; the clean script runs only in workspaces that define one. Each service has its own `build`, `dev`, `test`, `lint`, and `type-check` scripts if you want to work on just one.

### Lua 5.1 interpreter

`scripts/tests/newspaper-reader.lua` runs under Lua 5.1 against the game's 32-bit Lua library. The repository provides the `lua51` interpreter through `scripts/setup.mjs`, which Sloth runs with `sloth setup check` or `sloth setup apply`. Without a Sloth server, set `SLOTH_TOOLS` to an absolute tools folder and run:

```powershell
$env:SLOTH_TOOLS = Join-Path $HOME 'tools'
node scripts/setup.mjs apply
```

The compiler runs in a temporary folder, so a relative tools path does not work.

Apply reuses an existing `Lua-5.1.5/lua.exe` in the tools folder. Otherwise it builds a 32-bit host from the tracked headers, import library and `scripts/release/lua51_Win32.dll` with the x86 Visual C++ build tools, then copies the DLL beside the interpreter. It prints a hand step when it cannot finish. After `lua51` is installed and its folder is on `PATH`, run the script from the repository root:

```bash
lua51 scripts/tests/newspaper-reader.lua
```

## Building the DLL

From `civ5-dll`, run `.\build_vd.cmd` to build the x64 gamecore and standalone server. The build leaves your installed game alone.

For the first live deployment, close Civ V and run `.\build_vd.cmd --deploy --assets` against an existing VP64 installation. This installs the live code package and refreshes VP and Vox Deorum assets. For later C++ changes, use `.\build_vd.cmd --deploy`. See [Building and deploying](../civ5-dll/building.md) for tool paths, Release builds and debugging.

## Configuring the services

Agents need provider credentials and, optionally, a model and strategist configuration:

1. **Provider credentials.** In `vox-agents/`, copy `.env.default` to `.env` and configure the provider you will use. API-backed providers need a key. Codex starts its pinned proxy on first use, opens ChatGPT device login in the browser, and prints the one-time code when no existing Codex session is available. Claude Code uses its local sign-in.
2. **Models.** Pick models in the Setup wizard, or add entries under `llms` in `vox-agents/config.json`. A seat can set its own model in the session config, and an individual agent assignment can override that. `vox-agents/src/agents/config/defaults.ts` ships only the `default` and `embedder` aliases; explicit entries are used as written. For provider options and reasoning settings, see [model configuration](../vox-agents/models/configuration.md).
3. **Players and strategist.** `vox-agents/configs/` holds a small set of curated starters. Copy one to control which civilizations the AI plays and how: `llmPlayers` (which player IDs the AI controls), `autoPlay`, and the chosen `strategist`. `vox-agents/configs/experiments/` holds research configurations, including model comparisons and recording runs. Start mode is supplied when launching: `--load` loads a save, `--wait` waits for manual start, and the default starts a new game. See [game session](../vox-agents/agents/strategists/game-session.md).

The bridge service and MCP server read their own settings from environment and config files; see [bridge-service/configuration.md](../bridge-service/configuration.md) and [mcp-server/overview.md](../mcp-server/overview.md). Both can start on a dynamically chosen port and publish their real shutdown URL to a temp file when given `BRIDGE_SHUTDOWN_URL_FILE` or `MCP_SHUTDOWN_URL_FILE`. External supervisors can use those files. The Windows launcher receives the actual ports from its children over Node IPC after initialization.

### How model references resolve

- An explicit model definition under `llms` bypasses discovery. Aliases are followed to their destination; an unregistered destination still goes through discovery.
- An unregistered `provider/model` reference is checked against that provider's model catalog before work starts. A match is configured in memory for the run, using the model family's recommended settings.
- If discovery cannot run, Vox Agents warns and builds the configuration from its rules. A reachable catalog that confirms the model is absent is normally an error.
- Claude Code accepts unlisted aliases and full model IDs, so those references warn and are synthesized instead of rejected.
- An invalid alias, an unsupported provider, or a reference that names neither an alias nor a provider fails immediately with an error.

## Running the stack

For a full session you need the game, with the mod enabled, plus all three services.

Run the Windows launcher from the installation or checkout:

```bat
scripts\vox-deorum.cmd
scripts\vox-deorum.cmd strategist
scripts\vox-deorum.cmd strategist --config self-play.json --headless --repetition 1
```

Vox Agents binds the dashboard first. Use the address in the console. The dashboard, Bridge and MCP prefer ports 5555, 5000 and 4000 respectively. If a port is busy Windows assigns a free loopback port for this launch. Saved settings stay unchanged.

- Browsing telemetry, retrieving Oracle records and replaying with cached schemas need no services. A schema miss starts services without contacting the desktop game.
- A game command starts Bridge and MCP immediately. The main dashboard waits for a live action or the desktop DLL pipe. A second desktop controller reports the first dashboard's address.
- Each headless command has private game transport and keeps logs, saves and working data under its own `temp\instances\<id>` folder. Use `--load` for the latest eligible save or `--load "C:\Games\Example.Civ5Save"` for a specific one.

In the dashboard or strategist console press Q to exit or K to also force-close the controlled desktop game. Confirm with Y. K checks the game process before closing it and reports when it cannot verify or close the game. Either choice stops this launch's headless game. A completed batch stops MCP and Bridge and returns 0 without prompting.

The launcher prefers a bundled Node under `node/` and falls back to a system install. Installed copies always use packaged outputs. In a checkout, the first launch builds Bridge, MCP, Vox Agents, the newspaper reader and sample, and the dashboard under `temp/launch-build/`. Later launches reuse those outputs until sources, build settings, lockfiles or outputs change. Concurrent launches wait up to five minutes for the current builder. The lock ends before services start.

Use `scripts\vox-deorum.cmd --rebuild` to force a fresh build, for example after changing dependencies locally. If compilation fails, fix the reported step or use `scripts\vox-deorum.cmd --no-build` to run the previous build. A missing output requires a rebuild. If Windows blocks replacement, close programs holding the reported files and retry. Later imports in a running game can see newly published code. Direct npm build commands still write to the workspace outputs, so run them separately from launcher builds.

### Isolated Windows headless checks

Use a separate checkout to run a private game while another stack holds ports 4000 and 5000. Build the matching [Release DLL and standalone server](../civ5-dll/building.md) there. Do not deploy the test build.

- For built-in AI without model keys, use [`scripts/linux/self-play.json`](../../../scripts/linux/self-play.json). If `vox-agents/configs/self-play.json` is missing, create the folder if needed and copy the starter there. Keep any existing local config. The starter requests 1,000 games, so both checks override it with `--repetition 1`.
- Choose an unused directory under the checkout's `temp\checks`. Use an absolute local drive path with no junctions or other reparse points from `temp` through the parent directory. The launcher creates the directory and refuses an existing one. Keep the path within 108 characters: recording paths can add 151 more before reaching the game's 259-character limit.

From the checkout root in PowerShell:

```powershell
$env:VD_ISOLATED_RUN_DIR = "$PWD\temp\checks\check1"
scripts\vox-deorum.cmd strategist --config self-play.json --headless --repetition 1
Remove-Item Env:VD_ISOLATED_RUN_DIR
```

To stop the isolated stack, press **Q** in the launcher or create an empty `stop` file in the run directory from another terminal. A Windows Job Object limits shutdown to the launcher's own processes. The directory keeps diagnostics and private saves. Isolated launches reject `--keep-open` and `--wait`.

**At victory**, both the fresh and resumed games finish their single repetition. Vox Agents exits normally with code 0, and the isolated launcher stops the MCP Server and Bridge Service and exits with code 0. Any other service exit, or a Vox Agents exit with a nonzero code, prints `[ERROR] Isolated run failed: ...` and exits with code 1.

Only one isolated launch can run per checkout. A second launch, including a [real-tier test run](../testing.md#real-tier-tests-with-a-private-headless-game), stops with a busy error. Desktop games, edits to installed mod inputs and shared experiment outputs still require exclusive access.

**Resume a checkpoint.** Replace the example filename with an existing numbered save from `check1` (slots 1 through 5). Before starting services, the launcher copies the file into the new run's private `ModdedSaves\single` folder, leaving the original untouched. Only that copy is available at startup. Crash recovery can use later checkpoints.

```powershell
$env:VD_ISOLATED_RUN_DIR = "$PWD\temp\checks\resume1"
$env:VD_ISOLATED_LOAD_SAVE = "$PWD\temp\checks\check1\Documents\My Games\Sid Meier's Civilization 5\ModdedSaves\single\auto\VD-2bc16883-43dc-4f33-933a-669d3759bec4-1.Civ5Save"
scripts\vox-deorum.cmd strategist --config self-play.json --headless --load --repetition 1
Remove-Item Env:VD_ISOLATED_RUN_DIR, Env:VD_ISOLATED_LOAD_SAVE
```

Use `--load` and `VD_ISOLATED_LOAD_SAVE` together. Before creating the run directory, the launcher rejects either one alone, a path other than an absolute local drive path, a missing or empty file, an extension other than `.Civ5Save`, a victory copy (`-Victory.Civ5Save`) or a private copy path longer than 259 characters.

The launcher publishes its private endpoints in `endpoints.json`. See the [check procedure](../testing.md#isolated-windows-headless-checks) for MCP discovery, game readiness and scripted shutdown.

To run a single service by hand during development, use its own scripts in `bridge-service/`, `mcp-server/`, or `vox-agents/`:

- `npm run dev` for watch mode with hot reload.
- `npm run start` to build then run.

The vox-agents module also exposes purpose-built entry points: `npm run strategist`, `npm run telepathist`, `npm run oracle`, `npm run archivist`, and `npm run narrator`. A running MCP server and bridge service are prerequisites for the agents to connect.

For logs, cleanup and Node debugging, see [Operations](operations.md). Use [the VP64 build command](#building-the-dll) for local deployment.

## Next steps

- [Testing](../testing.md) covers running and writing tests, plus the pre-submit checklist. Nothing is enforced by CI, so that checklist is on you.
- [Protocol](../protocol.md) explains what's actually flowing once the stack is up, and [Diplomacy](../diplomacy.md) follows one interactive round trip through it.
- [Operations](operations.md) covers the maintenance scripts, logs, and debugging.
- [Releasing](releasing.md) covers packaging a build into the installer.
- Each component folder under [developers/](..) goes deeper on the part you're changing. Four of the five components (`bridge-service`, `mcp-server`, `vox-agents`, `civ5-mod`) also keep an `AGENTS.md` with the working conventions for that directory. The `civ5-dll` submodule is the exception: it follows upstream practice, with `DEVELOPMENT.md` and its own `docs/` instead.
