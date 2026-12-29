# Rebase Vox Deorum on VP64

`civ5-dll` now uses [VP64](https://github.com/VoxPopuliTeam/VP64) as its base on `vox-deorum-vp64`. Use the [pinned upstream integration process](upstream-integration.md) to pull from either VP64 or merged [VP32](https://github.com/VoxPopuliTeam/Vox-Populi) history directly into VD. The [findings from the 0.1b10 merge review](merge-review-findings.md) list what is still to decide, by who is responsible. Each source has its own checkpoint; the integration preserves VD adaptations and newer gameplay already present. Keep our upstream submissions in VD until an incoming range accounts for them.

```mermaid
flowchart LR
    VP32[Pinned VP32 range] --> Integrate[Integrate and reconcile]
    VP64[Pinned VP64 range] --> Integrate
    VD[Current VD tree] --> Integrate
    Integrate --> Build[x64 DLL and simulator]
    Build --> Live[Live game and proxy]
    Build --> Server[Standalone server]
```

## What belongs in the integration

| Change | Action |
| --- | --- |
| Already present in VD | Account for the equivalent incoming change; prefer upstream code and naming, retaining deliberate VD behavior and newer gameplay. |
| Merged into VP32, missing from VP64 | Take the applicable changes on an explicit VP32 pull without waiting for VP64. Retain VP64 host and compatibility adaptations. |
| Open VP32 PR | Track it there. Keep a local patch if needed and avoid a duplicate VP64 PR. |
| Deliberate VD behavior that overlaps upstream | Preserve it or ask the owner when reconciliation would change it; verify it against the integrated code. |
| Reproducible gap in VP64 itself | Isolate it against the updated base and propose the fix upstream. |

For example, [VP32 #13776](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13776) changed Lua object identity. Account for it when integrating its range from either source. Test city and unit references through the proxy. A difference between the two old revisions alone does not justify a VD compatibility layer.

## Migration status

Snapshot: 2026-12-17, DLL `5979a21ff`. [VP64 #109](https://github.com/VoxPopuliTeam/VP64/pull/109) merged at `074d7654d` over the previous base `a545ce0fb`. The refresh covers farm coastlines, model capture, memory reports and installer checks. Keep the two ring fixes (`d225a5a63`, `6829fb23e`) pending [VP64 #110](https://github.com/VoxPopuliTeam/VP64/pull/110).

[Desktop and standalone Lua](lua-architecture.md) describes the single-service desktop trial, the earlier checksum failure and how to verify the paired Lua thread. The upstream refresh itself left Lua routing unchanged. The [Lua routing plan](lua-routing.md) describes how to move gameplay to 64-bit Lua and when to change UI dispatch.

| Area | Verified | Remaining work |
| --- | --- | --- |
| Rebase | VP64 `a545ce0fb` plus VP32 through `1301e9ec5` in `0dbf39aeb`, then VD gameplay and Lua support in `10210f5ed`. | Drop equivalent backports as VP64 catches up. |
| [Build and deployment](../../developers/civ5-dll/building.md) | [Hosted Debug and Release](https://github.com/CIVITAS-John/vox-populi/actions/runs/50162985121) passed. Local DLL smoke checks passed. Code and asset deployment passed in isolated installs. Win32 Debug still links for diagnosis. | Verify the live proxy and bridge. |
| [Release packaging](../../developers/distribution/releasing.md) | The installer verifies the pinned x64 Release binary and uses VP64's live package and installer routines. Isolated install, upgrade and removal passed. | Promote the pinned DLL build, then run the hosted installer dry run. |
| Simulator and capture | All 975 native tests passed on RL `21abf5ca`. Promotion replay retained 90 known assertions. The RL capture helper now accepts 64-bit inputs without changing the recording format. | Check a recording from a live VP64 session. |
| Standalone | Debug and Release reached turn 120, reloaded in a fresh process and reached 122 with save data and current deals. The official server also loaded the VD DLL headlessly. | Exercise the full VD stack and verify game identity across sessions. |
| Lua and deals | Gameplay deal snapshots and Lua target routing are present. | Verify both targets through the proxy, including a pending human draft. |

## Local checks for VP64 #109

At `5979a21ff` on 2026-12-17 the Debug x64 DLL smoke test and standalone build passed. With the mod Lua overlay, the managed probe closed on turn 1 and the save probe reloaded on turn 2 and reached turn 4 without Lua errors. The local compositor build covers Steam 4390913 only. No live deployment was tested.

| Check | Result |
| --- | --- |
| Rendering | Both coastline tests passed. No-Present stand-ins delivered 24/24 exact frames each with CPU and fence synchronization. All seven new model-filter cases passed. Eleven older cases failed on both the merged build and the installed pre-merge compositor. Sloth request `vd-1711` tracks the intermittent gray world separately. |
| Farm producer | All 20 native cases passed. The Python inventory omits `fields_under_routes` and `coast_source`. |
| Installer | 15 of 16 release tests passed. Local tags produce different DLL hashes for the 22- and 43-civ builds of 4.6.2, 4.7, 4.7.1 and 4.7.2. The merge preserved all previous DLL hashes. The development-data suite requires the missing `test_installer` helper. |
| Memory reports | Source and native output checks passed on x86 and x64 using a local runner. The export lacks `test_proxy_rt`, so the full harness including AddressSanitizer remains unverified. |

## Runtime decisions and verification

Gameplay scripts must work without UI. Client scripts can use gameplay bindings too. Keep observer actions with replay and startup or resume transitions together so they preserve order and cost one call each. Named functions run in their registering state. Use VP64's existing host and skip the separate VP32 Lua host experiment.

1. **Integrate the pinned range.** Follow the [worker command and affected-area verification policy](upstream-integration.md#worker-command). Record the range, reconciled VD differences and evidence; advance the selected checkpoint with the verified changes.
2. **Live game.** Check named calls across UI and game threads, reconnects, paused diplomacy, and event visibility for a deal and a city capture. Compare shutdown against the same VP64 revision without VD.
3. **Standalone.** Check table checksums, game identity, agent startup, autoplay, reports and negotiations. Save and resume in a fresh process. Verify that `GameID` persists, `LastSync` updates and `EventSequence` resumes without duplicate events. A separate new game must receive a different ID.

Keep the existing save format. The standalone server provides `Modding.OpenSaveData()`. Verify that live gameplay Lua can read and update the same identity before removing any client dependency.

## Headless migration backlog

Use [headless self-play](../../developers/vox-agents/agents/strategists/game-session.md#headless-self-play) to check victory archives and automatic repetition with the built-in AI. The experiment owner checks RL recordings separately. Two migration steps remain:

1. **Full LLM gameplay.** Run strategist seats against the standalone server. Check turn decisions, reports, diplomacy and recovery from a checkpoint against desktop sessions.
2. **End-to-end testing.** Automate bounded games through Bridge, MCP and Vox Agents, including a crash, reload, victory archive and next launch. Retire [mock tiers](../../developers/testing.md) only as the replacement tests reliably cover their contracts and failure cases.

## Vox Populi Lua fixes backlog

VP64 keeps nine fixes to Vox Populi's interface files as a list of text edits in `civ5-dll/64bit/tools/installer/vp_own_fixes.py`. Only its installer build applies them, so VD's packages lack them. The [merge review (D1)](merge-review-findings.md#d1-vp64s-own-lua-fixes-missing-from-vd) lists each fix and its effect. Not started.

1. **Fix the files in VP32.** Review each edit and propose it to Vox Populi, starting with the crash fix `eui-traits-query`, then `seat-unit-grid` and `seat-resource-icons`, then the three speed fixes. For example, VP32 #13467 already fixed the crash in one copy of `PopulateUniques.lua` but missed the one in `UI_bc1`.
2. **Decide on Highlight Building Bonuses separately.** VP64 turns it on by default because its crash affects only the 32-bit game, so those three edits do not suit VP32.
3. **Pull the result into VD** through the normal [integration process](upstream-integration.md).
