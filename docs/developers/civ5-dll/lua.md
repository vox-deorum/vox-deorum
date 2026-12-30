# civ5-dll: Lua on desktop VP64

This page is for developers who add or change Lua that runs through the connection service. On desktop VP64, gameplay scripts run in a 64-bit Lua state in the server and client scripts run in Civ V's 32-bit engine. Standalone and classic 32-bit have one state for both. The wire messages are on the [connection service](connection.md) page.

Use a matching server and DLL. In a new desktop server log, check for both `ConnectionService paired VM: enabled` and a nonzero `ConnectionService gameplay VM` address.

## What changed for desktop

- **Gameplay.** The desktop server installs the DLL's `DllSetConnectionGameplayLua` callbacks during boot. Setup opens a local VM with the DLL's game database, locale, a separate scratch deal and native gameplay bindings. It builds the indexed `Players` and `Teams` tables locally because the engine's `gc_post` runs in a different VM. This VM has no `Modding`, `GameEvents` or `LuaEvents`, and no `io`, `os` or `require`. Local scripts hold the game-core lock. Client scripts yield it before entering engine Lua. Save data and UI events stay on the client. If the local VM fails to initialize, setup stops before opening the pipe.
- **Client setup and handoff.** The [remote server](../../../civ5-dll/64bit/server/src/remote/srv_remote_lua.cpp) gives ConnectionService a private scratch VM. It indexes both the script coroutine and the callback stack, so the same pair follows a drain from UI to game core. Owner 14 is a private registry label, not an IPC channel. The proxy uses the calling channel. Scripts use the engine's native globals without copying the scratch library tables over them.
- **Direct UI and Bridge callbacks.** The server borrows the live pair through [`DllTryLockConnectionLua`](../../../civ5-dll/CvGameCoreDLL_Expansion2/CvConnectionService.cpp) for `Game.RegisterFunction`, `Game.UnregisterFunction` and `Game.CallExternal`. The engine keeps the closure and its environment. The server keeps its reference with the paired thread ID. A conflicting drain causes registration to fail immediately so the UI can retry. A refused synchronous external call returns `nil, error`. Unregistering after shutdown does nothing.
- **Teardown.** Shutdown fences drains and clears retained handles before the server removes the pair and closes the private VM. The server selects the paired path only when the DLL exports the lock hook.

## Where a new script runs

Desktop includes Civ V with rendering suppressed. Standalone runs without the client. Both use the same 64-bit gameplay DLL. The [Bridge targets](../mcp-server/bridge.md#choosing-a-target) select the state for a `lua_execute` script. A named `lua_call` follows the state that registered the function, and so does an async `Game.CallExternal` callback. [Event captures](connection.md#event-capture) must be registered in gameplay Lua.

```mermaid
flowchart TD
    CS[ConnectionService] -->|Desktop gameplay or omitted| Local[64-bit gameplay Lua]
    CS -->|Desktop client| Pair[Paired thread]
    Pair --> Engine[32-bit engine Lua]
    CS -->|Standalone either target| Standalone[64-bit host Lua]
    Local --> DB[Server database]
    Standalone --> DB
    Engine --> UI[UI events and save data]
```

For example, `GameInfo.Units()` on the default target reads from the server's game database using the [standalone iterator](../../../civ5-dll/64bit/server/src/srv_lua.cpp). On the client target, [`HookLoadString`](../../../civ5-dll/64bit/server/src/remote/srv_remote_lua.cpp) forwards the chunk to [`ServeRunChunk`](../../../civ5-dll/64bit/proxy/src/proxy_lua.cpp). The engine resolves `Units` and runs the iterator there. A gameplay call such as `player:GetGold()` from that script goes back to the 64-bit DLL.

The VM decides which globals and functions a script sees. The **pump** is the code that checks the incoming queue and starts the call, so a function can belong to engine Lua and still run during a game-core update. Check both before changing dispatch. [Threads and pump points](connection.md#threads-and-pump-points) lists the pumps.

## Rules when changing this

- Resolve a function through the state that registered it. Never copy a Lua registry reference between independent states.
- A paired thread does not make concurrent use of a Lua state safe. A new call path that can reach the three functions above must enter `CallbackScope` first, as the [lean Lua call](merge-ownership.md#check-on-every-pull) does.
- A wait inside a synchronous `Game.CallExternal` does not prove that a UI update ran.
- Keep the table checksum guard. The [checksum script](../../../mcp-server/lua/get-table-checksums.lua) reports zero rows, without an error, for a missing `GameInfo` subtable or an empty iterator.
- Do not start a second host or install duplicate event listeners for gameplay Lua.

## Crossing tests

The [Lua crossing tests](../../../civ5-dll/64bit/server/tests/remote/luacrossing/test_luacrossing_server.py) use real Lua and stand-ins for the engine and DLL lock. They cover a registration on one thread followed by execution on another, nested access, contention and teardown. They cannot verify that Civ UI and the paired thread share the engine registry or that the live engine exposes the expected globals.

## Live checks with no recorded run

All of these need Civ V.

- **Startup.** Compare desktop and standalone with the same mod data. Require matching table checksums, the correct locale and game identity, and ten advancing turns. A deliberate mismatch must still pause. Nonzero row counts alone do not show that checksums match.
- **Routing trace.** For one registration and call per feature, record the request ID, function name, pump, native channel, owning VM and paired thread ID. Look for busy or early registrations, missing functions and delayed replies.
- **Diplomacy.** In a human game with the leader screen open, `VoxDeorumDiploMessages` replies arrive in order and the conversation advances without closing the screen. Repeat with a pending deal. UI work must complete while game updates are stopped, without waiting on a lock the caller holds.
- **Other UI features.** Newspaper preparation and delivery, tooltip registration and retry, a human decision, reconnect and nested external calls. Check returned data as well as the screen, and whether UI updates continue during autoplay and suppressed rendering.
- **Event visibility.** Check a deal and a city capture.
- **Save and resume.** In a fresh process, preserve GameID, update LastSync and continue EventSequence without duplicates. A new game gets a new ID. Shutdown releases callbacks. Repeat the startup and save checks in standalone.
- **Open question: UI dispatch.** UI functions are still called through the engine's own closure on the paired thread. Whether that runs UI work on a safe thread is untested. If it does not, defer those calls to an explicit UI update and confirm a pump exists outside diplomacy and deals. If the paired thread cannot resolve a live UI callback, try a UI-local registry with one tooltip call first.
