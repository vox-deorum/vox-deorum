# Desktop and standalone Lua

**Desktop trial, 2026-12-17.** Keep one ConnectionService. Run its scripts in Civ V's 32-bit engine Lua, with gameplay calls going to the 64-bit DLL. Standalone keeps its local bindings. The desktop checksum and UI flows still need a live run. Check for `lua: ConnectionService paired VM: enabled` in the new desktop run `server.log` before testing.

## What changed for desktop

- **Setup and handoff.** The [remote server](../../../civ5-dll/64bit/server/src/remote/srv_remote_lua.cpp) gives ConnectionService a private scratch VM. It indexes both the script coroutine and the callback stack, so the same pair follows a drain from UI to game core. Owner 14 is a private registry label, not an IPC channel. The proxy uses the calling channel. Scripts use the engine's native globals without copying the scratch library tables over them.
- **Direct UI and Bridge callbacks.** The server borrows the live pair through [DllTryLockConnectionLua](../../../civ5-dll/CvGameCoreDLL_Expansion2/CvConnectionService.cpp) for `Game.RegisterFunction`, `Game.UnregisterFunction` and `Game.CallExternal`. The engine keeps the closure and its environment. The server keeps its reference with the paired thread ID. A conflicting drain causes registration to fail immediately so the UI can retry. Synchronous external calls return `nil, error`; unregister after shutdown is a no-op.
- **Teardown.** Shutdown fences drains and clears retained handles before the server removes the pair and closes the private VM. Use a matching server and gamecore: the server selects this path only when the DLL exports the lock hook.

The [Lua crossing tests](../../../civ5-dll/64bit/server/tests/remote/luacrossing/test_luacrossing_server.py) use real Lua and stand-ins for the engine and DLL lock. They cover a registration on one thread followed by execution on another, nested access, contention and teardown. They cannot verify that Civ UI and the paired thread share the engine registry or that the live engine exposes the expected globals.

## Where a new script runs

