# civ5-dll: Building and Deploying

Run `.\build_vd.cmd` from `civ5-dll` to build the Debug x64 gamecore and standalone server together. The Python entry point `python build_vd.py` takes the same arguments. Building leaves the installed game alone.

Use Windows x64, Python 3.11+, Visual Studio 2022 Community with Desktop development with C++, CMake and Ninja, and LLVM 20.1.8 at the [VP64 build paths](../../../civ5-dll/64bit/BUILDING.md). The standalone build skips the Win32 proxy and live EXE address tables.

The VP64 gamecore adds the C++14 command walk and tactical actor encoder under `VoxDeorumRL/inference/` to the common source list. Edit the originals in the sibling `vox-deorum-rl` checkout and run `python simulator/scripts/deploy.py` there before rebuilding. Win32 skips these files and always uses native search.

| Command | Result |
| --- | --- |
| `.\build_vd.cmd --release` | Build both targets with the upstream profile for the DLL. |
| `.\build_vd.cmd --dll` | Rebuild just the DLL and support libraries. |
| `.\build_vd.cmd --server` | Reuse the matching DLL build and refresh the standalone binaries. |
| `.\build_vd.cmd --deploy` | Build both and replace the installed live code package. |
| `.\build_vd.cmd --deploy --assets` | Also copy VP gameplay and UI files and the sibling `civ5-mod` when present. |

Add `--release` to any of these commands. Look under `../temp/vp64/debug` or `../temp/vp64/release`: `deps/dll` holds the DLL and symbols, `deps/logs` records build steps, and `bin` holds the standalone bundle after a server build. Set `VD_BUILD_DIR` to change the output and cache root. Keep it outside the submodule.

[Headless games](../vox-agents/agents/strategists/game-session.md#game-data) and `npm run gamedata -w vox-agents` build their game databases by running the Release server as `VP64Server.exe --build-database <config>`. A Release server built before this mode existed cannot do that, and the launch stops with `does not support database-only builds`. Rebuild it with `.\build_vd.cmd --release`.

Set `C5_RELEASE_TEST_DB` to a private **copy** of the matching Civ5DebugDatabase.db to run gameplay smoke tests. Without it, the build checks narrowing conversions and links the binaries, skipping gameplay. Release verifies the cached profile against `64bit/deps/dll.lock`. Expect a retraining warning because VD differs from the training commit. See `deps/build_all.json` for profile diagnostics. CI checks both configurations and uploads only Release binaries and symbols on pushes and manual runs.

## Optional tactical scorer

The gamecore builds without ONNX. To test [tactical inference](unit-ai/commands/reference.md#settings), supply a separate `inference/` folder beside the loaded x64 gamecore. Put `vox_scorer.dll`, the DirectML build of `onnxruntime.dll` and its matching dependencies there. Put the complete model export (manifest and graphs) in `inference/model/`. Automatic staging is still pending.

| Gamecore | Example manifest |
| --- | --- |
| Standalone Release | `temp/vp64/release/bin/inference/model/manifest.json` |
| Live | `(1) Community Patch/VP64/inference/model/manifest.json` |

When enabled, VP64 starts loading in the background at game start or reload. Engagements use native search while loading. Check `TacticalInference.log` for the selected adapter and fallback reasons. Start the standalone server with `--dll-logs` to save this log.

## Live deployment

Close the game and start with VP64 0.1b9 installed over standard 22-civ VP 5.5.1 in MODS. The command uses the VP64 installer's remembered folders. Override them with `CIV5_MY_GAMES` (the folder containing MODS) and `CIV5_GAME_DIR` (the folder containing Assets).

Deployment verifies and extracts the cached official installer with innoextract. It replaces the proxy, live server, helper, libraries and package defaults. As a temporary workaround, deployment preserves existing `shell_composite.dll`, `shell_composite.sha256` and `shell_composite.ini` files and installs any that are missing. It preserves the original x86 fallback DLL and the proxy setting in `vpproxy.ini`. If you switched VP64 off, enable it with `vp64helper` before testing. Your gamecore goes under `(1) Community Patch/VP64` with local hashes and an empty purity list. The standalone server rejects live connections. Check `vpproxy.log` for `DLL build local` and confirm the game runs in x64 mode.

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
