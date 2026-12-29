# civ5-dll: Building and Deploying

Run `.\build_vd.cmd` from `civ5-dll` to build the Debug x64 gamecore and standalone server together. The Python entry point `python build_vd.py` takes the same arguments. Building leaves the installed game alone.

Use Windows x64, Python 3.11+, Visual Studio 2022 Community with Desktop development with C++, CMake and Ninja, and LLVM 20.1.8 at the [VP64 build paths](../../../civ5-dll/64bit/BUILDING.md). Desktop builds also need the x86 MSVC tools and a Windows SDK with `fxc.exe`. Set `SDKVER` to select a specific installed SDK. Packaging the full ZIP also requires VC9 SP1 and Windows SDK 7.0 for the proxy and helper. The standalone build skips the Win32 proxy and live EXE address tables.

The VP64 gamecore adds the C++14 command walk and tactical actor encoder under `VoxDeorumRL/inference/` to the common source list. Edit the originals in the sibling `vox-deorum-rl` checkout. Win32 skips these files and always uses native search.

A DLL change can also affect the simulator in that checkout. Its [downstream check](../../../../vox-deorum-rl/docs/commands.md#check_downstreampy) updates the affected copies, including these, and runs the matching checks. Outside Sloth, run `python simulator/scripts/check_downstream.py` there before committing a DLL or simulator change. In Sloth, submission runs it for you; use `sloth run vd-downstream` only to get updated copies or evidence before testing.

| Command | Result |
| --- | --- |
| `.\build_vd.cmd --release` | Build both targets with the upstream profile for the DLL. |
| `.\build_vd.cmd --dll` | Rebuild just the DLL and support libraries. |
| `.\build_vd.cmd --server` | Reuse the matching DLL build and refresh the standalone binaries. |
| `.\build_vd.cmd --desktop` | Build the DLL, desktop server and compositor without a game installation. Add `--server` to reuse the matching DLL. |
| `.\build_vd.cmd --release --bundle` | Build the complete `VD64-desktop.zip` from a clean checkout, including the x86 proxy and helper. |
| `.\build_vd.cmd --deploy` | Build the DLL and both servers, then install the desktop package. Add `--dll` to skip the standalone server. |
| `.\build_vd.cmd --deploy --assets` | Also copy VP gameplay and UI files and the sibling `civ5-mod` when present. |

Add `--release` to any of these commands. Look under `../temp/vp64/debug` or `../temp/vp64/release`: `deps/dll` holds the DLL and symbols, `deps/logs` records build steps, and `bin` holds the standalone bundle. The desktop bundle goes in `desktop/bin`. Set `VD_BUILD_DIR` to change the output and cache root. Keep it outside the submodule.

[Headless games](../vox-agents/agents/strategists/game-session.md#game-data) and `npm run gamedata -w vox-agents` build their game databases by running the Release server as `VP64Server.exe --build-database <config>`. A Release server built before this mode existed cannot do that, and the launch stops with `does not support database-only builds`. Rebuild it with `.\build_vd.cmd --release`.

Set `C5_RELEASE_TEST_DB` to a private **copy** of the matching Civ5DebugDatabase.db to run gameplay smoke tests. Without it, the build checks narrowing conversions and links the binaries, skipping gameplay. Release verifies the cached profile against `64bit/deps/dll.lock`. Expect a retraining warning because VD differs from the training commit. See `deps/build_all.json` for profile diagnostics. CI checks both standalone configurations and builds and checks the complete desktop ZIP with the Release DLL. On a successful branch push it [publishes the desktop bundle](../distribution/releasing.md#publishing-the-desktop-bundle).

## Local cleanup

In a Windows source checkout, stop the server, builds and game sessions before clearing `temp/`. Finish any recovery first and keep any instance logs or captures you need. Removing `temp/vp64/` requires a rebuild and staging the inference package again. Clearing the sibling RL checkout's `temp/vp64/` only removes its exported graphs.

Keep `out/`, game archives and telemetry. Older checkouts stored Oracle experiments in `temp/oracle/`. Move those results to `out/oracle/` before cleanup. Packaged Linux installs include required game data in `temp/`.

## Optional tactical scorer

The gamecore builds without ONNX. First [build the Windows x64 scorer and export a checkpoint](../../../../vox-deorum-rl/docs/clients/inference.md#stage-for-vp64) in the sibling VDRL checkout. Close the server or game. From `civ5-dll`, choose one command after setting these paths:

```powershell
$scorer = '../../vox-deorum-rl/build/llvm-mingw/simulator/vox_scorer.dll'
$runtime = 'C:/vp64-runtime/onnxruntime/capi'
$model = 'C:/models/policy-a'
# Standalone Release (omit --release for Debug)
.\build_vd.cmd --release --inference $scorer $runtime $model
# Live only, after checking the deployment prerequisites below
.\build_vd.cmd --release --dll --deploy --inference $scorer $runtime $model
```

Omit `--dll` from the live command to stage both. Only `--deploy` writes to the installation. Each selected target gets a fresh `inference/` beside its gamecore, containing `vox_scorer.dll`, every DLL from the runtime directory (including `onnxruntime.dll` and `DirectML.dll`) and the complete export under `model/`. Keep inputs outside the output folders. To swap compatible weights, set `$model = 'C:/models/policy-b'` and repeat the chosen command with the same scorer and runtime. This replaces the old graphs without recompiling the scorer.

| Gamecore | Example manifest |
| --- | --- |
| Standalone Release | `temp/vp64/release/bin/inference/model/manifest.json` |
| Live | `(1) Community Patch/VP64/inference/model/manifest.json` |

Staging leaves [tactical inference](unit-ai/commands/reference.md#settings) off by default. If installed gameplay files lack the settings or need updating, add `--assets` to the live command before editing them. This overwrites local XML edits. Model changes alone need no asset refresh.

For Strategist, [configure one comparison](../vox-agents/agents/strategists/game-session.md#compare-tactical-search-in-one-game) on either host without editing shared files.

For a game-wide default, in `(1) Community Patch/Database Changes/NewCustomModOptions.xml` used to build the game database, set `VOX_TACTICAL_INFERENCE` to 1 for major AI civilizations or 2 to include city-states (0 disables it). Also tick Vox Deorum Tactical Search or set `VOX_TACTICAL_OPERATIONAL_LOOP` to 1. Rebuild any reused standalone database after changing settings.

When enabled, VP64 starts checking the package in the background at game start or reload. The first eligible engagement waits for that check. Each new graph size or batch width can pause the turn while the scorer builds its session. The scorer reuses those sessions for the rest of the game. A failed load or a position too large for the package still allows native search.

Start the standalone server with `--dll-logs` to save `TacticalInference.log`. The `Tactical scorer ready:` line confirms the package and decoder. DirectML can still show a pending device at this point. The first successful score logs `Tactical scorer device:` with the selected adapter. Check `TacticalPredictions.csv` for `policy` rows to confirm actual play.

For a game-wide decoder override, add `VOX_TACTICAL_DECODER` to the same file: `1` greedy, `2` outcome, `4` sampled or `5` outcome-beam. `0` or no row keeps the scorer package's choice. `VOX_TACTICAL_CANDIDATES` and `VOX_TACTICAL_TEMPERATURE` rows go with it, under the same [rules as a Strategist override](../vox-agents/agents/strategists/game-session.md#decoder-override-checks), which replaces all three rows when present. An invalid row, such as decoder `3`, width `2.5` or a width without a decoder, keeps native search, and so does a scorer package this gamecore cannot play. The log gives the reason.

To check batching, run `outcome-beam` with four candidates. Look for `decoder=outcome-beam candidates=4` and `batchAPI=1` on the ready line. VP64 scores the shared root once. When partial plans diverge, `first successful batch states=4`, for example, confirms that the scorer accepted four distinct states together at one command depth. VP64 logs only the first successful batch per load. The scorer can split that request into smaller model runs depending on graph availability and capacity. With `batchAPI=0`, VP64 calls the scorer once per distinct state. Single states always use the original call.

### Live VP64 under Wine on Apple silicon

Use the same game settings and ONNX export. For a separate Wine installation, build `vox_scorer_proxy` on Windows and copy `vox_scorer_proxy.dll` to `(1) Community Patch/VP64/inference/vox_scorer.dll` with the game closed. Skip Windows `--inference` staging here: it replaces that directory with the DirectML distribution. Keep the model and Core ML runtime on the Mac.

Follow [launch and check live VP64](../../../../vox-deorum-rl/docs/clients/inference.md#launch-and-check-live-vp64) to build the arm64 helper and wrap the existing Wine command. The installer can use this same entry point. With inference disabled, launch as usual without the wrapper.

Upgrade the gamecore and scorer together. For Wine, rebuild the proxy and native helper too. The proxy allows five minutes for loading and five minutes per scoring request, including any first-use session builds. An older proxy can disconnect after three seconds. Compatible ONNX packages work without re-export or manual preparation.

## Live deployment

Close the game and start with VP64 0.1b10 installed over standard 22-civ VP 5.5.1 in MODS. The command uses the VP64 installer's remembered folders. Override them with `CIV5_MY_GAMES` (the folder containing MODS) and `CIV5_GAME_DIR` (the folder containing Assets).

For a copy installed by the VD installer, use `python -B scripts\packaging\prepare-vp64.py --deploy --debug` from the repository root. It updates the recorded helper hash so Windows can restore settings during an upgrade or uninstall. Direct `build_vd.cmd --deploy` replaces the helper without updating the record. If you already ran it, run the Python command before upgrading or uninstalling.

Desktop builds support **Steam 4390913 and 26577625**. The server, renderer and x86 compositor use the same address tables. The [header generator](../../../civ5-dll/64bit/tools/exebuild/emit_header.py) reads 4390913 from the committed catalogue and 26577625 from the standard server in the verified VP64 0.1b10 installer. It checks the combined header against `VD_HEADER_SHA256`. When updating VP64, verify the stock server offsets and generated header against both Steam builds before changing that digest. Keep generated tables local.

`--deploy` checks `CivilizationV_DX11.exe` before building. A missing or incompatible EXE stops deployment. The stock installer supplies the proxy, helper, libraries and package defaults. Deployment installs the three binaries from `desktop/bin`, records the server and gamecore hashes in `VP64/manifest.json` and pairs the proxy with the new compositor in `shell_composite.sha256`.

Deployment preserves the original x86 fallback DLL and the proxy setting in `vpproxy.ini`. If you switched VP64 off, enable it with `vp64helper` before testing. Your gamecore goes under `(1) Community Patch/VP64` with local hashes and an empty purity list. The standalone server rejects live connections.

Check `vpproxy.log` for `DLL build local`. In the same run's `server.log`, look for `ConnectionService paired VM: enabled` and a nonzero `ConnectionService gameplay VM` address with `locale ready`.

`--assets` refreshes gameplay, Squads and the installed UI variant. It removes obsolete mod manifests and loose UI scripts. The game cache stays in place. The presence of `(3a) VP - EUI Compatibility Files` selects EUI, including UI_bc1 and excluding the two top-level non-EUI Lua folders. Use the VP installer to switch variants.

## Manual Win32 diagnosis

For a comparison build, use Windows SDK 7.0 or 7.0A, VC9, clang-cl and lld-link. Run from `civ5-dll` in PowerShell:

```powershell
$env:Path = "$(Get-Location);$env:Path"
python build_vp_clang_sdk.py --config debug
```

Keep `clang-output/Debug/CvGameCore_Expansion2.dll` in the build folder. The same filename in the installed Community Patch belongs to the VP64 proxy. For the optional v90 IDE build, see the [Win32 toolchain guide](../../../civ5-dll/docs/build-toolchain.md).

## RL capture and header compatibility

**RL capture** is optional recording of game state and actions for reinforcement learning. The shared header for the recorded types is maintained in the sibling `vox-deorum-rl/simulator/schema/shared/VoxRlTypes.h`.

The DLL must match the game's **application binary interface (ABI)**, including the memory layout of C++ standard-library (STL) objects. When compiling the game DLL (`CVGAMECOREDLL_EXPORTS`), the header supplies `_SECURE_SCL=0` and `_HAS_ITERATOR_DEBUGGING=0` if they are undefined. RL sources built without the game precompiled header must include it before system or STL headers so these settings take effect in time.

Rebuild all objects after changing these settings. Mixed layouts can crash mod loading even when RL capture is disabled.

## Running a full session

The DLL on its own has nothing to talk to. A real Vox Deorum session also needs the bridge service, MCP server, and agents running, so the connection service has a client. The [setup guide](../distribution/setup.md) covers bringing up the whole stack, and the Vox Deorum launch scripts wire it together.

## Debugging

1. Run `.\build_vd.cmd --deploy` and keep the matching PDB in `debug/deps/dll`.
2. Start the game with the mod.
3. Attach Visual Studio to `VP64Server.exe` for x64 gamecore breakpoints.

From there you can set breakpoints in the gamecore and inspect crashes. The relevant submodule references:

- **[DEVELOPMENT.md](../../../civ5-dll/DEVELOPMENT.md)**: the full debug-attach workflow, how to enable in-game logging for bug reports, and Visual Studio's CPU and memory diagnostic tools.
- **[Minidump Guide](../../../civ5-dll/docs/minidumps.md)**: how to read the minidump the game writes when it crashes.
- **[Database reference](../../../civ5-dll/docs/db.md)**: game-database schema questions.
