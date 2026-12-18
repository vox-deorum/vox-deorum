# Split desktop Lua routing in VP64

**Implemented split, live checks pending, 2026-12-18.** Desktop VP64 now uses [two Lua environments](lua-architecture.md) with one connection service. Client scripts, mixed startup requests, save data and UI callbacks keep the paired route. The UI dispatch decision in step 3 depends on live testing. Compare against the paired build at `b9167b57d` if needed. Standalone and classic 32-bit keep their existing routing.

```mermaid
flowchart TD
    B[Bridge] --> C[CvConnectionService]
    C -->|lua_execute| T{Target}
    C -->|lua_call| R{Registered owner}
    T -->|gameplay or omitted| G[64-bit gameplay Lua]
    T -->|client| P[Existing paired thread]
    R -->|Gameplay function| G
    R -->|Client function| P
    P --> E[32-bit engine Lua]
```

The VM determines which globals and functions a script sees. The **pump** is the code that checks the incoming queue and starts the call. A function can belong to engine Lua and still run during a game-core update. Check both before changing dispatch.

## Offline verification

The Debug DLL passed the database smoke test. The server Lua crossing tests passed 44 checks under clang and AddressSanitizer. A temporary standalone harness installed the desktop factory through the DLL export, leaving the engine side simulated. It opened and closed the gameplay VM, registered a function and checked player and team 0, the map and the scratch deal. All 25 table counts were nonzero, including 214 Units, with locale en_US. The normal standalone server saved at turn 2 and resumed to turn 4 with zero Lua errors.

The live checks below still need Civ V. In particular, nonzero counts alone do not establish matching checksums or working UI callbacks.

## 1. Trace the working build

Start desktop self-play with `vox-deorum strategist --config=self-play.json`. Confirm `ConnectionService paired VM: enabled` in the new server log. Repeat the UI checks in a human game with a leader conversation open.

- Trace one registration and invocation per feature. Record the request ID, function name, pump, native channel, owning VM and paired engine thread ID. Check for busy or early registrations, missing functions and delayed replies.
- Follow `VoxDeorumDiploMessages` from Bridge through the [connection service](../../../civ5-dll/CvGameCoreDLL_Expansion2/CvConnectionService.cpp) to the [panel update](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanel.lua). The leader screen stops normal game updates. The panel pumps before checking timeouts. Confirm the conversation advances without closing the screen. Repeat with a pending deal.
- Exercise newspaper preparation and delivery, tooltip registration and a human decision. Check the returned data as well as the visible result. Record whether UI updates continue during autoplay and suppressed rendering.

The original zero checksums happened during startup. They do not establish a diplomacy failure. Keep the baseline results with the build revision so the next step has a comparison.

## 2. Move gameplay only

- Give desktop gameplay its own Lua state for the lifetime of the connection service. Reuse the [standalone bindings](../../../civ5-dll/64bit/server/src/srv_lua.cpp) against the live game database. Verify GameInfo iteration, DB queries, locale, Players, Game, Map and deal access. Avoid starting a second host or installing duplicate event listeners. Fail initialization visibly if required bindings are missing.
- Use the existing [Bridge targets](../../developers/mcp-server/bridge.md#choosing-a-target). Keep `lua_call` name-based and `Game.RegisterFunction` unchanged. Resolve each name through its registering state, including MCP registrations. Keep `!PostProcessGameEvent` in gameplay. Never copy a Lua registry reference between VMs.
- Keep the paired thread for client scripts, UI functions and desktop save data. Preserve game identity, load-screen close, unpause and observer override ordering. If startup needs two requests, await the client transition before starting gameplay autoplay. In-game frame updates may not run until the load screen closes.
- Audit result collection, replacement, unregister, nested external calls and shutdown. Collect the state that ran the call. Fence active calls before releasing registrations and closing either state. Keep the existing Bridge messages and save format.

## 3. Decide whether UI dispatch needs to change

Fable recommended testing the existing callback path first. The engine already holds the UI closure. A second registry would add a new way for calls to stall if no UI frame arrives. The remaining question is whether the existing path runs UI work on the right thread.

| Evidence | Smallest next change |
| --- | --- |
| Correct owner, safe execution and timely replies | Keep existing registration and dispatch. |
| Correct owner, but UI work runs on an unsafe thread | Defer those calls to an explicit UI update. Verify a pump exists outside diplomacy and deals. A nested external wait is not proof of a UI update. |
| The paired thread cannot resolve the live UI callback | Test a UI-local registry with one tooltip call before migrating other handlers. |
| Registration fails because the service is starting or busy | Retry registration when ready and surface failure to the caller. |

If a UI-local registry is needed, first probe whether the panel and a client chunk see the same shared `Game` table. Keep closures in the UI and register only names and ownership with the DLL. Land registration and dispatch together. Return arguments to the UI pump, invoke the handler after releasing service locks, then submit the result or error for the original request and connection. Use a local response buffer. Reject stale replies, return `INVALID_FUNCTION` for missing handlers and fail promptly when no pump is available. Keep startup independent of this path.

## 4. Verify before proposing upstream changes

- Run the existing Lua crossing tests and exercise both targets in a live desktop session. Prove the VM used for direct scripts and registered calls. Require 25 matching table checksums, the correct locale and ten advancing turns. A deliberate mismatch must still pause.
- Repeat the UI baseline. Verify ordered diplomacy replies, a pending trade, newspaper receiver and view, tooltip retry, nested external responses and event visibility for a deal and a city capture.
- Reconnect, save and resume in a fresh process. Preserve GameID, update LastSync and continue EventSequence without duplicates. Start a new game and check for a new ID. Repeat startup and save checks in standalone.
- Keep the compositor out of test deployments. If the split regresses, restore the matching paired server and DLL build. Leave optimization and general refactoring for later.

Only propose an upstream change for a capability the split actually needs. Isolate it from VD-specific routing, test locally, then request Fable review and discuss substantial findings before submission. Removing the paired workaround is a separate decision once its remaining uses are known.
