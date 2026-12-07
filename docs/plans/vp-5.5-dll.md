# Migrate Vox Deorum to Vox Populi 5.5

Move the Vox Deorum fork and the outer repository from Vox Populi 5.2.7 to 5.5.0, keep the fork's game and service integrations, and ship one installer whose DLL and mod files come from the same fork commit. Support for 5.2.x ends with this change.

## Target and current state

| Item | Commit or version |
| --- | --- |
| Vox Deorum source, `civ5-dll` gitlink | `d6d57ea5ed6985283e517751cfd0373573b0866a` on `vox-deorum-5.2` |
| Pinned installer DLL, `scripts/dll-release-info-5.2.txt` | Same commit, from `build-5.2.7-20261204-091710-d6d57ea` |
| Upstream [5.5 release tag](https://github.com/LoneGazebo/Community-Patch-DLL/releases/tag/Release-5.5) | `b0bce8c2f23c865cf5b0779986654366c88cef62` |
| Upstream [merge target](https://github.com/LoneGazebo/Community-Patch-DLL/commit/8f0e709b8315c5f7bf53844b3a49195a1b5ea56c) | `8f0e709b8315c5f7bf53844b3a49195a1b5ea56c`, 28 commits after the tag and the live `master` on 2026-12-04; the Vox Populi `.civ5proj` and `.modinfo` both have a `<Teaser>` starting with `(5.5.0)` |
| Common ancestor of the fork and the target | `76a576152f00a8780ced6c6721d3cd46c51d151b` |

Upstream has no separate 5.5 branch. Check the live `master` again before merging. If it has moved, take the newest commit still labeled 5.5.x, record the new SHA and rerun the conflict preview.

## Decisions

| Topic | Decision |
| --- | --- |
| Fork branches | Cut `vox-deorum-5.5` from `vox-deorum-5.2` and merge the upstream target in one merge, which preserves both histories. `vox-deorum-5.2` stays as a frozen, unmaintained branch. |
| Version lines | 5.5 is the only line. The existing line records and the `--line` option stay as they are, with `scripts/vp-lines.txt` naming 5.5 alone. There is no plan to support several Vox Populi versions at once. |
| Merge work | GPT-6.2-Sol resolves the merge in stages inside a separate Git worktree of `civ5-dll`, so the submodule checkout stays on 5.2 until the cutover. The result is left resolved, uncommitted and unstaged. The owner stages, commits and pushes. |
| Review | An independent GPT-6.2-Sol review of the fork diff, given no context. |
| RL simulator | The companion `vox-deorum-rl` repository is updated in the same effort. Its tactical replay and plan checks must pass before the DLL is pinned. |
| In-game checks | The owner runs them once, on the local build. The published DLL is trusted when all four hosted builds pass. |
| MSVC job | Use the prepared workflow. If the MSVC Release job stalls, switch that job to the VC9 and Windows SDK 7.1 setup from the [diagnostic run](https://github.com/CIVITAS-John/vox-populi/actions/runs/47302623318) that built the 5.2 pin. |
| Installer | Always install Community Patch, Vox Populi, EUI files, the DLL and the Vox Deorum mod together; remove the option to skip the Vox Populi update. Add upstream's `(5) Modpack Maker for VP` mod, which upstream's `VPSetupData.iss` installs with every component. |
| Release | v0.15.0 ships on 5.2.7 as the last installer for 5.2 saves. The 5.5 cutover ships in the following minor release. |
| Documentation | Update install, release and player pages. Fact-check the unit AI guide only where the merge changed the code it describes, then move its stated baseline to 5.5.0. |

### Gameplay rules

Use VP 5.5's rules as the baseline, including its recon and healing changes, warmonger calculations, flanking and air interception. Keep the fork's documented integrations and tactical decisions. The direct overlaps are settled as follows:

| Overlap | Rule and example |
| --- | --- |
| Project priorities | Keep VD's flavor calculation and add VP's new scoring for project effects. For a flavor weight of 100 and a project rated 2 for that flavor, VD gives a base score of 62 and VP gives 44. VP's old cutoff can also discard a project before its benefits are scored. |
| Friendship in deals | Follow VP 5.5. A Declaration of Friendship is tradeable between two humans who are on different teams, including inside a peace deal. VD's trade editor for agents counts as human-to-human, so an agent at war with Rome can end the war and declare friendship in one deal. Keep VD's check that the two teams have met. |
| Paid war deals | Use VP's dangerous-war check and keep VD's capture hooks. An AI already in a dangerous war refuses a bribe to start another one, and a paid attack uses the cautious setup even if the AI had already been preparing a joint war on the target. |
| Unit upgrade price | Take VP's remaining hunk in `CvUnit::upgradePrice` to use the new purchase price difference. The minimum paid price is the rounding increment, 5 gold by default, and a full promotion discount still makes the upgrade free. |

### Tactical rules

- Keep the behavior in Vox Deorum's submitted upstream PRs. Use the versions already in 5.5 where they satisfy the same behavior. For [support checkpoints (#13366)](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13366), preserve both detection past bookkeeping rows and the fork's use of the board before the supported attack. An admiral still cannot sail through a tile that attack has yet to clear.
- Preserve the restored [surprise ranged kill rule (#13473)](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13473). Live execution and the simulator's native executor can continue after a plain surface ranged attack unexpectedly kills. They replan when a later row targets that tile or when the plan called for a kill and the defender survives. The simulator still checks provider plans strictly.
- Keep the backported [ranged terrain bonuses (#13668)](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13668) in combat, forecasts and the combat preview. Ordinary open and rough attack bonuses stack with their ranged counterparts on the target tile.
- Carry the backported enemy aura behavior onto VP's new cache. Live and planned combat use the smallest active nonzero enemy modifier, even if every applicable modifier is positive. For example, `-15` beats `+10`, and `+10` applies on its own once the negative provider is removed.
- Keep the signed plan cutoff described in [#13578](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13578) for both the chosen plan and the ranked alternatives. A nonnegative score sets a cutoff at 80%; a negative score sets the cutoff at that score. The upstream target still applies 80% to negative scores.
- Keep the backported fixes for [invisibility on promotion loss (#13646)](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13646) and [nuclear blast damage (#13640)](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13640). Losing a promotion removes its invisibility or detection unless another active promotion still provides it. All eligible blast victims take damage, including those beyond the engine's display list.

## Remaining merge conflicts

The preview of fork commit `d6d57ea5e` against upstream `8f0e709b8` has **62 conflict blocks across 21 files**. The prepared build, crash, observer and deal finalization resolutions settle 13 blocks, and taking VP's upgrade price hunk settles another. That leaves **48 blocks across 16 files** to reconcile, including 35 in tactical search and combat.

| Area | Blocks | Conflicting files and how to resolve them |
| --- | ---: | --- |
| Observer UI | 1 | Take VD's `DiploCorner.lua` hunk to show espionage for the strategist's selected civilization when it has spy points or a spy. |
| Game rules and RL capture | 7 | Move the `CvCity.cpp` healing capture to the unit healing path and keep the `CvTeam.cpp` war hook after the state write. Carry VD's capture hooks onto VP's warmonger calculations in `CvDiplomacyAI.cpp` and attack requests in `CvMinorCivAI.cpp`; check election failure with and without a spy. In `CvProjectProductionAI.cpp`, reconcile VP's new scoring with VD's removal of the old minimum flavor gate and score conversion. |
| Build workflow | 3 | Keep the prepared `.github/workflows/build_vp.yml` in full. The blocks cover the installer change filter and two Clang validation checks. The prepared file already includes VP's toolchain setup and Lua checks. |
| Crash handling | 8 | Take the fork side of each conflict in `CvGameCoreDLLPCH.h`, `CvGameCoreUtils.cpp` and `CvGlobals.cpp`, and keep the rest of Git's merged files. This preserves ordinary assertions for preconditions, multiplayer diagnostics, the shared popup check and the crash log fixes. Remove the two trailing spaces Git takes from VP in `CvGlobals.cpp` at `if( fWineGetHostInfo )` and `_snprintf_s(szCrashInfo, ...)`. |
| Trade rules and finalization | 4 | In EUI's `TradeLogic.lua`, apply VP's teammate restriction inside VD's trade wrapper and drop the at-war tooltip for friendship. In `CvDealClasses.cpp`, take VP's friendship rule, keep VD's check that the teams have met, and pass VD's optional human-to-human flag to the single finalization call. In `Lua/CvLuaPlayer.cpp`, use VP's deal lookup and forward the flag. Keep RL capture around the brokered attack request. |
| Game loop and replaced data | 3 | Fit the bridge message pump around VP's game-thread and deferred layout setup in `CvGame.cpp`. Use VP's new area effect cache in `CvPlayer.cpp` and adapt RL interceptor capture to its rebuild, insert and removal paths. Replace the city connection reader that depends on the removed list in `CvPlayer.h`. |
| Tactical search and combat | 36 | Resolve `CvTacticalAI.cpp` (21), `CvTacticalAI.h` (2), `CvPlot.cpp` (5), `CvUnit.cpp` (6) and `CvUnitCombat.cpp` (2) together with the RL simulator. One `CvUnit.cpp` block is the settled upgrade price hunk. Carry VP's interception, flanking and damage rules into VD's planned board positions. Preserve carrier launch positions, attack order, support timing, and fallout from blasts with no victims. |

C++ and project paths are relative to `civ5-dll/CvGameCoreDLL_Expansion2/`. The EUI files are in `civ5-dll/(3a) VP - EUI Compatibility Files/LUA/`.

To reproduce the count, fetch the upstream target into a disposable clone of `civ5-dll` and run `git -c merge.conflictStyle=merge merge-tree --write-tree --name-only --messages <fork-sha> <upstream-sha>`. The output lists the conflicted files; count opening conflict markers in the files from the resulting tree.

## Implementation order

1. **Fix the inputs.** Confirm the upstream SHA and both VP teaser fields, and rerun the preview if either parent moved. Create a worktree of `civ5-dll` on a new local branch `vox-deorum-5.5`. Export the fork delta with `npm.cmd run vp-diff -- --repo <clean-fork-checkout> --base <base-sha> --output <new-directory>`. Inventory fork-only files, backports, and references such as `Vox Deorum:`, `MOD_IPC_CHANNEL`, `CvConnection`, `ArduinoJson`, `MOD_VOX_` and `VoxRl`.
2. **Merge the game code in stages.** Start the merge without committing and build Clang Debug locally after each stage.

   | Stage | Scope | Points to preserve |
   | --- | --- | --- |
   | Build inputs and UI | Declarations, the build workflow, crash handling, Lua registration, observer UI | The ConnectionService lifecycle and message pumps, including `ProcessMessagesFromUI` in leader screens. VD's Community Patch enables the operational loop, tactical air search and tactical trade search by default in `NewCustomModOptions.xml`. The companion mod enables `IPC_CHANNEL` through its SQL. |
   | Rules and deals | Game rules, RL capture, game loop, EUI Lua, `CvLuaPlayer`, `CvLuaDeal`, `CvDealClasses`, `CvDealAI` | The RL schema, capture ownership and the newspaper API. Every Lua argument position and C++ call carrying `bTreatAsHumanToHuman`, including clean merges, default arguments and the `SDealItemValueParams` equality and hash. |
   | Tactical | Tactical search, operations, plots, units and unit combat, together with the simulator | The tactical rules above, so actual and simulated combat agree. |

   Then review the result against both parents, including files both sides touched that merged cleanly, such as `CvDealAI.cpp`, `CvPlot.h` and `VoxPopuli.vcxproj.filters`. Remove the two-argument conversion overload once the merged Lua caller passes the gift flag, and remove the upstream whitespace-only line in `CvGrandStrategyAI.cpp`. Check that the companion mod's `LeaderHeadRoot` override, its `TradeLogic` include and the strategist's `DiploCornerStack` lookup still work with the updated EUI files. The 5.5 mod IDs still match `civ5-mod/VoxDeorum.modinfo`; VP v17 now requires Community Patch v152.
3. **Update the simulator.** Rebuild `vox-deorum-rl` from the merged worktree. Update the extractor manifests and simulator callers only where the merged native code requires it, such as `CvPlayer::GetUpgradeCost` and its helpers, the area effect cache, interception and flanking. Run the tactical replay and plan checks. Check that the simulator matches Civ V upgrade prices for the same rule setting, gold conversion and hurry speed, including at the paid minimum and with a full discount.
4. **Review, test and publish the fork.** Run the independent review. Build Debug and Release with `build-and-copy.bat --both` and deploy them with matching 5.5 assets into a test installation; the batch file only copies binaries and symbols. The owner runs the in-game checks below, then commits the merge and pushes `vox-deorum-5.5`. The push build must pass Clang and MSVC in both configurations and publish `build-5.5.0-<timestamp>-<short-sha>` with the full commit and branch in the release body, Debug and Release DLLs with their symbols, and `version.txt` containing `5.5.0`.
5. **Switch source, binary and installer together**, after v0.15.0 is released.

   | File | Change |
   | --- | --- |
   | `scripts/vp-lines.txt` | `DEFAULT_LINE=5.5` and `LINES=5.5`. |
   | `scripts/dll-release-info-5.5.txt` | New file with `RELEASE_TAG` and `COMMIT` from the published fork build. The updater reads an existing pin file, so seed it by hand. Delete `scripts/dll-release-info-5.2.txt`. |
   | `civ5-dll` gitlink | The pushed merge commit. |
   | `scripts/installer.iss` | Remove the `skipvoxpopuli` task and its guards. Set `VoxPopuliVersion` from the verified `version.txt` at build time. Install `(5) Modpack Maker for VP`. Leave old line caches out of the bundle. |
   | `scripts/install.cmd`, `scripts/uninstall-mods.cmd` | Install and remove Modpack Maker with the other mod folders, and remove the old Community Patch `(v 149)` files. |
   | `scripts/packaging/build-installer.cmd` | Stop unless the pin's `COMMIT` matches the checked-out `civ5-dll` commit. Always materialize the pinned Release DLL, even when `scripts/release/` already holds one. |
   | `scripts/manual-update.cmd` | Stop if `git submodule update` fails, so it cannot proceed with 5.2 mod files and a 5.5 DLL. |
   | `scripts/install/download-dll.cmd`, `scripts/upstream/update-dll-pin.test.mjs` | Examples and fixtures name 5.5. |

   Review the bundled assets against upstream's `VPSetupData.iss`, including whether 5.5 requires the changed `MinorCivSounds_VoxPopuli.xml`. Keep the existing bundled Lua runtime. Run `npm.cmd run update:dll -- --line 5.5 --dry-run` with `civ5-dll` checked out at the pinned commit.
6. **Document the cutover.** In the launch and release guidance, say 5.5.0 with post-release fixes and name the upstream SHA. Tell players to start a new game on 5.5 and to keep the v0.15.0 installer for 5.2 saves. Update the setup examples in the operations and releasing guides and the active branch in the [upstream contribution candidates](upstream-contribution-candidates.md). Fact-check the unit AI guide where the merge changed the code, then update its stated baseline.

## Verification before shipping

- **Merge and native builds:** no unresolved conflicts or whitespace errors. Every removed fork behavior has an upstream equivalent or a decision on this page. After the owner commits, both parent SHAs are ancestors of the fork commit. Clang and MSVC v90 build in the fork workflow, retaining the Win32 ABI and dependency checks.
- **Fresh game and saved game:** start a new 5.5 game with EUI, verify the bridge named-pipe handshake, complete an agent decision, show a newspaper with a missing-image fallback, and save and reload. Verify strategist seat resolution after reload, the espionage corner once the selected civilization has spy points, and observer notification expiry after three turns.
- **Deals:** complete one player-to-player deal through the leader screen. Exercise proposal, validation, valuation and finalization with the human-to-human flag set, and check that the unflagged path still works. Sign peace and friendship in one flagged deal, and confirm teammates cannot add friendship. Check that accepted renewals refresh notifications after clearing the renewal ID, and that rejected or invalid renewals clear it without finalizing.
- **Native regressions:** compare tactical search and actual outcomes on a small land and air scenario, including a carrier move and a ranged attack affected by terrain. Test the operational loop with the Vox Deorum Tactical Search game option ticked and every tactical row at 0. Check that a coordinated fight can move a carrier and launch aircraft, and that a repositioning search can guard an endangered trade route. Check separate air passes with air search off and zone scheduling with the loop off. Check a worker plan and a civilian operation through a reload. With capture enabled, load a short 5.5 capture in the `vox-deorum-rl` reader, checking action and state records across a turn; also boot with capture off. Verify that Vox Deorum suppresses blocking fault dialogs, still writes `CvAssert.log`, `crashes.log` and minidumps, and that the bridge retries.
- **Artifact and packaging:** download Release and Debug with `scripts/install/download-dll.cmd --line 5.5` (add `--debug` for Debug). Check that `scripts/.dll-cache/version.txt` and `release-tag.txt` match the release and that the staged Release DLL matches the published binary. Run `npm.cmd run build:all`, `npm.cmd run test:all` and the pin updater test. Build the installer locally or use the release workflow dry run. A deliberately stale `scripts/release/` DLL must be replaced by the pinned build before Inno Setup runs. A mismatched checkout or failed download must stop packaging.
- **Upgrade:** run the installer over a 5.2 installation with a populated game cache, and test `scripts/manual-update.cmd` in a disposable source checkout. Verify the installed metadata reports `5.5.0` and the selected build tag, and that the installed CP, VP, EUI, VPUI, Modpack Maker and DLL files match the source and artifact. Check that the old Community Patch `(v 149).modinfo` is gone and the new `(v 152).modinfo` loads. Inspect game database and Lua logs for migration or load errors. If other stale cache files cause errors, align the cleanup with the upstream installer. Verify the packaged `lua51_win32.dll` is a binary fetched through Git LFS.

## Risks and boundaries

Upstream 5.5 was released as a beta, and a clean Git merge does not prove gameplay or save compatibility. Resolve upstream gameplay changes and fork integrations together where they share code, preserve fork defaults, and record any intentional behavior change on this page. Loading 5.2 saves on 5.5, unrelated AI tuning and a schema redesign are outside this plan.
