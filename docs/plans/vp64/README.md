# Rebase Vox Deorum on VP64

`civ5-dll` now uses [VP64](https://github.com/VoxPopuliTeam/VP64) as its base on `vox-deorum-vp64`. For each refresh, bring the base up to date with merged [VP32](https://github.com/LoneGazebo/Community-Patch-DLL) changes, then replay the remaining Vox Deorum patches. Keep our VP64 submissions in VD until the base includes them.

```mermaid
flowchart LR
    VP32[Merged VP32 changes] -->|Upstream sync or backport| Base[VP64 base]
    Base --> Rebase[Replay VD changes]
    VD[VD patches] --> Rebase
    Rebase --> Build[x64 DLL and simulator]
    Build --> Live[Live game and proxy]
    Build --> Server[Standalone server]
```

## What belongs in the rebase

| Change | Action |
| --- | --- |
| Already present in VP64 | Take the VP64 implementation. Drop the equivalent patch from the replay. |
| Merged into VP32, missing from the selected VP64 revision | Expect the upstream sync. If testing needs it sooner, backport it to the base separately and drop the backport once upstream catches up. |
| Open VP32 PR | Track it there. Keep a local patch if needed and avoid a duplicate VP64 PR. |
| VD behavior still missing after the sync | Replay it on VP64 and verify it against the new host. |
| Reproducible gap in VP64 itself | Isolate it against the updated base and propose the fix upstream. |

For example, [VP32 #13776](https://github.com/LoneGazebo/Community-Patch-DLL/pull/13776) changed Lua object identity. Treat that as upstream catch-up. Test city and unit references through the proxy once the base includes it. A difference between the two old revisions alone does not justify a VD compatibility layer.

## Migration status

Snapshot: 2026-12-17, DLL `3243ec579`. The current checkout supersedes the trial merge.

| Area | Verified | Remaining work |
| --- | --- | --- |
| Rebase | VP64 `a545ce0fb` plus VP32 through `1301e9ec5` in `0dbf39aeb`, then VD gameplay and Lua support in `10210f5ed`. | Drop equivalent backports as VP64 catches up. |
| [Build and deployment](../../developers/civ5-dll/building.md) | [Hosted Debug and Release](https://github.com/CIVITAS-John/vox-populi/actions/runs/50162985121) passed. Local DLL smoke checks passed. Code and asset deployment passed in isolated installs. Win32 Debug still links for diagnosis. | Verify the live proxy and bridge. |
| [Release packaging](../../developers/distribution/releasing.md) | The installer verifies the pinned x64 Release binary and uses VP64's live package and installer routines. Isolated install, upgrade and removal passed. | Promote the pinned DLL build, then run the hosted installer dry run. |
| Simulator and capture | All 975 native tests passed on RL `21abf5ca`. Promotion replay retained 90 known assertions. The RL capture helper now accepts 64-bit inputs without changing the recording format. | Check a recording from a live VP64 session. |
| Standalone | Debug and Release reached turn 120, reloaded in a fresh process and reached 122 with save data and current deals. The official server also loaded the VD DLL headlessly. | Exercise the full VD stack and verify game identity across sessions. |
| Lua and deals | Gameplay deal snapshots and Lua target routing are present. | Verify both targets through the proxy, including a pending human draft. |

## Runtime decisions and verification

Gameplay scripts must work without UI. Client scripts can use gameplay bindings too. Keep observer actions with replay and startup or resume transitions together so they preserve order and cost one call each. Named functions run in their registering state. Use VP64's existing host and skip the separate VP32 Lua host experiment.

1. **Refresh and replay.** On each upstream refresh, record the base and temporary backports, then repeat the build and simulator checks.
2. **Live game.** Check named calls across UI and game threads, reconnects, paused diplomacy, and event visibility for a deal and a city capture. Compare shutdown against the same VP64 revision without VD.
3. **Standalone.** Check table checksums, game identity, agent startup, autoplay, reports and negotiations. Save and resume in a fresh process. Verify that `GameID` persists, `LastSync` updates and `EventSequence` resumes without duplicate events. A separate new game must receive a different ID.

Keep the existing save format. The standalone server provides `Modding.OpenSaveData()`. Verify that live gameplay Lua can read and update the same identity before removing any client dependency.

## Headless migration backlog

Use [headless self-play](../../developers/vox-agents/agents/strategists/game-session.md#headless-self-play) to check victory archives and automatic repetition with the built-in AI. The experiment owner checks RL recordings separately. Two migration steps remain:

1. **Full LLM gameplay.** Run strategist seats against the standalone server. Check turn decisions, reports, diplomacy and recovery from a checkpoint against desktop sessions.
2. **End-to-end testing.** Automate bounded games through Bridge, MCP and Vox Agents, including a crash, reload, victory archive and next launch. Retire [mock tiers](../../developers/testing.md) only as the replacement tests reliably cover their contracts and failure cases.
