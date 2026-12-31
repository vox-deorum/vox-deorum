# Setup

This page sets up a Windows source checkout for development: build the services, deploy the desktop game, and build the standalone Release server for headless games. It is for contributors who want to change the code. If you only want to _play_, the installer does all of this for you; see the players' [Getting Started](../../players/getting-started.md) guide. For portable headless play on Linux or WSL, see [Linux and WSL](linux.md).

The [stack](../architecture.md) has five components: a C++ game DLL, a Civ V mod, and three Node.js/TypeScript services managed as npm workspaces. Most day-to-day work is in the TypeScript and the mod's Lua/SQL.

## Prerequisites

| Requirement | Why |
| --- | --- |
| **Windows 10 or 11** | Desktop play and live deployment in this guide. For portable headless play, see [Linux and WSL](linux.md). |
| **Civilization V** with both expansions, standard 22-civ VP 5.5.1, VP64 0.1b10 and EUI | Required for live deployment and desktop play ([Operations](operations.md#getting-a-working-checkout)). |
| **Node.js ≥ 22.23.3** and npm | Runs the three services. The installer bundles a portable Node; for development use a system install. |
| **Git** | Cloning the repository and its submodules. |
| **Python 3.11+** | Source installs, DLL builds and mod tools. |
| **Visual Studio 2022 Community, CMake, Ninja and LLVM 20.1.8** | Only for [local builds](#building-the-dll): `install.cmd --debug`, native deployment and the standalone Release server. A Release [source install](#installing-into-your-game) needs no compiler. |
| **Steam build 4390913 or 26577625** of Civilization V | Required to deploy the desktop game ([details](#installing-into-your-game)). |
| **At least one configured LLM provider** | Only for games with LLM agents; built-in AI self-play needs none. API-backed providers need a key, `openai-compatible` local endpoints need a URL and only optionally a key, and Codex and Claude Code use their sign-ins (no separate install needed). See [Configuring the services](#configuring-the-services). |

## Clone and install

The repository uses git submodules (the DLL is one) and npm workspaces. Clone recursively and install from the root, including the separate portal package:

```bash
git clone --recursive https://github.com/CIVITAS-John/vox-deorum.git
cd vox-deorum
npm install --include=dev
npm install --prefix vox-agents/ui --include=dev
npm run build:all
```

Dependencies for `bridge-service`, `mcp-server`, and `vox-agents` install together from the root through npm workspaces; run installs and package additions from the root. The portal, `vox-agents/ui`, is a separate package outside those workspaces. `npm run build:all` builds every workspace, and the `vox-agents` build also builds the portal. The matching root scripts are `npm run test:all`, `npm run lint:all`, and `npm run clean:all`; the clean script runs only in workspaces that define one. Each service has its own `build`, `dev`, `test`, `lint`, and `type-check` scripts if you want to work on just one.

## Building the DLL

From `civ5-dll`, run `.\build_vd.cmd` to build the Debug x64 gamecore and standalone server. The build leaves your installed game alone. Add `--release` to build the standalone Release server used by [headless games](../vox-agents/agents/strategists/game-session.md#headless-self-play) and the [Linux export](linux.md); it goes under `temp\vp64\release\bin`. A source install does not build this server. See [Building and deploying](../civ5-dll/building.md) for tool paths, output folders, Release builds and debugging.

**Warning:** close Civilization V before deploying. For a VD installer copy, use `scripts\install.cmd --debug` from the repository root so the [helper record](../civ5-dll/building.md#live-deployment) stays current. For a separate stock VP64 installation, use `.\build_vd.cmd --deploy --assets` from `civ5-dll` to refresh code and assets, then `.\build_vd.cmd --deploy` for later C++ changes.

## Installing into your game

These commands write to an existing VP64 0.1b10 installation of standard 22-civ VP 5.5.1. Close Civilization V first.

| Command | What it does | Needs, besides Git and Python 3.11+ |
| --- | --- | --- |
| `scripts\install.cmd` | Deploys the [pinned desktop bundle](releasing.md#the-pre-built-desktop-bundle) and refreshes gameplay, UI and Vox Deorum files, then installs Node dependencies. No compiler. | The game, a clean `civ5-dll` at the committed revision, and a published pinned bundle |
| `scripts\install.cmd --debug` | Builds the Debug gamecore, desktop server and compositor, then does the same deployment. No pin. | The game and the [build toolchain](../civ5-dll/building.md) |

Both commands check that `CivilizationV_DX11.exe` is **Steam build 4390913 or 26577625** before writing to the game. They use the folders the VP64 installer recorded. To choose others, set `CIV5_MY_GAMES` (the folder containing `MODS`) and `CIV5_GAME_DIR` (the folder containing `Assets`). Your VP64 proxy setting and x86 fallback stay as they are, and the [installed EUI mod](../civ5-dll/building.md#live-deployment) selects the UI files.

The [Windows installer](releasing.md#building-the-installer-locally) is the path for players and needs no checkout.

## Configuring the services

Agents that use LLMs need a configured provider; built-in AI self-play needs none. Configure:

1. **Provider configuration.** For LLM seats, in `vox-agents/` copy `.env.default` to `.env` and configure the provider you will use. API-backed providers need a key. For a local `openai-compatible` endpoint, set `OPENAI_COMPATIBLE_URL`; `OPENAI_COMPATIBLE_API_KEY` is optional and needed only when the endpoint requires authentication. Codex downloads and starts its pinned proxy on first use. Without an existing Codex session, it opens ChatGPT device login in the browser and shows the one-time code in the portal or an interactive terminal. For Claude Code, `npm install` provides the [program](../vox-agents/models/configuration.md#claude-code-program); press **Connect** in the Setup wizard to sign in, or reuse an existing Claude Code sign-in.
2. **Models.** Pick models in the Setup wizard, or add entries under `llms` in `vox-agents/config.json`. A seat can set its own model in the session config, and an individual agent assignment can override that. No Main AI is shipped, so an LLM seat needs the `default` alias there or in its own `llms`. The built-in registry in `vox-agents/src/agents/config/defaults.ts` only defines the model `openai-compatible/embedder` and the alias `embedder` that points to it. Explicit entries are used as written, and aliases are followed to their targets. For provider options and reasoning settings, see [model configuration](../vox-agents/models/configuration.md).
3. **Players and strategist.** Session configs are JSON files in `vox-agents/configs/`; `vox-agents/.gitignore` ignores `configs/**/*.json`, so a fresh checkout has no session configs while other files in the folder can still be tracked. From the repository root, create the folder and copy the tracked starter without overwriting local settings:

   ```powershell
   New-Item -ItemType Directory -Force -Path vox-agents\configs | Out-Null
   if (-not (Test-Path -LiteralPath vox-agents\configs\self-play.json)) {
     Copy-Item -LiteralPath scripts\linux\self-play.json -Destination vox-agents\configs\self-play.json
   }
   ```

   If `self-play.json` is missing, the copy creates it; if it already exists, the guard leaves it unchanged. `self-play.json` runs built-in AI self-play with eight civilizations and needs no model keys. Copy it to another name to edit `llmPlayers` (which player IDs the AI controls), `autoPlay`, and the chosen `strategist`. The strategist resolves a relative `--config` filename under `vox-agents/configs/`; set `CONFIGS_DIR` to use another folder. `--headless` requires `autoPlay` with AI seats and no visual production, and cannot use `--wait`. Start mode is supplied when launching: `--load` loads a save, `--wait` waits for manual start, and the default starts a new game. The portable Linux export places this template at `vox-agents/configs/self-play.json` automatically. Optional research configurations, such as model comparisons and recording runs, live locally under `vox-agents/configs/experiments/`. See [game session](../vox-agents/agents/strategists/game-session.md).

The Bridge Service and MCP server read their own settings from environment and config files; see [bridge configuration](../bridge-service/configuration.md) and [MCP overview](../mcp-server/overview.md). External supervisors can use the shutdown URL files written when `BRIDGE_SHUTDOWN_URL_FILE` or `MCP_SHUTDOWN_URL_FILE` is set. The Windows launcher receives its children's bound ports over Node IPC after initialization.

### How model references resolve

Before agent work starts, every model a session will use is checked. An **explicit** name under `llms` in `config.json` is used as written; aliases are followed to their destination and an unregistered destination is checked as a discovered reference. A **discovered** `provider/model` reference is checked against that provider's model catalog: a match is configured in memory for the run with the model family's recommended settings. If discovery cannot run, Vox Agents warns and builds the configuration from its rules; a reachable catalog that confirms the model is absent is normally an error, while Claude Code accepts unlisted aliases and full model IDs, so those warn and are synthesized. An invalid alias, an unsupported provider, or a reference that names neither an alias nor a provider fails immediately. See [Model configuration](../vox-agents/models/configuration.md#how-a-model-reference-is-checked) for details.

## Running the stack

For desktop play, you need Civilization V with the mod enabled and deployed as above; the launcher starts all three services. Headless commands use the [standalone Release server](#building-the-dll), need no desktop game, and keep private logs, saves and working data under `temp\instances\<id>`. Run the Windows launcher from the installation or checkout:

```bat
scripts\vox-deorum.cmd
scripts\vox-deorum.cmd strategist
```

The launcher defaults to the portal. `--config <name>.json` selects a session config from `vox-agents\configs\` (or `CONFIGS_DIR`). For a headless batch, see [Isolated Windows headless checks](#isolated-windows-headless-checks).

Vox Agents binds the portal first; use the address in the console. The portal, Bridge and MCP prefer ports 5555, 5000 and 4000 respectively. If a port is busy, Windows assigns a free loopback port for this launch, and saved settings stay unchanged. Browsing telemetry, retrieving Oracle records and replaying with cached schemas need no services; a schema miss starts services without contacting the desktop game. A game command starts Bridge and MCP immediately, the main portal waits for a live action or the desktop DLL pipe, and a second desktop controller reports the first portal's address.

In the portal or strategist console, press Q to exit and leave the desktop game running, or K to exit and ask Civilization V to close. Press Y to confirm. In a headless session, only Q is accepted; press Q, then Y to confirm, to exit and close that launch's game. Vox Agents verifies the game process before sending a close request and reports if it cannot identify the game or the game stays open. A completed batch stops MCP and Bridge and returns 0 without prompting.

The launcher prefers a bundled Node under `node/` and falls back to a system install. Installed copies always use packaged outputs. In a checkout, the launcher builds Bridge, MCP, Vox Agents, the newspaper reader and sample, and the portal in a temporary stage under `temp/launch-build/`, then publishes the files into the workspace outputs. Later launches reuse those outputs until sources, build settings, lockfiles or outputs change. Concurrent launches wait up to five minutes for the current builder; the lock ends before services start.

Use `scripts\vox-deorum.cmd --rebuild` to force a fresh build, for example after changing dependencies locally. If compilation fails, fix the reported step or use `scripts\vox-deorum.cmd --no-build` to run the previous build; a missing output requires a rebuild. The launcher replaces individual files and removes stale files so editors can keep output directories open. If publishing stops partway through, it marks the build incomplete and `--no-build` refuses to use it; close any program locking the reported file and launch normally to rebuild. Later imports in a running game can see newly published code. Explicit `npm run build:all` writes to the same workspace outputs, so run it separately from launcher builds.

### Running one service

To run a single service by hand during development, use the scripts in `bridge-service/`, `mcp-server/`, or `vox-agents/`: `npm run dev` watches source files and restarts the service on changes, and `npm run start` builds then runs it. The `vox-agents` package also exposes purpose-built entry points: `npm run strategist`, `npm run telepathist`, `npm run oracle`, `npm run archivist`, `npm run narrator`, and `npm run workspace`. Agents need a running MCP server and Bridge Service for live game connections.

### Isolated Windows headless checks

Finish the matching Release build in a separate checkout before starting a [game check](../testing.md#isolated-windows-headless-checks). Leave installed mods and shared experiment outputs unchanged. Use the same command as a player:

```powershell
.\scripts\vox-deorum.cmd strategist --config self-play.json --headless --repetition 1
```

For an unattended batch, set `$env:CI = '1'` in PowerShell or redirect standard input so the launch exits with an error instead of waiting for a retry if Bridge or MCP runs out of restarts.

Each launch owns its services, endpoints and `temp/instances/<id>` files. Add `--load "F:\saves\game.Civ5Save"` to copy a specific unfinished game privately. Use an explicit file for checks because bare `--load` also considers desktop saves. If the path is too long, shorten the checkout or file name. Press Q to stop this session. A completed batch stops its services and exits with code 0. Check the instance logs after a failure.

## Lua 5.1 interpreter

`scripts/tests/newspaper-reader.lua` runs under Lua 5.1 against the game's 32-bit Lua library. The repository provides the `lua51` interpreter through `scripts/setup.mjs`, which Sloth runs with `sloth setup check` or `sloth setup apply`. Without a Sloth server, set `SLOTH_TOOLS` to an absolute tools folder and run:

```powershell
$env:SLOTH_TOOLS = Join-Path $HOME 'tools'
node scripts/setup.mjs apply
```

Apply reuses a working `lua51.exe` in the tools folder first, then a working `Lua-5.1.5/lua.exe` (copied to `lua51.exe`). Otherwise it builds a 32-bit host in a temporary folder from the tracked headers, import library and `scripts/release/lua51_Win32.dll` with the x86 Visual C++ build tools, then copies the DLL beside the interpreter. When the x86 build tools are missing, it prints a hand step to install them or place a working `lua51.exe` in the tools folder. When the built interpreter fails to run, it points to the Microsoft Visual C++ 2008 SP1 Redistributable (x86). If `LUA_INIT` is set, check and apply report a hand step to clear it. After `lua51` is installed and its folder is on `PATH`, run the script from the repository root:

```bash
lua51 scripts/tests/newspaper-reader.lua
```

## Next steps

- [Testing](../testing.md) covers running and writing tests, plus the pre-submit checklist. Nothing is enforced by CI, so that checklist is on you.
- [Protocol](../protocol.md) explains what's actually flowing once the stack is up, and [Diplomacy](../diplomacy.md) follows one interactive round trip through it.
- [Operations](operations.md) covers the maintenance scripts, logs, and debugging.
- [Releasing](releasing.md) covers packaging a build into the installer.
- Each component folder under [developers/](..) goes deeper on the part you're changing.