Desktop includes Civ V with rendering suppressed. Standalone runs without the client. Both use the same 64-bit gameplay DLL. The [Bridge targets](../../developers/mcp-server/bridge.md#choosing-a-target) currently select the same cached Lua state in [CvConnectionService](../../../civ5-dll/CvGameCoreDLL_Expansion2/CvConnectionService.cpp).

```mermaid
flowchart TD
    CS[ConnectionService loads a script] -->|Desktop| Lookup{Caller recognizes scratch state?}
    CS -->|Standalone| Local[64-bit standalone Lua]
    Lookup -->|Yes| Engine[32-bit engine Lua]
    Lookup -->|No| Scratch[64-bit scratch Lua]
    Engine -->|Native lookup| API[Engine APIs]
    Scratch -->|Fetch missing globals over IPC| API
    Local -->|Local lookup| Bindings[Standalone bindings]
```

Follow one expression, `GameInfo.Units()`, through the three paths:

- **Desktop, recognized.** [HookLoadString](../../../civ5-dll/64bit/server/src/remote/srv_remote_lua.cpp) prepares a stub. When the DLL calls it, [ServeRunChunk](../../../civ5-dll/64bit/proxy/src/proxy_lua.cpp) runs the whole script on the paired engine Lua thread. The engine resolves `Units` and runs the iterator there. A gameplay call such as `player:GetGold()` goes back to the 64-bit DLL. The script's results or error return to the scratch state.
- **Desktop, unrecognized.** The script runs on the cached scratch state. If `GameInfo` is missing locally, `GlobalIndex` asks the engine for that global. Scratch Lua then looks up `Units` on the decoded value. A remote function reference can call back into the engine, but an ordinary table copy loses its metatable. We have yet to verify how this session transferred `GameInfo`.
- **Standalone.** [Server Lua](../../../civ5-dll/64bit/server/src/srv_lua.cpp) provides its own database-backed `GameInfo` and iterator, plus `DB.Query`, locale and save access. No desktop UI exists. A passing standalone checksum verifies these bindings only.

## Why setup and later calls differed before the fix

1. **Setup.** Desktop VP64 pairs a 32-bit engine Lua thread with a 64-bit scratch Lua thread. ConnectionService caches the scratch pointer. VP64 records the pair in the creating native service thread's registry.
2. **Registration.** [MCP](../../../mcp-server/src/bridge/lua-function.ts) sends a script calling `Game.RegisterFunction`. If a different native thread loads it, `FindThread` can miss the same cached pointer in that caller's registry. That changes where the function is created.
3. **Invocation.** `HandleLuaCall` retrieves the saved function and calls `lua_pcall` directly. It skips `HookLoadString`. A remote reference invokes the engine closure; a local closure runs in scratch Lua. Trace registration as well as invocation to identify which one ran.
4. **Save and teardown.** Save scripts go through the load check again. Freeing the paired thread also requires a successful owner lookup. Finding the pair alone does not make concurrent use of a Lua state safe.

## Observations before the refresh

The [VP64 refresh](README.md) at DLL 5979a21ff did not change these Lua paths.

In desktop run `20261217-203555-32496-1`, the DLL loaded event sequence 1 through engine Lua. At 20:36:24 local time Bridge registered and called `getTableChecksums`. All 25 counts were zero, including Units (214 rows locally). Locale was unavailable. MCP reopened the database, confirmed the mismatch and paused. Later saves failed because `Modding.OpenSaveData` was nil. The MCP log shows all 25 tables verified at 20:41:21, 20:41:30 and 20:41:58 in standalone runs.

Compare elapsed time from ConnectionService setup to the first Bridge script in each run's `Logs/connection.log` with elapsed time from its thread creation to channel 1 scratch initialization in `server.log`:

| Desktop run start | First script | Channel 1 initialization |
| --- | ---: | ---: |
| 18:57 | 95.405 s | 95.405 s |
| 20:26 | 4.309 s | 4.309 s |
| 20:35 | 5.077 s | 5.076 s |

Each run logged one forwarded ConnectionService chunk at setup on channel 0. None logged forwarding the registration script. The registration pointer in each connection log matched the original scratch coroutine. The logs do not identify the calling channel for each request. An isolated handoff reproduced the lookup miss. A separate callback experiment found that engine references decoded with thread ID 0 could not resolve.

## What to verify

1. Trace channel, state owner, thread ID and [HookLoadString](../../../civ5-dll/64bit/server/src/remote/srv_remote_lua.cpp) lookup at setup, registration, invocation, save and teardown. A lookup miss in the calling thread's registry loads the script locally. Check whether the named callback then runs in that environment.
2. Compare the same read-only probe in engine Lua, scratch Lua and [standalone Lua](../../../civ5-dll/64bit/server/src/srv_lua.cpp). Check indexed and iterated Units, DB queries, locale, save access, Players, Game and Map. The [checksum script](../../../mcp-server/lua/get-table-checksums.lua) can return zero for a missing subtable or an empty iterator. A nil GameInfo global would raise an error.
3. Check whether the [proxy](../../../civ5-dll/64bit/proxy/src/proxy_lua.cpp) sends GameInfo by value. Ordinary table copies omit metatables, which could lose dynamic lookups. Verify that mechanism before attributing the zeros to it. Keep the checksum guard active.

## Options considered

| Option | Execution and ownership | Main tradeoff to test |
| --- | --- | --- |
| A. Repair remote execution | Keep desktop scripts, callbacks and saves in engine Lua. Route work to the owning context. Keep standalone as it is. | Preserves engine behavior but retains IPC costs. Verify nested calls can complete without blocking the UI. |
| B. One x64 script environment | Reuse standalone gameplay bindings on desktop. Keep scripts and named functions in x64. Send specific UI and engine save operations to the client through adapters. | One registry, but each required client operation needs a supported adapter. Verify event ordering and return values. |
| C. Separate gameplay and UI environments | Run gameplay scripts in x64 and complete client scripts in engine Lua. Dispatch named calls to the registering state. Keep mixed scripts and engine saves together on the client. | Preserves UI scripts but requires two lifecycles, explicit routing and cleanup on reconnect. Define standalone behavior for client scripts. |

For B and C, verify the standalone bindings can use the live database without duplicating event listeners. Confirm which engine calls VP64 permits from each channel. Never share Lua registry references across independent states.

## Live acceptance checks

- Compare desktop and standalone startup with the same mod data. Require 25 matching tables, the correct locale, game identity and ten advancing turns. A deliberate mismatch must still pause.
- Exercise registration, reconnect, nested external calls, paused leader diplomacy and a pending human trade. UI work must complete while game updates stop, without waiting on a lock held by the caller.
- Save and resume in a fresh process. Preserve GameID, update LastSync and continue EventSequence without duplicates. Start a separate game and check for a new ID. Verify shutdown releases callbacks.
