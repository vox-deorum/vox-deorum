# Who owns what in an upstream merge

Read this page before pulling VP64 (the 64-bit Vox Populi) or VP32 (Vox Populi itself) into Vox Deorum (VD). [Pull VP64 and VP32](upstream-pulls.md) covers the commands, and [Differences from Vox Populi](vp-differences.md) lists the game rules VD changed on purpose. Paths below are relative to `civ5-dll/`, and gamecore files are in `CvGameCoreDLL_Expansion2/`.

**In tactical regions VD's version wins, even where Git merges cleanly.** The owner decides which newer upstream changes there to add. List them for the owner, and record each answer in the [decision log](#decision-log).

## VD's version wins

Restore these files whole from VD HEAD before resolving anything else.

| Region | Files |
| --- | --- |
| Tactical AI | `CvTacticalAI.*`, `CvTacticalAnalysisMap.*`, `VoxTactical/`, `VoxDeorumRL/` |
| Danger | `CvDangerPlots.*`, `CvDangerReachCache.*`, `CvDangerList.h` |
| Military and pathfinding | `CvMilitaryAI.*`, `CvAIOperation.*`, `CvArmyAI.*`, `CvAStar*` |

In the shared files below, VD's version wins for the named part. Merge the rest of each file as a normal three-way merge, which keeps all other VD changes. Examples are `getTacticalSearchHandicap` in `CvGame.h`, and the extra source files and `ws2_32.lib` in `build.py`.

