# Desktop and standalone Lua

**Decision open, 2026-12-17.** For developers investigating why desktop self-play pauses on turn 0, first establish where VP64 executes each script. The [VP64 refresh](README.md) at DLL `5979a21ff` did not change the Lua paths examined here.

```mermaid
flowchart LR
    Bridge[Bridge Service] --> CS[x64 CvConnectionService]
    CS -->|Standalone| Local[x64 Lua with database bindings]
    CS -->|Desktop| Scratch[x64 scratch state]
    Scratch -->|Recognized thread| Engine[32-bit engine Lua]
    Scratch -->|Unrecognized thread| Fallback[Local script execution]
```

## Observations before the refresh

Desktop here means the Civ V client with VP64, even with presentation suppressed. Standalone runs the server without the client. The [Bridge targets](../../developers/mcp-server/bridge.md#choosing-a-target) are logical: [CvConnectionService](../../../civ5-dll/CvGameCoreDLL_Expansion2/CvConnectionService.cpp) currently selects the same cached state for both.

In desktop run `20261217-203555-32496-1`, the DLL loaded event sequence 1 through engine Lua. At 20:36:24 local time Bridge registered and called `getTableChecksums`. All 25 counts were zero, including Units (214 rows locally). Locale was unavailable. MCP reopened the database, confirmed the mismatch and paused. Later saves failed because `Modding.OpenSaveData` was nil. The MCP log shows all 25 tables verified at 20:41:21, 20:41:30 and 20:41:58 in standalone runs.

Compare elapsed time from ConnectionService setup to the first Bridge script in each run's `Logs/connection.log` with elapsed time from its thread creation to channel 1 scratch initialization in `server.log`:

| Desktop run start | First script | Channel 1 initialization |
| --- | ---: | ---: |
| 18:57 | 95.405 s | 95.405 s |
| 20:26 | 4.309 s | 4.309 s |
| 20:35 | 5.077 s | 5.076 s |

Each run logged one forwarded ConnectionService chunk at setup on channel 0. None logged forwarding the registration script. Timing suggests a change of caller, but the logs do not identify the calling channel for each request.

## What to verify

1. Trace channel, state owner, thread ID and [HookLoadString](../../../civ5-dll/64bit/server/src/remote/srv_remote_lua.cpp) lookup at setup, registration, invocation, save and teardown. A lookup miss in the calling thread's registry loads the script locally. Check whether the named callback then runs in that environment.
2. Compare the same read-only probe in engine Lua, scratch Lua and [standalone Lua](../../../civ5-dll/64bit/server/src/srv_lua.cpp). Check indexed and iterated Units, DB queries, locale, save access, Players, Game and Map. The [checksum script](../../../mcp-server/lua/get-table-checksums.lua) can return zero for a missing subtable or an empty iterator. A nil GameInfo global would raise an error.
3. Check whether the [proxy](../../../civ5-dll/64bit/proxy/src/proxy_lua.cpp) sends GameInfo by value. Ordinary table copies omit metatables, which could lose dynamic lookups. Verify that mechanism before attributing the zeros to it. Keep the checksum guard active.

## Options for the owner

| Option | Execution and ownership | Main tradeoff to test |
| --- | --- | --- |
| A. Repair remote execution | Keep desktop scripts, callbacks and saves in engine Lua. Route work to the owning context. Keep standalone as it is. | Preserves engine behavior but retains IPC costs. Verify nested calls can complete without blocking the UI. |
| B. One x64 script environment | Reuse standalone gameplay bindings on desktop. Keep scripts and named functions in x64. Send specific UI and engine save operations to the client through adapters. | One registry, but each required client operation needs a supported adapter. Verify event ordering and return values. |
| C. Separate gameplay and UI environments | Run gameplay scripts in x64 and complete client scripts in engine Lua. Dispatch named calls to the registering state. Keep mixed scripts and engine saves together on the client. | Preserves UI scripts but requires two lifecycles, explicit routing and cleanup on reconnect. Define standalone behavior for client scripts. |

For B and C, verify the standalone bindings can use the live database without duplicating event listeners. Confirm which engine calls VP64 permits from each channel. Never share Lua registry references across independent states.

## Acceptance checks after a decision

- Compare desktop and standalone startup with the same mod data. Require 25 matching tables, the correct locale, game identity and ten advancing turns. A deliberate mismatch must still pause.
- Exercise registration, reconnect, nested external calls, paused leader diplomacy and a pending human trade. UI work must complete while game updates stop, without waiting on a lock held by the caller.
- Save and resume in a fresh process. Preserve GameID, update LastSync and continue EventSequence without duplicates. Start a separate game and check for a new ID. Verify shutdown releases callbacks.
