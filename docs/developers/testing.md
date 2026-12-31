# Testing

Vox Deorum has four automated test suites, all on **[Vitest](https://vitest.dev)** and never Jest: one for each of the three TypeScript services, plus one for the Vue web UI that ships inside `vox-agents/ui`.

The guiding idea is that a test should exercise a component **the way the real stack uses it**: through the MCP client, the bridge's HTTP API, the mock DLL and both transports, rather than calling internals directly. Such tests survive refactors and catch the bugs an agent would actually hit.

These suites do not unit-test the C++ DLL or the in-game Lua mod. Verify the DLL by compiling it and by running a game on the debug build. Any run of the stack against a real game exercises its connection service end to end. Validate the mod in-game by enabling it, generating a world and confirming that the events and UI hooks fire. Some Lua and game behavior has scripted checks: the [Lua test scripts](#lua-test-scripts), the [real tiers](#real-tier-tests-with-a-private-headless-game) and the [headless game checks](#headless-game-checks). For how to build and run the stack, see the [build and setup guide](distribution/setup.md).

## Running the tests

To run one mock test from the repo root, use the workspace script. It sets the test environment and runs Vitest from the workspace, so the file path starts at that workspace.

```sh
npm run test:mock -w vox-agents -- tests/mock/newspaper/editorial/rules/diplomacy.test.ts
npm run test:mock -w mcp-server -- tests/newspaper/projection-events.test.ts
```

In Sloth, use the cleared `vox-agents-mock-file`, `mcp-mock-file` or `bridge-mock-file` pattern. Supply the absolute path in your copy so Sloth can check it from the repo root and Vitest can find it from the workspace. For example, replace `F:/copy` with your repo root:

```sh
sloth run vox-agents-mock-file --slot "file=F:/copy/vox-agents/tests/mock/newspaper/editorial/rules/diplomacy.test.ts"
```

From the repo root, `npm run test:all` runs every workspace's suite and then the UI suite (`npm run test -ws && npm --prefix vox-agents/ui run test`). The UI sits outside the npm workspaces, which is why it needs that second command.

Each service also has its own scripts, and the common ones are the same everywhere:

| Command                 | What it does                |
| ----------------------- | --------------------------- |
| `npm test`              | Run the suite once.         |
| `npm run test:watch`    | Re-run on change.           |
| `npm run test:coverage` | Run with a coverage report. |

The interesting differences are in what each suite's default run includes, because some tests need real external resources.

Vitest skips Vite's environment files in every tier. Vox Agents also skips its own `.env` loader and the config routes' `.env` access, including in source CLI children launched by the tests. Tests that need credentials should supply fake values themselves. For a test of file handling, use a disposable fixture file.

### Bridge service: mock vs. real DLL

The bridge talks to a named pipe, so its tests can run against either a **mock DLL server** that implements the full IPC protocol or a **real** headless game. The `USE_MOCK` environment variable chooses the mode:

- `npm test` (`USE_MOCK=true`, the default) runs with mocks, so the suite is fast and needs no game.
- `npm run test:real` runs `bridge-service/tests/real/` against the Bridge Service of a [private headless game](#real-tier-tests-with-a-private-headless-game).

The mock implements the whole protocol, including registering Lua functions dynamically and simulating game events with adjustable response delays, so integration paths are covered without a running game.

Mock setup ignores inherited HTTP and IPC bindings. It binds HTTP to `127.0.0.1` on an OS-assigned port, uses fresh DLL and event pipe names, and leaves the event pipe off unless a test explicitly enables it. Read the bound address from the listener for REST, SSE, or a mock external callback. When testing shutdown URL publication, point `BRIDGE_SHUTDOWN_URL_FILE` at a file in a directory owned by the test.

Manual pause in the mock tier uses a fresh `TEST_PAUSE_MUTEX_NAME`. The bridge reads this variable only with `NODE_ENV=test`. The real tier clears it and uses the run's private mutex, `pause_<gamepipe>`, so it never pauses the desktop game.

### MCP server: both transports

The MCP server supports stdio and HTTP transports, and the rule is that tests must pass on **both**. HTTP is the default. `npm run test:stdio` runs the real tier over stdio, and `npm run test:mock-bridge:stdio` does the same for the mock-bridge tier by setting `TEST_TRANSPORT`.

The default `npm test` and `npm run test:mock` run `tests/mock/` and `tests/newspaper/`. Most tests use in-process dependencies; the transport contract tests start the source server and exercise both HTTP and stdio without a running game. For a tool test, use the client helpers in `tests/mock/tool-client.ts`, the `mcpClient` from `tests/mock-bridge/setup.ts` in the mock-bridge tier, or the one from `tests/setup.ts` in the real tier. The client exercises the tool's input handling, errors, and output as an agent sees them.

Mock and newspaper tests block outbound Node TCP and IPC connections except to TCP listeners opened by the same process on `127.0.0.1` or `::1` and still listening. The source stdio fixtures install the same guard before startup. Fake Bridge Service responses and events at their client seams, or open an HTTP fixture on `127.0.0.1` with port `0` and use its bound address.

`npm run test:mock-bridge` runs `tests/mock-bridge/`, booting the real MCP Server against a separate Bridge Service on a mock DLL through `tests/mock-bridge/global-setup.ts`. `npm run test:mock-bridge:stdio` runs the same files over stdio. The bridge publishes its OS-assigned loopback port to a fresh shutdown URL file and uses its own DLL pipe and test mutex, ignoring inherited real-game bindings. This tier needs no game. It covers the checks that depend on controlled data: exact catalog counts and costs from the fixture database, the mock DLL's Lua echo and error forwarding, and the bridge's test mutex contract.

`npm run test:real` (HTTP) and `npm run test:stdio` run `tests/real/` against a [private headless game](#real-tier-tests-with-a-private-headless-game). Over HTTP the tests are clients of the run's MCP Server. Over stdio each test file starts its own source MCP Server child, which connects to the same game, and closes it before the next file.

### Real-tier tests with a private headless game

The Bridge Service and MCP Server real tiers start their own headless game, so they run unattended even while a desktop game or another Vox Deorum stack holds ports 4000 and 5000. They need Windows, Civilization V with the mods the [game data builder](vox-agents/agents/strategists/game-session.md#game-data) reads, and this checkout's Release server, built from `civ5-dll` with `.\build_vd.cmd --release`. No deployment, model keys or desktop session are needed. Run from the repository root:

| Command | Tests |
| --- | --- |
| `npm.cmd run test:real -w bridge-service` | The Bridge Service. A private MCP HTTP server runs beside it to report when the game is ready. |
| `npm.cmd run test:real -w mcp-server` | The MCP Server over HTTP. |
| `npm.cmd run test:stdio -w mcp-server` | The MCP Server over stdio. |

Add Vitest arguments after `--` to select files. A path may start from the workspace or from the repository root:

```powershell
npm.cmd run test:real -w mcp-server -- tests/real/tools/general/lua-executor.test.ts
npm.cmd run test:stdio -w mcp-server -- mcp-server/tests/real/client.test.ts
```

A run goes through these steps:

1. `scripts/tests/real-tier.mjs` checks for the Release server, clears inherited endpoint, mutex, save, fixture and capture settings and prepares the player build and a private instance.
2. The Vox Agents service owner starts Bridge and, except for the stdio suite, MCP HTTP. They skip local configuration files. The runner passes their initialized addresses to Vitest through its environment. Each stdio client starts its own MCP.
3. Vitest's global setup, `scripts/tests/real-tier-game.ts`, starts one fresh game through `StandaloneHost`: four major civilizations on a Tiny Continents map, no city-states, Quick speed and fixed seeds. It waits for `GameSwitched` and checks the game ID and host prefix against the live game, and the Bridge Service's `/stats` against the run's pipe, game port, pause mutex and event pipe. The game stays paused at its start. A test that needs a turn to pass resumes it and pauses it again.
4. After the tests, global teardown closes the game and the launcher stops the services. The command exits with Vitest's code. A service that exits, an early game exit, a process still running after the tests pass, cancellation (Ctrl+C, or a `stop` file in the run directory) and a 40-minute deadline also fail the run.

The first run after the game inputs change builds the game data. In the December 2026 verification, this added 42 seconds; later runs reused the data and took 15 to 46 seconds for a selected file, including service builds and teardown.

Each run keeps its logs, private saves and native diagnostics under `temp/instances/<id>`. A passing run also removes its `data` folder, which holds the knowledge store. A failing run keeps the store and prints the instance path.

Plain Vitest with `USE_MOCK=false` refuses to start without the private launch environment, so it never connects to configured or default ports.

`scripts/tests/real-tier-mcp.ts` holds the shared helpers: `realTierRun()` returns the run's validated endpoints, `connectMcp()` connects a client over the run's transport and waits for the game, and `lua()` runs Lua through the `lua-executor` tool. MCP tests use the `mcpClient` from `tests/setup.ts`, which is already connected to the test game.

The real tier covers what a headless game can do. Desktop diplomacy panels, chat and transcript screens and deal screen conversations need the desktop UI, so they have no real-tier tests, only mock tests and Lua fixtures such as `scripts/tests/mcp-deal-gameplay.lua`. The Vox Agents `test:game` tier launches and kills desktop Civilization V, so it needs exclusive use of the desktop and never runs unattended.

In Sloth, use the cleared patterns for these commands:

| Pattern | Runs |
| --- | --- |
| `bridge-real`, `bridge-real-file` | `npm.cmd run test:real -w bridge-service`, for all files or the `file` slot |
| `mcp-real`, `mcp-real-file` | `npm.cmd run test:real -w mcp-server` |
| `mcp-stdio`, `mcp-stdio-file` | `npm.cmd run test:stdio -w mcp-server` |
| `mcp-mock-bridge`, `mcp-mock-bridge-file` | `npm.cmd run test:mock-bridge -w mcp-server` |
| `mcp-mock-bridge-stdio`, `mcp-mock-bridge-stdio-file` | `npm.cmd run test:mock-bridge:stdio -w mcp-server` |
| `vd-real-tier-check` | `node scripts/tests/real-tier-check.mjs`, described below |

For example, `sloth run mcp-real-file --slot file=mcp-server/tests/real/client.test.ts`. The real-tier patterns call `scripts/tests/real-tier.mjs` directly, as the npm scripts do, and take a file path from the repository root or absolute. Give the mock-bridge file patterns an absolute path.

`node scripts/tests/real-tier-check.mjs` verifies the real tiers end to end. It holds ports 4000 and 5000 with its own listeners, or records their existing owners without connecting. It runs all three suites, one selected file for each and a deliberately failing run. It then checks file selection, failure reporting, process exit, private store cleanup and preservation of the default listeners.

### Vox agents: six tiers

Each Vox Agents test script sets `TEST_TIER` for the tier it targets, so `npm test` and the other mock scripts pin the tier to `mock` and load the mock socket guard even when `TEST_TIER` is inherited as a live value. `vox-agents/vitest.config.ts` includes only `tests/<tier>/**`. Bare Vitest without `TEST_TIER` defaults to the mock tier; bare Vitest with an explicit `TEST_TIER` uses that tier.

| Tier | Command | Notes |
| --- | --- | --- |
| **Mock** | `npm test` or `npm run test:mock` | The default tier in `tests/mock/**`, with the MCP client replaced at the client seam. Tests run in-process, apart from those that launch fixture processes through `tests/helpers/launch-mock-fixture.mjs`, such as the Archivist source CLI tests. Telepathist coverage lives under `tests/mock/telepathist`; some of it skips unless a recorded telemetry database is in `vox-agents/telemetry/upload/`. |
| **Real** | `npm run test:real` | **Not wired.** `tests/real/` does not exist, and the script runs with `--passWithNoTests`, so it is a clean no-op. It does not start a game. |
| **Game** | `npm run test:game` | The live Civilization V tier in `tests/live/game/**`. It needs Windows and Civ V, uses one worker (`maxWorkers: 1`) with long timeouts, and is excluded from the default suite. Close Civ V before starting it: the tier refuses to run beside a running game and leaves that game open. |
| **OBS** | `npm run test:obs` | The live OBS tier in `tests/live/obs/**`. It needs OBS Studio with its WebSocket server, and is excluded from the default suite. |
| **Claude Code** | `npm run test:claude-code` | The live Claude Code tier in `tests/live/claude-code/**`. Short runs against the real CLI check that tools are called natively, their results reach the model, one query spans a run, and a second session reads the shared opening from the prompt cache. It needs a logged-in Claude Code CLI, uses a little subscription usage, and is excluded from the default suite. Rerun it after upgrading the Agent SDK or the Claude Code provider. |
| **Newspaper browser** | `npm run test:newspaper:browser` | Opt-in tests in `tests/browser/newspaper/**` for reader layout, replay controls, and image export. See [renderer testing](vox-agents/newspaper/reader/renderer.md#run-the-tests) for setup. |

Run the newspaper browser tier from the repository root. Root `npm run test:all` and mock coverage use the default mock tier for Vox Agents.

Set any required live service settings in the shell before starting its tier, for example `OBS_WS_PASSWORD` for a password-protected OBS WebSocket server. Because the game and OBS suites are environment-heavy and slow, the convention is firm: **don't touch the OBS tests unless you're changing OBS code, and don't touch the game tests unless you're changing the game-launch or process code.**

Only the resolved `mock` tier uses the Node socket guard and blocks unfaked child process launches. Use the test's MCP, provider, or sidecar fake; for HTTP integration, open a listener on `127.0.0.1` in the worker and use its assigned port. For Supertest, pass `request()` the server from `testServer(app)` in `scripts/tests/loopback-server.ts`, or from `listenForTest(app)` for an app made inside one test. The guard refuses `request(app)`, which listens on all addresses: macOS can give it a port that another program already holds on `127.0.0.1`, and that program then answers the test. Mock Archivist source CLI fixtures preload the guard in their child processes. Each Vitest invocation writes telemetry to its own temporary directory, removed after workers exit.

The browser tier uses installed Edge or Chrome to render built assets from a loopback fixture host. The Pictogram Bulletin test checks page requests against that host. Page request interception cannot measure browser or operating-system background traffic.

### Vox agents UI: a suite of its own

`vox-agents/ui` is a separate Vue project with its own `vitest.config.ts`, running in a jsdom environment with shared setup in `tests/setup.ts`. Tests under `tests/mock/**` mirror the app: the API client, stores, composables, router, presentation helpers, utilities, views, and components for chat, config, deals, logging, sessions, telemetry and shared widgets.

Its scripts are `npm test`, `npm run test:watch`, and `npm run test:coverage`, run from `vox-agents/ui`. Remember that root `test:all` already includes it. See [Portal](vox-agents/ui.md).

### Lua test scripts

The standalone Lua tests run outside Vitest. After the [Lua 5.1 interpreter](distribution/setup.md#lua-51-interpreter) is installed, run them from the repository root:

```bash
lua51 scripts/tests/newspaper-reader.lua
lua51 scripts/tests/mcp-player-opinions.lua
lua51 scripts/tests/mcp-player-options.lua
lua51 scripts/tests/mcp-player-summary.lua
lua51 scripts/tests/mcp-player-summary-quests.lua
lua51 scripts/tests/mcp-deal-gameplay.lua
lua51 scripts/tests/deal-transport.lua
lua51 scripts/tests/start-game-settings.lua
lua51 scripts/tests/keep-mods-active.lua
lua51 scripts/tests/leave-game.lua
lua51 scripts/tests/portal-menu.lua
```

## Headless game checks

These checks run outside Vitest. Checks that edit installed texts or databases, use the desktop game, or share experiment folders or other exclusive resources require exclusive access. Do not run two builds of the same configuration in one checkout. Keep Sloth jobs sequential in one copy. The isolated headless check owns its concurrent launches.

### Complete candidate Duel

In a separate Windows checkout with the installed inputs described below, build the candidate with `sloth run vd-build-release`. After it finishes, run `node scripts/tests/isolated-duel.mjs` from the root. In Sloth, no pattern is cleared for this command, so ask for a job and say in the reason that it needs the game slot:

```sh
sloth run --command "node scripts/tests/isolated-duel.mjs" --reason "Needs the game slot for one complete Duel"
```

Allow more than an hour including cleanup. It plays once to victory with two built-in AIs, Prince rules and native tactics, Quick Continents Duel, no city-states and map/sync seeds 12345/67890.

The command prints the launcher log and archive paths. Success requires a zero launcher exit within an hour, one server launch across the retained logs and a fresh victory summary with matching Release fingerprints and seeds. Report any changed inputs outside this run, such as installed SQL, Lua or desktop UI files. The check uses installed mod data and never deploys candidate assets.

### Isolated Windows headless checks

Use the [Windows player launcher](distribution/setup.md#isolated-windows-headless-checks) when checking a real headless game while another stack holds ports 4000 and 5000. From the repository root, run the repeatable checks:

```powershell
node scripts/tests/isolated-launcher-check.mjs
node scripts/tests/isolated-headless-check.mjs
```

Run `sloth run vd-isolated-launcher` on Windows with Node and project dependencies. Fake services exercise busy ports, an idle portal waking, Bridge replacement, shutdown, startup guidance and real-tier argument and exit forwarding without a game.

The game check needs Windows, the matching [Release gamecore and server](civ5-dll/building.md) built in a separate checkout, and readable activated mod inputs: Civ V with the mods that the [game data builder](vox-agents/agents/strategists/game-session.md#game-data) reads installed and enabled, including readable installed `VoxDeorum_Text.xml` files. No deployment or model keys are needed. It creates its own config and runs a two-seat built-in AI game through settings, turn advance, pause and recovery, checking the Deity tactical search override in the initial and recovered games, then loads a checkpoint alongside a second Duel and a desktop stand-in. It checks archive ownership against a newer save, interrupts Bridge, exits the loaded session and checks that the second batch completes with code 0. It also checks forced teardown, the game's refusal of bad decoder overrides (including a typo that stops the launcher before play), the refusal of a gamecore that ignores the beam selection, and that default listeners and installed texts are unchanged. See [`isolated-headless-check.mjs`](../../scripts/tests/isolated-headless-check.mjs) for its assertions. In Sloth run `sloth run vd-build-release`, then `sloth run vd-isolated-headless`.

For a scripted check use `launchOwner` in `scripts/tests/isolated-check-helpers.mjs`. Wait for addresses over the retained child channel, then subscribe to MCP before connecting. Wait for `GameSwitched` and verify the live game and Bridge pairing before issuing commands. Close your client and call `stopOwner` in cleanup. It allows 210 seconds before terminating that owner.

### VP64 inference startup

After the same Release build, run **`sloth run vd-isolated-inference`** in a worker copy with no staged `temp/vp64/release/bin/inference` folder. Leave the mod decoder override unset. Keep both checkouts free of other builds and games during the check.

The local Windows machine also needs a DirectML GPU, Git Bash, CMake, the sibling VDRL checkout with its [simulator toolchain and Python export dependencies](../../../vox-deorum-rl/docs/clients/inference.md#stage-for-vp64), and the shared headers, Python packages and DirectML DLLs under `F:/vox-deorum/vox-deorum-rl/build/vp64-runtime`.

The check builds the scorer and runtime targets in the worker copy, exports a tiny synthetic policy and stages it beside the Release server. Each Duel stops at the first scorer ready line in `TacticalInference.log` (four-minute startup limit per launch). Any earlier native fallback, including `native loading`, fails the check. Three launches expect width eight with `beamSelection=quality` when the package is left alone, `beamSelection=quality-diversity` with an explicit width-eight override, then `beamSelection=quality` when that override also sets `tacticalBeamSelection`. The check removes its temporary package and configs without deploying.

This checks package initialization and decoder selection. To verify execution, let an [inference game](civ5-dll/building.md#optional-tactical-scorer) reach a battle, then check the device log and a `policy` row in `TacticalPredictions.csv`. Include the first use of each graph in cold turn timings.

### Game data comparison

After a change to the game data builder, VP or VD's database files, compare the generated gameplay and localization databases against desktop Civ V. On Windows, build the [Release standalone server](civ5-dll/building.md), enable CP, VP, EUI Compatibility Files and VD in Civ V, and exit after loading the mods. If the installed mods changed since the last desktop load, repeat that load to refresh the reference cache. Run from the repository root with Civ V closed:

```sh
npm run gamedata -w vox-agents -- --compare
```

The command builds from the current game files, the mods enabled in `cache/Civ5ModsDatabase.db` in the Civ V user folder, all installed files of those mods and the user `Text` files. When [`VD_GAMEDATA_MODS`](vox-agents/agents/strategists/game-session.md#choosing-the-mods) is set, it builds the mods that setting lists instead, and the comparison is meaningful only when desktop Civ V has the same mods enabled. It runs a private copy of the Release server from `temp/vp64/release/bin` and leaves Civ V's cache untouched. Each run writes a new `temp/gamedata-check/build-*` folder, printed as `Output: <folder>`, with `build.log`, the two databases, `manifest.json` once the build succeeds, and the server's run folder `native-*`, whose `server.log` explains a server rejection. Nothing deletes these folders, so remove old ones by hand.

To inspect `build.log` without comparing databases, run:

```sh
npm run gamedata -w vox-agents
```

With `--compare`, the command then opens desktop Civ V's cached databases read-only, matches columns by name and counts duplicate rows. It prints each differing table as `<table>: <reason>`, such as `Units: 2 build-only rows, 0 desktop-only rows`, and adds `(accepted)` to the accepted ones. A clean run ends with `Game data matches desktop (apart from accepted differences).` The command exits with code 1 on any other difference or a failed build. The accepted differences are:

- Desktop's absolute `MODS` paths in the four map-script tables, which headless cannot select by path.
- Localization `ScannedFiles` rows, which desktop uses to track its cache.
- `sqlite_stat1` and `sqlite_stat4`, which hold SQLite query planner estimates and samples that can differ by engine version. All other tables, including `sqlite_sequence`, are checked.

The builder places each mod after the mods it depends on or references. Among mods whose dependencies and references are already placed, it takes the one with the lowest activation `RowID` in `Civ5ModsDatabase.db`, or the earliest in `VD_GAMEDATA_MODS` when that is set. The comparison with CP, VP, EUI and VD verifies their dependency order; the desktop order of mods with no dependency between them remains unverified. With another mod set, any difference still fails the comparison unless it is one of the accepted differences above.

To check whether the game data inputs have changed without building databases, print their fingerprint:

```sh
npm run --silent gamedata -w vox-agents -- --fingerprint
```

On success this prints only the SHA-256 input fingerprint, without creating an output folder or running the server. Missing or invalid inputs fail with diagnostics and exit code 1. It reads the Release server from `temp/vp64/release/bin`, like the builds above and Windows headless games, so the fingerprint names the build folder `temp/gamedata/<fingerprint>` a headless game would use. When `VD_BUILD_DIR` is set, as for the [Linux export](distribution/linux.md), it reads `release/bin` under that folder instead and describes the export's build. When `VD_GAMEDATA_MODS` is set, it describes the listed mods without opening the activation database, so with the same value it matches the build `npm run package:linux` ships.

## Before you submit

Nothing is enforced for you: neither of this repository's two GitHub Actions workflows, `.github/workflows/release.yml` and `generate-docs.yml`, runs tests or reacts to a pull request, so nothing blocks a merge if the suites fail. Run these by hand before you push:

1. `npm run build:all` from the repo root. This also builds `vox-agents/ui`, since the vox-agents build recurses into it.
2. `npm run test:all` from the repo root. For changes to newspaper layout, browser interactions, or export, also run the newspaper browser suite.
3. `npm run lint:all` from the repo root. Each of `bridge-service`, `mcp-server`, and `vox-agents` defines its own `lint` script over `src`. The UI has no lint script; use its `type-check` instead.
4. **For C++ changes:** from `civ5-dll`, run `.\build_vd.cmd` and `.\build_vd.cmd --release`. The DLL repository's [VD workflow](../../civ5-dll/.github/workflows/build_vd.yml) checks narrowing conversions, builds the x64 gamecore and standalone server, and verifies that the standalone server rejects live connections. For gameplay smoke tests, set `C5_RELEASE_TEST_DB` to a private database copy ([building](civ5-dll/building.md)).

Each workspace also has a `type-check` script if you want the TypeScript check without a full build.

## Conventions for writing tests

These hold across all four suites:

- Test files live in the project's `tests/` directory with a `.test.ts` extension, and **mirror the source structure** so a module and its test are easy to pair.
- Shared setup (the mock server, the MCP client, or whatever the suite has in common) is in the setup files each `vitest.config.ts` names, usually `tests/setup.ts`. The MCP Server's mock tiers use `tests/mock.setup.ts` and `tests/mock-bridge/setup.ts`.
- Use nested `describe` blocks and the `"should …"` naming convention for test names.

Each component's `AGENTS.md` carries the binding, directory-specific rules. Read it before writing tests in that workspace.