| File | VD's version wins for |
| --- | --- |
| Every gamecore file that reports danger changes, such as `CvUnit.cpp`, `CvPlot.cpp`, `CvCity.cpp` and `CvTeam.cpp` | Calls to `CvDangerReachCache`. |
| `CvPlayerAI.*`, `CvGame.h` | The removal of the citadel plot scan (`GetTopCitadelPlotsCached`) and its helper `VP64IsClosestCityPlotsMapDirty`. |
| `64bit/server/src/srv_ifaces.cpp` | Early flushing of `TacticalInference.log`. |
| `64bit/tools/x64-dll/build.py` | The removal of the rows for the [removed packages](#renamed-and-removed-code), and `VOX_POPULI_VERSION`, which recordings store. It comes from `MyAppVersion` in `VPSetupData.iss`. |

## Upstream's version wins

- Everything VD has not changed, which is most of `64bit/`, including polar ice culling.
- Gameplay fixes outside the tactical regions, unless they change a rule in [Differences from Vox Populi](vp-differences.md).
- VD fixes that upstream has adopted. Take upstream's form and remove VD's copy.

## Keep both

This table names the parts that are easy to lose. It is not a full list, so keep VD's other changes in these files too.

| File | From VD | From VP64 |
| --- | --- | --- |
| `srv_main.cpp`, `srv_lua.cpp` and `remote/srv_remote_lua.cpp` in `64bit/server/src/` | Bridge polling while paused, launcher watch, `--build-database`, map-script scan, ConnectionService's own Lua state | Its other changes |
| `CvDllNetInitInfo.cpp` | Major civilization limit, sent after the known players table | Length check on that table |
| `CvGlobals.cpp` | Stack overflow reporter | Wine window watch |
| `CvBuilderTaskingAI.cpp` | Clearing `m_canalWantedPlots`, and skipping the canal plan without passable forts | Clearing and restoring assigned directives |
| `CvHomelandAI.*` | `const&` parameters, release of gold saved for upgrades, worker recording | Its other changes |
| `CvPlot.cpp` | `CvDangerReachCache` calls | `UpdateClosestCityByPlots` |
| `CvLuaPlayer.cpp`, `UnitsInSquad` | Iterator state handling | Filter by `GetSquadNumberShown()` |
| `64bit/proxy/src/proxy_rt.cpp`, `64bit/shell/composite/shell_composite.cpp` | Plot and frame timing for `lockstep_probe` | Its other changes |
| `64bit/proxy/src/proxy_lua.cpp` | The include of `proxy_vd_portal.h` and the `ProxyVdPortal::AddTable` call | Its other changes |
| `Shutdown` in `64bit/proxy/src/proxy_rt.cpp` | The `ProxyVdPortal::Finish` call | Its other changes |
| `64bit/tools/installer/notices.py` | `report_url`, optional Inno Setup licence | `rebuilt` |
| `update_commit_id.*`, `build_vp_clang_wine.py`, `build.py` | `--match 'vd-x64-*'` | `--match 'Release-*'` |
| Files with `#line` | No `#line` where VD removed it | Elsewhere, take upstream's number and shift it by the lines VD adds or removes above it, not counting lines inside `VP64_SPEED_*` and `VP64_MT_*` blocks. In `CvAStar.cpp`, also leave out the block VD moved to the top, before the first `#line`. A wrong number only changes the line shown in asserts and logs |

## Renamed and removed code

| VP64 | VD |
| --- | --- |
| `VP64Danger::PlotEvent` | `CvDangerReachCache::OnPlotChanged` |
| `VP64Danger::PlotScope` | `CvDangerReachCache::PlotChangeScope` |
| `VP64SpeedP3.h`, `VP64SpeedP4.h`, `VP64SpeedDanger.*`, `VP64SpeedTargets.h` | Removed, with their `build.py` rows. `test_marker_defines.py` fails if a row returns. |
| `VP64SpeedSmallHeap.h` | Still used, except in `CvTacticalAI.*` and `CvTacticalAnalysisMap.*`. `CvDeal::ContainsItemTypes` always takes a `const&` in VD, so drop upstream's `#if` around it. |

Run this in `civ5-dll/` after resolving. It covers tracked, new and ignored files, and should print nothing:

```bash
git grep --untracked --no-exclude-standard -nwE 'VP64Danger[A-Za-z0-9_]*|VP64_DANGER_[A-Z0-9_]*|VP64_?P[34][A-Za-z0-9_]*|VP64_SPEED_(DANGER|P3|P4|TARGETS)[A-Z0-9_]*|VP64Speed(Danger|P3|P4|Targets)[A-Za-z0-9_]*|GetTopCitadelPlotsCached|IsNicePlotForCitadel|VP64IsClosestCityPlotsMapDirty' -- CvGameCoreDLL_Expansion2 64bit/tools/x64-dll/build.py
```

To check the pattern itself, drop `--untracked --no-exclude-standard` and put the VP64 commit before `--`. It should then find these names in VP64's code. Without `-w` it also finds `bVP64DangerKnown` in `CvAStar.cpp`, a harmless local variable.

## Check on every pull

- **Merged text:** Git can drop an import or duplicate a line outside the conflict markers. Example: `run_server.py` lost `import struct` while VP64's code still used it.
- **Hidden files:** `.gitignore` ignores everything by default. Find new upstream files with `git status --ignored` or `git check-ignore -v <path>`, then add an exception.
- **Simulator:** `vox-deorum-rl` matches parts of the gamecore by their exact text, `#line` numbers included. Run `python simulator/scripts/check_downstream.py` there before you commit the merge, because it only checks uncommitted changes. A passing build does not cover the functions the simulator writes by hand, such as `CvPlot::setOwner` in `simulator/src/execution/conquest.cpp`. Compare those with the merged versions.
- **Release pin:** `VERSION` and the checksum in `build_vd.py`, and the offsets and `VD_HEADER_SHA256` in `64bit/tools/exebuild/emit_header.py`, must match the pulled VP64 release.
- **Saves:** Older VD builds do not need to open newer saves (owner's decision, 2026-12-29), so take upstream's save changes without adapting them for released VD builds.
- **Multithreaded AI rows:** `build.py` already lists headers that VP64 has not shipped, and a row turns its define on once its header exists. Watch for `VP64MtAiC4.h` (tactical analysis map), `VP64MtAiC5.h` and `VP64MtAiC6.h` (pathfinding and army paths), `VP64MtAiC7a.h` (danger) and `VP64MtAiC10.h` (tactical yield).
- **Lean Lua calls:** VP64's lean call (`HandleLuaCallLean` in `srv_remote_lua.cpp`) is a faster form of the ordinary Lua call (`kRt_LuaCall`). Both must enter `CallbackScope` before they touch Lua, because it takes VD's ConnectionService lock and selects its Lua state. The lean call needs this even though it cannot carry strings: Lua accepts a number as a function name, as in `Game.UnregisterFunction(42)`. Give any new call path that can reach these functions the same scope.

## Decision log

The checkpoint in `vd-upstreams.json` moves past commits VD leaves out, so no later pull shows them again. This log is the only reminder. Add new rows at the top.

| Date | VP64 commit | Decision | Reason |
| --- | --- | --- | --- |
| 2027-01-01 | `901148fa3` Danger map survives save and load | VD's restore check also keeps land units the danger map guesses at in revealed cities and barbarian camps under fog | VD no longer stores these units as known, so their danger would be missing after a load. VP64 needs the same condition when it takes Vox-Populi#14000, and [VP64#139](https://github.com/VoxPopuliTeam/VP64/pull/139) proposes it. |
| 2026-12-29 | `e6df01a97` City at full damage resets cached reach | Added, ported to `CvDangerReachCache` in `CvCity::setDamage` | It matters rarely: city damage changes the reach only when an embarked melee unit without attacks left could land on an enemy city its team cannot see at the moment. The simulator leaves it out, because it never damages a city while it reuses a reach. |
| 2026-12-29 | `901148fa3` Danger map survives save and load | Added to VD's `CvDangerPlots`, with the same saved values as VP64 | After a load, players who had yet to move forgot enemies that had just gone out of sight. |
| 2026-12-29 | `e0bc35529` Faster tactical target distances | Dropped | VD's `FillSimplePlotDistances` already does this, and VP64's version needs the removed `VP64SpeedP3.h`. |
| 2026-12-29 | `6a3396c63` City connections survive save and load | VP64's version, with its marker constant as an enum so it links in every build | An already released VD build can crash if it opens a newer save with recording on. The owner accepted this. |
| 2026-12-29 | `ce79dc948`, `18697dd89`, `764ca6dff`, `230d0e2af`, `a092f928e` Block save writing | Included, off by default | Owner's choice. The "Vern's Recommended" preset in the options screen turns it on (`SaveWriteBlocks`). |
| 2026-12-29 | `4b2f6ce03` Polar ice culling (ticket 5675) | VP64's version replaces VD's `89265c914` | It tests the exact camera view, where VD tested a looser rectangle on the ground. Frame time was not compared. |
| 2026-12-29 | `d271ac1e1` Version string from `Release-*` tags only | Adapted to match `vd-x64-*` too | VD's releases use `vd-x64-*` tags. |
