# Rebase Vox Deorum on VP64

Use [VP64](https://github.com/VoxPopuliTeam/VP64) as the new base for `civ5-dll`. Bring the base up to date with the merged [VP32](https://github.com/LoneGazebo/Community-Patch-DLL) changes VD relies on, then replay only the changes specific to Vox Deorum. The next step is to refresh the base and identify that remaining VD diff.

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

Snapshot: 2026-12-16. The scratch checkout at `temp/vp64/integration/civ5-dll` on `investigation/vp64-integration` tested VP64 `69b91ca87` with VD `c079bd84a`. It is an uncommitted trial merge with the conflicts resolved on disk. The index still records conflicts. Preserve it as a reference and use a fresh worktree for the rebase.

| Area | Evidence | Remaining work |
| --- | --- | --- |
| Tactical AI, pathfinding, economy and other gameplay changes | The trial resolved all 108 conflict regions across 40 files. | Reuse decisions where they still apply. Recheck the diff after upstream catch-up. |
| x64 DLL | Debug and Release each compiled 192 units, passed the narrowing check with no new diagnostics and passed 18 smoke steps. | Repeat on the rebased DLL, including the two newer DLL commits below. |
| DLL shutdown | Both trial builds took about 5 seconds to unload. The VP64 Debug baseline took about 20 ms. | Reproduce on the new base. Check whether shutdown waits for the stack overflow worker. |
| Simulator and capture | Extraction, schema generation, recording layout and syntax checks passed on the trial. | Mirror the capture helper width change in the simulator source if still needed. Check P4 and SMALLHEAP settings, run the full harness and compare recordings. |
| Gameplay deals | vd-1592 and vd-1593 completed. DLL `e62a72926` adds scratch deals and current-deal snapshots. MCP fixtures passed without UI. | Verify that inspecting and reporting deals leaves a pending human draft intact. |
| Lua routing | vd-1588 and vd-1589 completed. DLL `14bd6f912`, bridge and MCP carry the target. Both targets still use the same state. vd-1596 inventoried callers. | Review vd-1645, in progress at this snapshot, then verify registration and callbacks across proxy channels. |
| Standalone persistence | [VP64 #93](https://github.com/VoxPopuliTeam/VP64/pull/93) is queued for upstream integration. Its standalone probes passed for a new game, a fresh-process reload and a second independent game. | Use the upstream export when available, or apply `954cd73b9` locally for testing. Verify the full VD stack. |

The local trial notes are in `temp/vp64/tactical-ai.md`. The patches `combined-resolution.patch` and `integration/x64-build.patch` under `temp/vp64/` depend on the trial revisions. Use the recorded decisions when the base changes. Reproduce the DLL checks with `64bit/tools/x64-dll/build_all.py` in Debug and Release using Clang 20.1.8 and a private game database.

## Runtime decisions and verification

Gameplay scripts must work without UI. Client scripts can use gameplay bindings too. Keep observer actions with replay and startup or resume transitions together so they preserve order and cost one call each. Named functions run in their registering state. Use VP64's existing host and skip the separate VP32 Lua host experiment.

1. **Refresh and replay.** Record the VP64 revision, the VP32 changes it lacks and any temporary backports. Rebase the remaining VD changes, including the [connection service](../../developers/civ5-dll/connection.md) and capture hooks. Repeat the build and simulator checks above.
2. **Live game.** Check named calls across UI and game threads, reconnects, paused diplomacy, and event visibility for a deal and a city capture. Compare shutdown against the same VP64 revision without VD.
3. **Standalone.** Check table checksums, game identity, agent startup, autoplay, reports and negotiations. Save and resume in a fresh process. Verify that `GameID` persists, `LastSync` updates and `EventSequence` resumes without duplicate events. A separate new game must receive a different ID.

Keep the existing save format. The client currently supplies `Modding.OpenSaveData()` for identity even on a fresh game. Once the gameplay host supplies it, verify identity there before removing the temporary client dependency.
