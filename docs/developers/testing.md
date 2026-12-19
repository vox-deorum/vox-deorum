# Testing

Vox Deorum has four automated test suites, all on **[Vitest](https://vitest.dev)** and never Jest: one for each of the three TypeScript services, plus one for the Vue web UI that ships inside `vox-agents/ui`.

The guiding idea is that a test should exercise a component **the way the real stack uses it**: through the MCP client, through the bridge's HTTP API, through both transports, rather than reaching past the seams to call internals directly.

The DLL and the mod, being C++ and in-game Lua, are verified by building and by running the game rather than by a unit harness. This page covers the Node.js side. For how to build and run the stack the tests sometimes drive, see the [build and setup guide](distribution/setup.md).

## Nothing is enforced for you

The repository has two GitHub Actions workflows: `.github/workflows/release.yml` and `generate-docs.yml`. **Neither runs tests**, and there is no workflow that reacts to a pull request. Nothing blocks a merge if the suites fail.

That makes the pre-submit routine below a matter of discipline rather than automation. Run it by hand before you push.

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

The bridge talks to a named pipe, so its tests can run against either a **mock DLL server** that implements the full IPC protocol or the **real** game. The `USE_MOCK` environment variable chooses the mode:

- `npm test` (`USE_MOCK=true`, the default) runs with mocks, so the suite is fast and needs no game.
- `npm run test:real` (`USE_MOCK=false`) targets `bridge-service/tests/real/` against a live Civilization V DLL. It is live-only by design.

The mock implements the whole protocol, including registering Lua functions dynamically and simulating game events with adjustable response delays, so integration paths are covered without a running game.

Mock setup ignores inherited HTTP and IPC bindings. It binds HTTP to `127.0.0.1` on an OS-assigned port, uses fresh DLL and event pipe names, and leaves the event pipe off unless a test explicitly enables it. Read the bound address from the listener for REST, SSE, or a mock external callback. When testing shutdown URL publication, point `BRIDGE_SHUTDOWN_URL_FILE` at a file in a directory owned by the test.

Manual pause in the mock tier uses a fresh `TEST_PAUSE_MUTEX_NAME`. The bridge reads this variable only with `NODE_ENV=test`. The live DLL tier clears it and, like a normal bridge, uses `TurnByTurn`.

### MCP server: both transports

The MCP server supports stdio and HTTP transports, and the rule is that tests must pass on **both**. The `TEST_TRANSPORT` environment variable selects which; HTTP is the default and `npm run test:stdio` forces stdio.

The default `npm test` and `npm run test:mock` run `tests/mock/` and `tests/newspaper/`. Most tests use in-process dependencies; the transport contract tests start the source server and exercise both HTTP and stdio without a running game. For a tool test, use the client helpers in `tests/mock/tool-client.ts` or the real-tier `mcpClient` from `tests/setup.ts`. The client exercises the tool's input handling, errors, and output as an agent sees them.

Mock and newspaper tests block outbound Node TCP and IPC connections except to loopback TCP listeners opened by the same process and still listening. The source stdio fixtures install the same guard before startup. Fake Bridge Service responses and events at their client seams, or open an HTTP fixture on loopback with port `0` and use its bound address.

`npm run test:real` runs `mcp-server/tests/real/`, booting the real MCP server against a separate Bridge Service on a mock DLL through `tests/real.setup.ts`. The bridge publishes its OS-assigned loopback port to a fresh shutdown URL file and uses its own DLL pipe and test mutex. Both transports use that bridge. This stack needs no copy of Civilization V, but some existing real-tier tests still expect live game data.

### Vox agents: six tiers

Each Vox Agents test script sets `TEST_TIER` for the tier it targets, so `npm test` and the other mock scripts pin the tier to `mock` and load the mock socket guard even when `TEST_TIER` is inherited as a live value. `vox-agents/vitest.config.ts` includes only `tests/<tier>/**`. Bare Vitest without `TEST_TIER` defaults to the mock tier; bare Vitest with an explicit `TEST_TIER` uses that tier.

| Tier | Command | Notes |
| --- | --- | --- |
| **Mock** | `npm test` or `npm run test:mock` | The default tier in `tests/mock/**`, with the MCP client replaced at the client seam. Tests run in-process, except the Archivist CLI test, which runs the source CLI as a child process against temp fixtures. Telepathist coverage lives under `tests/mock/telepathist` and skips when recorded telemetry is unavailable. |
| **Real** | `npm run test:real` | **Not wired yet.** `tests/real/` does not exist, and the script runs with `--passWithNoTests`, so it is a clean no-op. The tier is reserved for a future out-of-process run against a real MCP server over a mock-DLL bridge. |
| **Game** | `npm run test:game` | The live Civilization V tier in `tests/live/game/**`. It needs Windows and Civ V, uses one worker (`maxWorkers: 1`) with long timeouts, and is excluded from the default suite. |
| **OBS** | `npm run test:obs` | The live OBS tier in `tests/live/obs/**`. It needs OBS Studio with its WebSocket server, and is excluded from the default suite. |
| **Claude Code** | `npm run test:claude-code` | The live Claude Code tier in `tests/live/claude-code/**`. A short run against the real CLI checks that tools are called natively, their results reach the model, and one query spans the run. It needs a logged-in Claude Code CLI, uses a little subscription usage, and is excluded from the default suite. Rerun it after upgrading the Agent SDK or the Claude Code provider. |
| **Newspaper browser** | `npm run test:newspaper:browser` | Opt-in tests in `tests/browser/newspaper/**` for reader layout, replay controls, and image export. See [renderer testing](vox-agents/newspaper/reader/renderer.md#run-the-tests) for setup. |

Run the newspaper browser tier from the repository root. Root `npm run test:all` and mock coverage use the default mock tier for Vox Agents.

Set any required live service settings in the shell before starting its tier, for example `OBS_WS_PASSWORD` for a password-protected OBS WebSocket server. Because the game and OBS suites are environment-heavy and slow, the convention is firm: **don't touch the OBS tests unless you're changing OBS code, and don't touch the game tests unless you're changing the game-launch or process code.**

Only the resolved `mock` tier uses the Node socket guard and blocks unfaked child process launches. Use the test's MCP, provider, or sidecar fake; for HTTP integration, open a loopback listener in the worker and use its assigned port. Mock Archivist source CLI fixtures preload the guard in their child processes. Each Vitest invocation writes telemetry to its own temporary directory, removed after workers exit.

The browser tier uses installed Edge or Chrome to render built assets from a loopback fixture host. The Pictogram Bulletin test checks page requests against that host. Page request interception cannot measure browser or operating-system background traffic.

### Isolated Windows headless checks

Use the [isolated Windows launcher](distribution/setup.md#isolated-windows-headless-checks) when checking a real headless game while another stack holds ports 4000 and 5000. Build the matching Release gamecore and server in a separate checkout. No deployment or model keys are needed for a built-in AI game.

A check script follows these steps:

1. Choose an absolute, unused `temp/checks/<name>` directory in the checkout, with a short name so the whole path stays within 108 characters. Set `VD_ISOLATED_RUN_DIR` in the child environment and start `scripts\vox-deorum.cmd strategist --config self-play.json --headless`. Keep the launcher process and the chosen path. The launcher creates the directory exclusively. To resume a save instead, also set `VD_ISOLATED_LOAD_SAVE` to its absolute path and add `--load`; the launcher [copies that save](distribution/setup.md#isolated-windows-headless-checks) into the run's private saves before any service starts.
2. Wait up to four minutes for its `endpoints.json` file, while checking that the launcher still runs. The file appears atomically, after all three HTTP services have listened. For example:

   ```json
   {
     "bridge": "http://127.0.0.1:52114",
     "mcp": "http://127.0.0.1:52115/mcp",
     "gamepipe": "vd-2bc1688343dc4f33933a669d3759bec4",
     "gameTcpPort": 52116,
     "pauseMutex": "TurnByTurn_vd-2bc1688343dc4f33933a669d3759bec4",
     "eventPipe": "events_vd-2bc1688343dc4f33933a669d3759bec4"
   }
   ```

3. Validate all fields. Connect an MCP HTTP client to `mcp` and install a handler for `vox-deorum/game-event` before connecting. Wait for `GameSwitched` and keep `data.gameID` for assertions. A newly connected client receives this notification even if the game's mappings were already ready. Give this step its own deadline (the real check allows 15 minutes for a first game data build), separate from the service discovery deadline. HTTP health alone is insufficient for game queries.
4. Call game tools such as `get-game-settings` and observe subsequent `PlayerDoneTurn` events. For connection checks, compare the discovery identity with `GET /stats` at `bridge`: `dll.instance`, `dll.remotePort`, `dll.pauseMutex`, and `eventPipe.pipeName`. Recovery keeps these identities and the private save prefix. Fail on invalid discovery, an early exit, disconnect before a query, or timeout. Never substitute default ports or reuse an earlier run's discovery.
5. In a finally block, close the MCP client and write an empty `stop` file to the same directory. Allow up to 210 seconds for the launcher to finish (Vox Agents first, then MCP and Bridge, with forced job cleanup if needed). If the launcher hangs, terminate its own PowerShell owner after checking the PID and start time recorded in `owner.json`. Closing its job handle stops only its descendants. Confirm exit before cleaning transient files; keep the private results and diagnostics. Never search for an image name to kill.

Run the repeatable checks from the repository root:

```powershell
node scripts/tests/isolated-launcher-check.mjs
node scripts/tests/isolated-headless-check.mjs
```

The launcher check uses fake services and default-port listeners, tests refusal and cancellation, and checks whether surviving descendants are terminated. If either default is already held, it observes the original listener PID without connecting or stopping it. The game check starts a two-seat built-in AI game, verifies settings, advance, pause and recovery before stopping, then tests abrupt teardown. In Sloth request the Windows game-check resource for the second command.

Private saves and recordings live under the run's `Documents` folder; native run directories and diagnostics live under the run's `tmp` folder. Knowledge, telemetry, archive and game-data snapshots stay in the checkout. Installed game inputs are read by the [game data builder](vox-agents/agents/strategists/game-session.md#game-data). Checks that edit installed texts or databases, use the desktop game, or share experiment folders or other exclusive resources still require exclusive access. Do not run two builds or launchers in the same checkout.

### Game data comparison

After a change to the game data builder, VP or VD's database files, compare the generated gameplay and localization databases against desktop Civ V. On Windows, build the [Release standalone server](civ5-dll/building.md), enable CP, VP, EUI Compatibility Files and VD in Civ V, and exit after loading the mods. If the installed mods changed since the last desktop load, repeat that load to refresh the reference cache. Run from the repository root with Civ V closed:

```sh
npm run gamedata -w vox-agents -- --compare
```

The command builds from the current game files, activated mods, installed mod manifests and user `Text` files, using a private copy of the Release server. It leaves Civ V's cache untouched. The output folder under `temp/gamedata-check` contains the two databases, input manifest and `build.log`. The comparison matches columns by name and counts duplicate rows. It exits with code 1 on unexpected differences. The accepted differences are:

- Desktop's absolute `MODS` paths in the four map-script tables, which headless cannot select by path.
- Localization `ScannedFiles` rows, which desktop uses to track its cache.
- `sqlite_stat1` and `sqlite_stat4`, which hold SQLite query planner estimates and samples that can differ by engine version. All other tables, including `sqlite_sequence`, are checked.

To check whether the game data inputs have changed without building databases, use the same installation and Release binaries:

```sh
npm run --silent gamedata -w vox-agents -- --fingerprint
```

This prints only the SHA-256 input fingerprint on success. It reads the installed game files, enabled mods, user text and Release server binaries without creating an output folder or running the server. Missing or invalid inputs still fail with diagnostics.

The builder orders mods after their dependencies and references, choosing the lowest activation RowID from Civ V's selection database among eligible mods. The CP, VP, EUI and VD comparison verifies their dependency order; independent desktop ties remain unverified. A difference with another mod set still fails the comparison unless it is one of the accepted differences above.

### Vox agents UI: a suite of its own

`vox-agents/ui` is a separate Vue project with its own `vitest.config.ts`, running in a jsdom environment with shared setup in `tests/setup.ts`. Tests under `tests/mock/**` mirror the app: API clients, stores, composables, views, and components for chat, deals, logging, sessions, and telemetry.

Its scripts are `npm test`, `npm run test:watch`, and `npm run test:coverage`, run from `vox-agents/ui`. Remember that root `test:all` already includes it. See [Agents UI](vox-agents/ui.md).

### Lua test scripts

The standalone Lua tests run outside Vitest. After the [Lua 5.1 interpreter](distribution/setup.md#lua-51-interpreter) is installed, run them from the repository root:

```bash
lua51 scripts/tests/newspaper-reader.lua
lua51 scripts/tests/mcp-player-opinions.lua
lua51 scripts/tests/mcp-player-options.lua
lua51 scripts/tests/mcp-player-summary.lua
lua51 scripts/tests/mcp-player-summary-quests.lua
lua51 scripts/tests/mcp-deal-gameplay.lua
lua51 scripts/tests/start-game-settings.lua
```

## Before you submit

Nothing checks this for you, so run it yourself:

1. `npm run build:all` from the repo root. This also builds `vox-agents/ui`, since the vox-agents build recurses into it.
2. `npm run test:all` from the repo root. For changes to newspaper layout, browser interactions, or export, also run the newspaper browser suite.
3. `npm run lint:all` from the repo root. Each of `bridge-service`, `mcp-server`, and `vox-agents` defines its own `lint` script over `src`. The UI has no lint script; use its `type-check` instead.
4. **For C++ changes:** from `civ5-dll`, run `.\build_vd.cmd` and `.\build_vd.cmd --release`. The [VD workflow](../../civ5-dll/.github/workflows/build_vd.yml) checks narrowing conversions, builds the x64 gamecore and standalone server, and verifies that the standalone server rejects live connections. For gameplay smoke tests, [supply a private database copy](civ5-dll/building.md).

Each workspace also has a `type-check` script if you want the TypeScript check without a full build.

## Conventions for writing tests

These hold across all four suites:

- Test files live in the project's `tests/` directory with a `.test.ts` extension, and **mirror the source structure** so a module and its test are easy to pair.
- Shared setup lives in `tests/setup.ts`: the mock server, the MCP client, or whatever the suite has in common.
- Use nested `describe` blocks and the `"should …"` naming convention for test names.
- Test through the public seam (the MCP client, the HTTP endpoint, the mock DLL) rather than calling internals. This survives refactors and catches the bugs an agent would actually hit.
- Production code uses the Winston logger only. `console.log/error/warn` is acceptable **in tests** but never in shipped code.

Each component's `AGENTS.md` carries the binding, directory-specific rules. Read it before writing tests in that workspace.

## What isn't unit-tested

The C++ DLL and the in-game Lua mod aren't covered by these suites.

- The **DLL** is verified by compiling it and by running the game with the debug build attached. Its connection service is exercised end to end whenever the stack runs against a real game.
- The **mod** is validated in-game: enabling it, generating a world, and confirming the events and UI hooks fire.

The mock-DLL path in the bridge tests is what lets the Node.js side cover the IPC contract without any of that.
