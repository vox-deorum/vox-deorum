# Findings from the VP64 0.1b10 merge review

This page lists the problems found while merging [VP64](https://github.com/VoxPopuliTeam/VP64) (the 64-bit version of Vox Populi) into Vox Deorum (VD). It is for the project owner, who decides for each one whether to fix it in VD, report it upstream or leave it.

The code review covered the merge of VP64 `27ff3693a..702d8704c` (release 0.1b10) onto VD `d1b5b9bdf` in `civ5-dll/`. Findings are split by **who is responsible**: the party whose commit introduced the problem, taken from Git blame or log. When a problem has two causes, it is listed under whoever must fix it, and the text names both.

Findings come from reading code. None has been reproduced in a game. The one exception is `No-Tag` (D2), which appears in a GitHub build log. The fixes in section 1 have not been built or tested yet either.

**How to use it:** read the overview, then the table of each section. Each "Suggested" entry is a recommendation. Replace "Open" in the Decision column with your answer. Paths are relative to `civ5-dll/`, and `gamecore/` stands for `CvGameCoreDLL_Expansion2/`. Line numbers are from 2026-12-29 and will move, so search for the function name.

## Overview

| Section | Responsible | Findings | Still undecided |
| --- | --- | --- | --- |
| [1](#1-caused-by-this-merge) | This merge | 7 (4 fixed) | 1 |
| [2](#2-vds-own-code-and-packaging) | VD's own code and packaging | 12 | 10 |
| [3a](#3a-new-in-this-pull) | VP64, new in this pull | 14 | 13 |
| [3b](#3b-older-vp64-code) | VP64, older code | 8 | 8 |
| [4](#4-vox-populi-vp32) | Vox Populi itself (VP32) | 6 | 5 |

The decisions that matter most to VD:

1. **D1:** VD's installer leaves out nine Lua fixes that VP64 players get, including one for a crash.
2. **D3:** new game recordings do not say which Vox Populi version they were played on.
3. **V1:** a tie between two cities at the same distance goes to the wrong owner, which can change the AI's tactical zones along borders.
4. **D4:** one preset in the new options screen turns on the save option you chose to leave off.
5. **O2:** a timing bug in VP64's unit drawing could crash the desktop game. It should be very rare, but it is the most serious VP64 finding to report.
6. **V2 and V3:** the linked unit bugs belong to Vox Populi and are small to fix there.

## 1. Caused by this merge

VP64's change was fine in VP64 but broke something in VD, or the first merge result was wrong. M4 is the exception: the risk came with VP64's code, and the merge fixed it.

| ID | Finding | Who notices | State | Decision |
| --- | --- | --- | --- | --- |
| M1 | A new save could crash an already released VD build when recording was on | Someone opening a new save in an older VD release with recording on | Not changed | **Leave as is** |
| M2 | VP64's faster Lua call skipped a VD lock | Nobody known; a possible rare crash | Fixed | Done |
| M3 | The 32-bit build workflow and the DLL named the same build differently | Developers matching a crash report to a download | Fixed | Done |
| M4 | VP64's new save marker constant might not link in every build | Developers | Fixed | Done |
| M5 | One new VP64 test looked at a fixed place in the save, which is different in VD | Developers | Fixed | Done |
| M6 | City connections can be out of date for part of one turn after a save goes new build, old build, new build | Almost nobody | Not changed | **Leave as is** |
| M7 | Asking for the best settlement sites can be much slower while the game is paused | Paused headless games and open leader screens with an LLM player | Not changed, not measured | Open |

### M1. New saves crashing an older VD build

**Decision (2026-12-29):** older VD builds do not need to open newer saves, so the merge uses VP64's version unchanged.

VP64 commit `6a3396c63` (artemigkh, 2026-12-21) saves a note that a player's city connections are up to date. The note is an extra `-1` at the end of a saved list of map tiles. The new build removes it when loading.

VD builds released before this merge do not remove it. If one opens a new save with **RL recording** on (the game log used to train the tactical AI), the recorder looks up tile `-1`, which does not exist, and can crash. See `CollectSealiftWaterGroups` in `gamecore/VoxDeorumRL/VoxRlCaptureBuilders.cpp:260`.

| Save made in | Opened in | Result |
| --- | --- | --- |
| Old build | New build | Fine |
| New build | New build | Fine |
| New build | Old build, recording on | Can crash |

### M2 to M7

- **M2.** VP64 added a **lean Lua call**, a shorter message for simple script calls. VD's ConnectionService (the part of the DLL that talks to the bridge service) has its own Lua state and lock, and the lean call did not take that lock. `HandleLuaCallLean` in `64bit/server/src/remote/srv_remote_lua.cpp:3691` now does.
- **M3.** `.github/workflows/build_vp.yml:40` accepted only `Release-*` tags, while the DLL also accepts `vd-x64-*`. Both now accept both.
- **M4.** VP64's `6a3396c63` declares the `-1` from M1 as a constant inside the class and passes it by reference, which can need a separate definition that VP64 does not have. VD keeps VP64's `-1` entry in `m_plotIdsToConnect` and makes the constant, `SAVED_AS_COUNTED` in `gamecore/CvCityConnections.h`, an enum value. That needs no definition.
- **M5.** `64bit/server/tests/tools/test_save_continuable.py` now works out the position from the save header.
- **M6.** An old VD build keeps the note from M1 without understanding it. The new build can then trust an old list until that player's next turn starts. This also needs an old build to open a newer save, so the M1 decision covers it.
- **M7.** An LLM player's summary asks for its five best settlement sites (`GetBestSettlementInfo`, called by `mcp-server/lua/get-player-summary.lua`). VD used to score the whole map once and keep the scores for the turn. Since VP64's `537cd7daa`, only a game update may keep them. Any other caller goes through `getPlotFoundValueNoStore` (`gamecore/CvPlayer.cpp:52097`), which scans the whole map again for **each** candidate site.
  - **When:** only if the scores are not yet filled for that player this turn, and the request is answered outside a game update. That happens in a paused headless game (`PollConnection`) and while a leader screen is open (`ProcessConnectionMessages`). Requests answered during normal play are not affected.
  - **Upside:** VP64's change also stops such a request from influencing the AI's own scores, so it should stay.
  - **Suggested:** time one paused request on a huge map first. If it is slow, prepare the map scan once per request and reuse it for all candidates. This is a small fix in VD.

## 2. VD's own code and packaging

| ID | Finding | Who notices | Origin | Fix size | Suggested | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | VD installs Lua files without nine of VP64's fixes | Desktop players and observers | `3243ec579e`, and `6570c11e` in the VD repository, John Chen, 2026-12-17 | Small to medium | Fix in VD | Open |
| D2 | GitHub release builds call themselves `No-Tag` | Developers reading crash reports | `3243ec579e`, John Chen, 2026-12-17 | One line | Fix in VD | **Fixed**, to be confirmed by the next GitHub build |
| D3 | Recordings give the Vox Populi version as "unknown" | Anyone preparing training data | `10210f5ed`, John Chen, 2026-12-17 | Small | Fix in VD | Open |
| D4 | "Vern's Recommended" turns on block save writing | Desktop players who confirm it | VP64 `4b2f6ce03`; VD's choice differs | One word and a test | Fix in VD, or leave until the save checks pass | Open |
| D5 | VD's PR #127 is no longer needed | VP64 maintainers | `89265c914`, John Chen, 2026-12-28 | None | Close the PR | Open |
| D6 | VP64's hand-started x64 workflow fails in VD | A developer who starts it | VP64 `6d71d3d60` with VD `813dc3340b` | Tiny | Fix in VD (delete it) | Open |
| D7 | The frame probe instructions name the wrong proxy | Developers measuring slow frames | `7dab5d924`, John Chen, 2026-12-28 | One sentence | Fix in VD | Open |
| D8 | A source download can take its version from the wrong tag | Developers building from a ZIP | VP32 `b01e2eb86` with VD's tags | One line | Fix in VD | Open |
| D9 | The 32-bit workflow rejects VD's network library | Developers who run it | VD change lost in the move to VP64 | One word | Fix in VD | Open |
| D10 | The Wine build script cannot build VD | Nobody; VD uses another script | VP32 `3778fc6c8` with VD's sources | Small to medium | Leave | Open |
| D11 | Two VP64 tactical changes left out | Nobody directly | Owner's choice | | Leave | **Deferred** |
| D12 | A finished game loaded while paused does not report its end | Headless runs that load a renamed victory save | `e1cab1cb0`, John Chen, 2026-12-17 | Small | Leave | Open |

### D1. VP64's own Lua fixes missing from VD

**Background.** Much of the interface is written in Lua files that belong to Vox Populi, including its copy of the Enhanced User Interface (**EUI**). VP64 is installed on top of a normal Vox Populi, and its Windows installer then edits seven of the installed Lua and text files. The edits are listed in `64bit/tools/installer/vp_own_fixes.py`. The files stored in VP64's Git repository stay unedited.

**What VD does.** VD's packages are built from the files stored in Git, which are the unedited ones. The step is `copy_assets` in `build_vd.py`.

- **Windows installer** (`scripts/packaging/prepare-vp64.py`): it contains only the unedited files. It also removes an earlier VP64 patch first, so the edits are gone.
- **`build_vd.cmd --deploy --assets` and `scripts/install.cmd`:** these copy the unedited files over the edited ones in an existing VP64 install.
- **`build_vd.cmd --deploy` without `--assets`:** keeps VP64's edits.

Files in the two EUI folders, `(3a) VP - EUI Compatibility Files` and `UI_bc1`, matter only to players who install EUI.

**A concrete example.** You watch a game as an observer and the seat changes from Rome to Egypt. The grid of unit types in the lower left still shows Rome's units and counts. With VP64's installer it switches to Egypt's. The same happens after an AI takeover or a hot seat turn.

These are all seven files. Nine fixes are missing. A tenth, `eui-courthouse` (you can sell the Courthouse in the city screen), is already in VD's `CityView.lua`.

| File | Missing fix | What a player sees without it |
| --- | --- | --- |
| `UI_bc1/GameSetup/PopulateUniques.lua` | `eui-traits-query`: finishes a database query | **Possible crash.** Open SET UP GAME from the main menu before any mods are active, go back, then load a modded save or activate mods. VP64 saw it mostly after long sessions. |
| `(3a) VP - EUI Compatibility Files/LUA/UnitPanel.lua` | `seat-unit-grid` (new in this pull) | The previous player's units after a change of seat, as above |
| | `unitpanel-sort`: about 270 game calls for each selected unit where there were 5,400 | A slower unit panel, worst with many units |
| | `unitpanel-actions`: 2 calls where there were 1,100. VD's DLL already has the function it needs. | The same |
| `(1) Community Patch/Core Files/Overrides/YieldIconManager.lua` | `seat-resource-icons` (new in this pull) | After a change of seat, the map lacks the new player's resource icons until a save is loaded |
| `(1) Community Patch/Core Files/Overrides/TechPanel.lua` | `techpanel-hidden`: no refresh while hidden | Wasted time when the research panel is closed |
| `(3a) VP - EUI Compatibility Files/LUA/CityView.lua` | `highlight-bonuses-cityview`: Highlight Building Bonuses on by default | The option starts off |
| `UI_bc1/Options/OptionsMenu.lua` | `highlight-bonuses-options`: the checkbox matches that default | Must go with the row above |
| `VPUI Text/VPUI_tips_en_us.xml` | `highlight-bonuses-text`: drops a crash warning that applies only to the 32-bit game | An outdated warning |

VP64's installer also adds the map generation speedup from the open Vox Populi PR #13759 to `MapmakerUtilities.lua`. VD's package leaves that out too. It affects speed only.

**What porting involves.** There are two ways:

1. **Apply the edits while packaging (suggested).** After `copy_assets` copies the files, make the same text replacements from `vp_own_fixes.py`. Each missing edit matches VD's file exactly once today. `CityView.lua` has VD changes, so VP64's whole-file checksum will not match there. Match the edited text instead. Future VP64 fixes then arrive with each pull. Add a test to `test_build_vd.py` that fails when an edit no longer matches.
2. **Edit VD's copies in Git.** This is simpler to read, but every later pull has to merge seven more changed files, and new VP64 fixes must be copied by hand.

**Why fix it:** this is the finding VD players are most likely to meet, and VD's observer and takeover features change seats often. If you want less, take `eui-traits-query` and the two seat fixes first.

### D2. Release builds named No-Tag

`.github/workflows/build_vd.yml:21` downloaded only the latest commit without tags. The build could not find a tag, so the released DLL calls itself `No-Tag d1b5b9bdf Clean`. The commit is still there, so a crash report can be traced. The release name is missing from crash file names, save headers and logs.

The fix fetches the full history. It is untested until the workflow runs on GitHub. The release tag is created after the build, so a DLL will name the **previous** release plus a count, such as `vd-x64-<commit>-1-g<commit>`.

### D3. Recordings without a rules version

Each recording stores `rulesVersion`, the Vox Populi version it was played on. `RulesVersion` in `gamecore/VoxDeorumRL/VoxRlCapture.cpp:2433` takes it from the DLL's name, and only understands names like `Release-5.5.1` or `build-5.5.1`. VD's names are now `vd-x64-<commit>`, so it writes "unknown". The D2 fix does not help, because the new tags contain no version number.

The simulator and the training data tools in `vox-deorum-rl` carry the value into each dataset's list of rules versions. Nothing found there rejects or filters on it. A dataset made from recordings on 5.5.1 and a later version would simply list "unknown" for both.

**Suggested fix:** have the build write the Vox Populi version (5.5.1) into the DLL as its own value and record that. Update the simulator's copy of `VoxRlCapture.cpp` too. **Why:** the version cannot be added to recordings later, though the commit in the DLL name still allows a manual lookup.

### D4. The "Vern's Recommended" preset

The new options screen has preset buttons. "Vern's Recommended" sets `SaveWriteBlocks` to 1 (`64bit/options/include/vp64_presets.h:74`). That is the new way of writing saves in blocks, about 5% faster, which you chose to leave off. It also turns on several other options that VP64 marks as experimental. The player must confirm the preset first. Block writing then starts the next time the game is started, in single player only.

**Suggested fix:** use `kKeep` for this row in VD, so the preset leaves the option alone. Update the preset test with it. If the save checks in the [last section](#windows-checks-still-to-do) pass with the option on, leaving VP64's preset as it is would also be reasonable.

### D5. PR #127 on VP64

VD's open PR [#127](https://github.com/VoxPopuliTeam/VP64/pull/127) skips polar ice that is out of view, for issue #100. VP64's own version (`4b2f6ce03`) now does this for the main picture and the water reflection, and the merge uses it. **Suggested:** close #127 with a pointer to that commit. Other VD submissions are tracked in [candidate upstream contributions](../distribution/upstream-contribution-candidates.md).

### D6 to D12

- **D6.** `.github/workflows/build_x64_dll.yml` builds VP64's DLL source with the build tools from the current branch. VD's `64bit/tools/x64-dll/build.py:1822` always adds VD files such as `CvTacticalInference.cpp`, which that source lacks, so compiling fails. `build_vd.yml` already builds VD. Delete the file, or make it build VD's own checkout.
- **D7.** `64bit/shell/README.md:245` says the normal VD bundle uses VP64's stock proxy (the DLL that connects the 32-bit game to the 64-bit one). The published release bundle and a normal `scripts/install.cmd` use VD's own build. The two local ways, `build_vd.cmd --deploy` and `scripts/install.cmd --debug`, use the stock one. This matters because the slow frame probe needs VD's.
- **D8.** `commit_id_archive.txt:1` names the nearest tag of any kind when someone builds from a ZIP. VD's repository also has 382 `build-*` tags. Use `%(describe:tags,match=Release-*,match=vd-x64-*)`.
- **D9.** `.github/workflows/build_vp.yml:221` lists the libraries a 32-bit DLL may use. VD also needs `WS2_32.dll` for its network connection. VD's older branch had it (`d34bd746b`). The workflow runs only for `master`, `Release-*` tags or by hand, so it does not fail today.
- **D10.** `build_vp_clang_wine.py:109` picks up every C++ file, including VD's 64-bit only ones, and does not link the network library. VD's guides use `build_vp_clang_sdk.py`.
- **D11.** `901148fa3` (danger map survives a save) and `e0bc35529` (faster target distances) are recorded in the [decision log](../../developers/civ5-dll/merge-ownership.md#decision-log).
- **D12.** The headless server's turn loop (`64bit/server/src/srv_main.cpp:1189`) looks for a victory only after the game has advanced. While the game is paused it never gets that far, so the end is reported only once something resumes the game. VD wrote this pause handling first. VP64 has the same code since `4b2f6ce03` (2026-12-28), so report it there if you fix it. The fix is to check for a finished game before waiting. **Leave:** `standalone-host.ts` refuses files named `-Victory.Civ5Save`, so only a renamed one gets through.

## 3. VP64

Every commit in this section is by artemigkh. VP64 publishes its `64bit/` folder as large export commits, so blame can only show which export brought a line in.

### 3a. New in this pull

| ID | Finding | Who notices | Commit | Fix size | Suggested | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| N1 | Switching the squad arrival setting back quickly is lost | Multiplayer squad users | `42a8b81cc`, 2026-12-19 | Small | Report to VP64 | Open |
| N2 | A background report can outlive the proxy DLL | Desktop players, very rarely | `4b2f6ce03`, 2026-12-28 | Small | Report to VP64 | Open |
| N3 | In hot seat, the game and the server disagree on held option changes | Hot seat players who edit the options file by hand | `4b2f6ce03` | Small | Report to VP64 | Open |
| N4 | VP64's full installer build looks for three files in the wrong folder | VP64 release builders | `4b2f6ce03` | One line | Report to VP64 | Open |
| N5 | The options writer can exceed its own 64 KB limit | Almost nobody | `4b2f6ce03` | Small | Leave | Open |
| N6 | Two related values are read separately during a unit drawing switch | One wrong frame at most | `4b2f6ce03` | Small | Leave | Open |
| N7 | Up to two system handles are lost for each reload of the proxy | Nobody | `4b2f6ce03` | Small | Leave | Open |
| N8 | The game is told twice that bridges are available | Nobody | `7d07ab9c5`, 2026-12-18 | Small | Report to VP64 | Open |
| N9 | Unit supply may be out of date after a save goes through an older build | Almost nobody | `bef6b7b9a`, 2026-12-20 | Small | Leave | **Leave as is**, same reason as M1 |
| N10 | A release check misreads builds named `No-Tag` | VP64 release builders | `4b2f6ce03` | One line | Leave | Open |
| N11 | Three installer tests and one release check need files that were not published | Developers running them | `4b2f6ce03` | VP64 only | Report to VP64 | Open |
| N12 | A release test passes when its fight log is missing | VP64 release builders | `4b2f6ce03` | Small | Leave | Open |
| N13 | Release tools contain folders from one developer's PC | VP64 release builders | `4b2f6ce03` | VP64 only | Leave | Open |
| N14 | The squad move preview can show the squad from before the last change | Squads players, for a moment; longer in multiplayer | `42a8b81cc` | Small | Report to VP64 with N1 | Open |

- **N1.** A player changes "end of movement" from A to B and back to A before the network answers. `ChooseSquadEndMovementType` (`gamecore/CvUnit.cpp:16114`) compares with the old confirmed value A, sends nothing, and B stays. The next squad move sends the right value again.
- **N2.** `UnitsRefusedStep` and `UnitsRefusedThread` (`64bit/proxy/src/proxy_ui_bridge_rt.cpp:693` and `:830`) start a thread without keeping the DLL loaded. The game could crash if live unit drawing fails and the player changes mods within about a second. The background save thread in the same proxy already does this correctly and is the pattern to copy.
- **N3.** The game side holds some option changes in network **and** hot seat games (`64bit/proxy/src/proxy_pacing.cpp:2505`). The server holds them only in network games (`NoteNetworkGame`, `64bit/server/src/srv_options.cpp:257`). The options screen refuses such changes in hot seat, so this needs an edit of `VP64Options.ini` during the game. Example: set `ServerUnits` to 1 there. The server can start drawing the units, but the game side does not start sending unit positions or filtering tread effects.
- **N4.** `tools_sources` in `64bit/tools/release/package.py` asks Git for the three files in `TOOLS_FILES` without their `64bit/` folder. Changing `{commit}:{f}` to `{commit}:./{f}` at line 237 fixes all three. VD already does this in `pack.py`. VD's installer does not use this step.
- **N5 to N7.** `WriteOption` (`64bit/options/src/vp64_ini_writer.cpp:691`) measures the text before converting it to the larger UTF-16 form. `ReadLatch` (`64bit/server/src/render/srv_latch_ring.h:60`) can pair a new value with an old frame number. The handles in N7 are created in `64bit/proxy/src/proxy_log_queue.h:422` and `proxy_bgsave.cpp:116`. The second exists only after a background autosave.
- **N8.** The server started sending this message in `4e42e68a6`, marked as temporary until the DLL did it. The DLL now does (`gamecore/CvGame.cpp:6619`), but the server's copy remains (`64bit/server/src/remote/srv_remote_objects.cpp:406`). The second message has no effect.
- **N9.** `RestoreUnitSupply` (`gamecore/CvPlayer.cpp:46087`) recognizes old numbers by comparing part of a time counter, which repeats every 512 steps. After saving in an older build, an old number is accepted if that part happens to match. It lasts until the next recount.
- **N10 to N13.** VD uses none of these steps for its releases.
  - N10: `smoke_major_problem` (`64bit/tools/x64-dll/build_all.py:100`).
  - N11: `test_rebuilt_proxy.py`, `test_vp_clone_explicit.py` and `test_vpfix_courthouse.py` in `64bit/tools/installer/tests/`, and `dllgate.py` in `64bit/tools/release/stages/`, which needs `series/dllgate-listed.tsv`.
  - N12: `lost_fights` (`64bit/tools/release/stages/hi_journey.py:1147`).
  - N13: `proxytests.py` and `proxysuites.py` in the same `stages` folder.
- **N14.** After a unit joins or leaves a squad, the interface shows the new squad at once (`GetSquadNumberShown`), and the move order uses it too. The preview (`DoSquadPlotAssignments`, `gamecore/CvUnit.cpp:15777`) still uses the confirmed squad. Example: create a squad and preview a move before the assignment comes back. The preview is empty, but the move itself works.

### 3b. Older VP64 code

These were in VD before this merge. "First export" is `886cf218b`, 2026-11-27. O4 moved to [section 2](#d6-to-d12) as D12, because VD wrote that code first.

| ID | Finding | Who notices | Commit | Fix size | Suggested | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| O1 | The world picture can stop until the window is resized | Mainly Wine players | First export | Small | Report to VP64 | Open |
| O2 | Two threads can use the same unit model lists at once | Desktop players, very rarely: a wrong frame or a crash | `3cecd3cd3`, 2026-12-01 | Small | Report to VP64 | Open |
| O3 | Units can be drawn twice for one frame | Almost nobody | First export | Small | Leave | Open |
| O5 | `run_server.py` can delete its own control script | Developers | First export | Small | Leave | Open |
| O6 | The server can crash if its turn log cannot be opened | Almost nobody | First export | One line | Leave | Open |
| O7 | The game speed is set twice | Nobody | First export | One line | Leave | Open |
| O8 | `run_server.py` prints "not a failure" for a failed run that ended in victory | Developers | First export | One line | Leave | Open |
| O9 | A system handle can be lost during quick resizes | Nobody | First export | Small | Leave | Open |

- **O1.** The server draws into shared textures that the desktop game reads. If opening one fails once, `ensureRing` (`64bit/shell/frame/ring_source.cpp:184`) does not ask again in **CPU sync** mode, where the two sides wait for each other without the graphics card. Windows normally uses the other mode, which does ask again.
- **O2.** `64bit/shell/composite/unit_filter.cpp:4312` marks a background worker as free just before it signals that it finished. If the next job starts between the two, the old signal makes the drawing thread think that job is done too. It can then replace the lists the worker is still reading, which can corrupt memory. The worker is on by default, but the thread must be interrupted at exactly that point. Both steps need to share one lock or one state value; swapping them only moves the gap. **Report:** the chance is small, but the result can be a crash.
- **O3.** The same file, near line 4962, checks a value and then clears it. This pull made the gap much shorter.
- **O5.** This needs `--lua-probe` to point inside the `--run` folder, which the script empties (`64bit/server/run_server.py:401`). VD starts its headless games without this script.
- **O6 to O9.** `srv_main.cpp:2092` and `:785`, `run_server.py:505`, and `64bit/shell/frame/ring_sink.cpp:587`. VD uses a new folder for every run, so O6 is very unlikely. The exit code in O8 is correct. In O9, one handle is lost each time a new size replaces the last one before the game has opened it.

## 4. Vox Populi (VP32)

VP64 and VD both inherit these. Report them to [VoxPopuliTeam/Vox-Populi](https://github.com/VoxPopuliTeam/Vox-Populi).

| ID | Finding | Who notices | Commit | Fix size | Suggested | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| V1 | When two cities are equally close, the wrong owner wins | Nobody directly; it can change the AI's tactical zones | `9d0960983`, ilteroi, 2024-03-27 | A few lines and a comparison | Report to Vox Populi; test in VD first | Open |
| V2 | Linking units gives the sleep or fortify order to the wrong unit | Players of the Squads mod | `f607f20b4`, nobubblegums, 2022-08-18 | Three words | Report to Vox Populi | Open |
| V3 | Moving a linked leader breaks the link | Players of mods that use this call | `b36be6852`, Artem Kholodov (artemigkh), 2025-10-02 | Two flags | Report to Vox Populi with V2 | Open |
| V4 | A 43-civ build joining a 22-civ host reads past the end of the join data | Players mixing builds | `17ed0c8d6`, Gazebo, 2018-04-30 | Small | Leave | **Leave as is, intentional** |
| V5 | Three join settings are sent without being set | Nobody; the receiver ignores them | `e752b30d8`, Gazebo, 2018-03-11 | Three lines | Report to Vox Populi | Open |
| V6 | On exit, two background threads are given up on after 5 seconds | Nobody | `08e7e5c2c`, JohnsterID, 2026-12-08, and PR #13828, Alpakinator | Small | Leave | Open |

### V1. Closest city ties

The game knows the closest city for every tile. `SCityTiebreak` (`gamecore/CvDistanceMap.cpp:15`) decides ties. Its comment says 1 means the second city wins, and the founding date rule follows that. The owner rule added in `9d0960983` returns the opposite.

Example: a tile owned by Athens is equally far from an Athenian and a Roman city. The tile should count as Athenian, but it counts as Roman. If both cities belong to the tile's owner, the one checked later wins and the founding date is ignored. The tactical AI uses this for its zones along borders. VP64's new `UpdatePlot` (`58fc11ca4`) uses the same rule.

The fix has two parts. Swap the two return values, and apply the owner rule only when the two cities have **different** owners. Two cities of the same owner then reach the founding date rule. This changes AI behavior and the recorded zones, so compare headless games first and update the simulator with it.

### V2 and V3. Linked units

**Responsible: Vox Populi, in both cases.** VP64's new multiplayer messages (`d7646a0d5` and `c65301378`) repeat the behavior on every machine, but did not cause it.

- **V2.** `LinkUnits` (`gamecore/CvUnit.cpp:15280`) makes units on one tile follow a leader and should put the followers to sleep. The second loop uses `pLoopUnit`, left over from the first loop, where it should use `pUnit` (lines 15346 to 15350). The order always goes to the last unit on the tile. Blame gives `f607f20b4`, "Bugfixes for linked units (#9121)".
  - Example: a squad with a worker and a warrior on one tile moves with "Escort noncombat units" on, which is the default. On land, a worker always becomes the leader, and the game lists stronger units first, so the worker is last. The worker gets the sleep order meant for the warrior, and its own move order then replaces it. The warrior never gets the order and keeps asking for one. A settler and a warrior work correctly, because the warrior leads and the settler is last.
- **V3.** `MoveLinkedLeader` (`gamecore/CvUnit.cpp:15378`) dates from the same 2022 work. In 2025 `b36be6852`, "Squads improvements" (PR #11972), added a rule to `PushMission` that unlinks units on any move without `MOVEFLAG_KEEP_LINK`. `MoveLinkedLeader` was not updated to pass the flag, and neither was `DoGroupMovement` just below it. So with the Squads mod on, the leader leaves and the others stay. No interface shipped with VD calls either function. Squad moves pass the flag and are not affected.

**Why report:** the fixes are small, but VD's agents do not use these functions, and a private fix would be one more difference to merge.

### V4 to V6

- **V4.** `Read` in `gamecore/CvDllNetInitInfo.cpp:143`. The host sends a table of which players have met, with 4 bytes per entry in a 22-civ build and 8 in a 43-civ build. The later check for a different civ count (`d3dd28603`, JohnsterID, 2026-12-09) comes after the table, too late to help. **This is wider than first described:** the host needs the option that hides unmet players, but the table is also filled when the game saves, so the host does not have to load a save. VD ships only the 22-civ build.
- **V5.** The same file: `m_iNumVictories`, `m_iPitbossTurnTime` and `m_bStatReporting`. The host sends whatever was left in those few bytes of memory to the joining player. Nothing goes wrong in the game, but setting the three values when the object is created stops it.
- **V6.** `RemoveStackOverflowHandler` and `StopWindowWatch` (`gamecore/CvGlobals.cpp:3649` and `:3859`). The second is VP64's adaptation (`b82edab6a`) of the Vox Populi PR and runs only under Wine.

## Checked and dismissed

| Claim | Why it was dropped |
| --- | --- |
| VD lacks the new `eui-courthouse` fix | VD's `CityView.lua` already has the change. |
| VP64 saves do not load in VD | Deliberate, and the [player guide](../../players/getting-started.md) says earlier saves will not load. |
| The connection check switches off when its interval is over one second | Only test programs set such an interval. The game uses 100 ms. |
| The two threads in V6 stop in the wrong order | The window watch already stops first. |
| The x64 workflow in D6 cannot download its source | GitHub should provide that commit through the shared fork network. The build fails later, when compiling. |
| Squads never use the code in V2 | They do, through the escort option. |

## Windows checks still to do

The merge has only been checked on a Mac, which cannot build it. See [building](../../developers/civ5-dll/building.md) for setup. Paths are relative to `civ5-dll/`.

**A skipped test is not a pass.** Several tests skip themselves when a file or setting is missing. Read the summary line and record what was skipped.

1. **Builds:** `.\build_vd.cmd`, then `.\build_vd.cmd --release`.
2. **Build and packaging tests:** `test_build_vd.py` and `64bit/tools/x64-dll/tests/test_marker_defines.py`. The second skips the parts that need VP64's private folders.
3. **Live server tests** in `64bit/server/tests/tools/`:
   - `test_managed.py`, `test_autosaves.py`, `test_save_mods.py` and `test_save_continuable.py` need `C5_SERVER_BIN`, the folder with the built server. Without it their live parts are skipped.
   - They also need `C5_RELEASE`, a file that names the game folder and the game databases. VP64 does not publish its own. Write one in the format described in `64bit/tools/release/descriptor.py`.
   - `test_save_continuable.py` may fail when VD's `IPC_CHANNEL` option is on. VD then updates its `EventSequence` row in the save's database at every save, so two saves in a row also differ in the database's change counters. The option is off by default in `NewCustomModOptions.xml`. A failure on only those bytes is a test problem, not a save problem.
   - The loading part of `test_save_mod_mismatch.py` cannot run. It needs `C5_0681_WORK`, a folder with a private save, and the script that creates it was not published.
4. **Ring and ice tests** in `64bit/`. Each needs its own build first, and fails without it. `shell/tests/test_ice_tap.py` cannot run, because it imports `tools/harness/exe_build.py`, which VP64 did not publish.

   | Test | Needs |
   | --- | --- |
   | `shell/frame/tests/test_ring.py` | `C5_FRAME_BUILD`, from `shell/frame/build.cmd`. Run it in one `pytest` command with a test from `shell/tests/`, which supplies a missing helper. |
   | `shell/tests/test_lockstep.py` | `C5_FRAME_BUILD`, `C5_SHELL_BUILD` from `shell/build.cmd`, and `C5R_EXE`, the DirectX 11 game program |
   | `server/tests/render/ice/scene_ice_test.py` | `C5_SHADOW_SCENE_BUILD` from `server/tests/render/shadow/build_scene_shadow.py`, `C5R_EXE`, and `C5R_GAME_DIR`, the game folder |

5. **Simulator:** `sloth run vd-downstream`, because `CvUnit` and `CvCity` feed the simulator.
6. **Saves in a [headless game](../../developers/testing.md#isolated-windows-headless-checks), with recording on:**
   - Load a save from the current VD release in the new build, play some turns, save, and load it again in a new process.
   - Repeat this with `SaveWriteBlocks` on if you want to keep VP64's preset (D4).
   - Pause at the start of a turn on a huge map, request a player summary, and time it (M7).
7. **Desktop game:** move a squad and change its arrival setting, make one deal with an LLM player, look at polar ice on a wrapping map, and open the options screen.

The merge also led to corrections on the [ownership page](../../developers/civ5-dll/merge-ownership.md), which need no decision.
