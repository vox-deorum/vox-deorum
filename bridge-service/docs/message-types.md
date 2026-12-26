# Message Types Reference

This page lists every JSON message exchanged between the Bridge Service and the Community Patch DLL. The pipe itself, including how a drop is noticed, is described in [connection.md](../../docs/developers/bridge-service/connection.md); this page owns the message shapes.

Every message has a `type`. A message that expects a reply also has an `id`: the bridge assigns a string UUID to its requests, and a forwarded game event carries a number. The type definitions are in [src/types/](../src/types/).

| Message | Direction | Reply |
| --- | --- | --- |
| `lua_call`, `lua_execute` | Bridge to DLL | `lua_response` with the same `id` |
| `lua_register`, `lua_unregister`, `lua_clear` | DLL to Bridge | none |
| `external_register`, `external_unregister` | Bridge to DLL | none |
| `external_call` | DLL to Bridge | `external_response` with the same `id` |
| `pause_player`, `unpause_player`, `clear_paused_players`, `set_production_mode` | Bridge to DLL | none |
| `game_event` | DLL to Bridge | none |
| `echo_response` | DLL to Bridge | none |
| `connection_hello` | Bridge to DLL, TCP only | `connection_ready` or `connection_refused` |

**Delimiter:** Messages are delimited by `!@#$%^!`, so one write can carry several. See [Message Batching](#message-batching).

There are no keep-alive messages. The bridge notices a drop only from `node-ipc`'s `disconnect` event; [Reconnection](../../docs/developers/bridge-service/connection.md#reconnection) covers what happens next.

## Lua Operations

### Lua Function Call

**Bridge → DLL**

Calls a function that Lua registered with `lua_register`.

```typescript
{
  "type": "lua_call",
  "function": string,    // Name of a registered function
  "args": any[],         // Arguments, in order
  "id": string           // UUID assigned by the bridge
}
```

The DLL pushes each entry of `args` as one Lua argument, so `[{"playerId": 0}]` passes one table. Anything other than an array, such as `{}` or a bare object, passes no arguments. The bridge forwards the HTTP request's `args` unchanged and fills in `{}` when it is missing ([api-reference.md](api-reference.md#execute-single-function)).

**Example:**

```json
{
  "type": "lua_call",
  "function": "GetGameTurn",
  "args": [],
  "id": "123e4567-e89b-12d3-a456-426614174000"
}
```

### Lua Script Execution

**Bridge → DLL**

Runs a Lua script string. The reply is a `lua_response`, the same as for a function call.

```typescript
{
  "type": "lua_execute",
  "script": string,      // Raw Lua code to execute
  "target"?: string,     // Lua context: "gameplay" (default) or "client"
  "id": string           // UUID assigned by the bridge
}
```

`target` names the Lua context the script runs in: `gameplay` when omitted, or `client`. The bridge checks the field before forwarding and answers any other value with `INVALID_TARGET`, including an explicit null or a non-string value. Only the exact lowercase strings `gameplay` and `client` pass. The DLL applies the same check. Both accepted targets currently run on the engine's existing Lua state.

### Lua Response

**DLL → Bridge**

Answers `lua_call` and `lua_execute`.

```typescript
{
  "type": "lua_response",
  "id": string,          // Matches the request ID
  "success": boolean,
  "result"?: any,        // On success: the single return value, an array for several, absent for none
  "error"?: {            // Error details (on failure)
    "code": string,
    "message": string,
    "details"?: string
  }
}
```

The bridge gives each request 600 seconds for its reply and then settles it with `CALL_TIMEOUT`. The bridge always uses this wait, which is set in `bridge-service/src/services/dll-connector.ts`; there is no setting for it.

The DLL returns `INVALID_FUNCTION` when the function is not registered, and `LUA_EXECUTION_ERROR` when the call or script raises an error. A `lua_execute` with an unrecognized `target` gets `INVALID_TARGET`. The DLL parses each message into a 512 KiB JSON pool, at most 32 levels deep counting the message itself. A `lua_call` or `lua_execute` over either limit runs nothing and gets `SERIALIZATION_ERROR`. So does a `lua_call` whose arguments do not fit the [Lua stack](../../docs/developers/civ5-dll/connection.md#lua-stack-room), for example 10,000 separate numbers. A message over about 10 MB can be discarded before it is read, so that request ends in `CALL_TIMEOUT`. A call or script that runs but whose result does not fit the reply's own 512 KiB pool gets `RESULT_TOO_LARGE` with no `result` ([result size limit](api-reference.md#result-size-limit)).

The bridge returns this message to the HTTP caller as it arrived, `type` and `id` included ([api-reference.md](api-reference.md#lua-responses)). Errors use the standard response envelope. [error-handling.md](../../docs/developers/bridge-service/error-handling.md) owns the envelope and the code meanings.

**Error Example:**

```json
{
  "type": "lua_response",
  "id": "123e4567-e89b-12d3-a456-426614174000",
  "success": false,
  "error": {
    "code": "LUA_EXECUTION_ERROR",
    "message": "attempt to index a nil value"
  }
}
```

## Lua Function Registry

### Register Function

**DLL → Bridge**

Sent when a Lua function becomes callable.

```typescript
{
  "type": "lua_register",
  "function": string         // Function name
}
```

**Example:**

```json
{
  "type": "lua_register",
  "function": "GetCity"
}
```

### Unregister Function

**DLL → Bridge**

Sent when a Lua function is unregistered.

```typescript
{
  "type": "lua_unregister",
  "function": string         // Function name to unregister
}
```

### Clear All Functions

**DLL → Bridge**

```typescript
{
  "type": "lua_clear"
}
```

The bridge clears its function registry when it receives this message. The current DLL never sends it, so the bridge keeps the names it has learned until they are unregistered or the game registers them again.

## External Functions

### Register External Function

**Bridge → DLL**

Tells the DLL that an HTTP endpoint is available as a Lua function. The registration flag does not constrain how Lua calls it.

```typescript
{
  "type": "external_register",
  "name": string,            // Function name used in Lua
  "async": boolean           // Flag forwarded from the HTTP registration
}
```

### Unregister External Function

**Bridge → DLL**

Removes an external function from the Lua environment.

```typescript
{
  "type": "external_unregister",
  "name": string             // Function name to unregister
}
```

### External Function Call

**DLL → Bridge**

Lua called an external function, and the DLL forwards the call.

```typescript
{
  "type": "external_call",
  "id": string,              // Call ID assigned by the DLL
  "function": string,        // External function name
  "args"?: any,              // Absent for no Lua arguments, the value for one, an array for several
  "async": boolean           // true when the final Lua argument is a function
}
```

The DLL sets `async` from the Lua call, independent of the registration flag. For example, `Game.CallExternal("AnalyzeThreat", data)` sends `async: false` and waits up to 1 second. `Game.CallExternal("AnalyzeThreat", data, onThreat)` sends `async: true` when `onThreat` is a function. The bridge forwards `args` unchanged; the DLL excludes `onThreat` from it. The example below is an asynchronous call that passed one table.

**Example:**

```json
{
  "type": "external_call",
  "id": "call_1234_567890_1",
  "function": "AnalyzeThreat",
  "args": { "unitId": 5, "playerId": 1 },
  "async": true
}
```

### External Function Response

**Bridge → DLL**

Answers `external_call`. The bridge copies the fields of the callback's 2xx body into this message after `type` and `id`, so an envelope body supplies `success` and `result` or `error`. A callback that times out or fails becomes `CALL_TIMEOUT`, `NETWORK_ERROR` or `INTERNAL_ERROR` instead ([src/services/external-manager.ts](../src/services/external-manager.ts), `executeExternalCall()`). [api-reference.md](api-reference.md#callback-request) owns the callback contract.

```typescript
{
  "type": "external_response",
  "id": string,              // Matches the call ID
  "success": boolean,
  "result"?: any,            // The body's result field (on success)
  "error"?: {                // The body's error field (on failure)
    "code": string,
    "message": string,
    "details"?: string
  }
}
```

**Example**, for a callback that answered `{"success": false, "error": {"code": "CALL_FAILED", "message": "Busy"}}`:

```json
{
  "type": "external_response",
  "id": "call_1234_567890_1",
  "success": false,
  "error": { "code": "CALL_FAILED", "message": "Busy" }
}
```

The DLL reads only `success`, `result` and `error.code`. Lua gets `result` and `nil`, or `nil` and the error code, so here it receives `nil, "CALL_FAILED"` and never sees `"Busy"`. The DLL cannot read a message that does not fit its 512 KiB JSON pool or that nests more than 32 levels. Lua then gets `nil, "SERIALIZATION_ERROR"`, or `nil` and the `error.code` of a failure answer. A synchronous call also gets `nil, "SERIALIZATION_ERROR"` when the result does not fit the [Lua stack](../../docs/developers/civ5-dll/connection.md#lua-stack-room) beside the arguments it holds. A message over about 10 MB can be discarded before it is read, so a synchronous call returns `CALL_TIMEOUT` and an async callback never runs.

## Game Pause Control

All four messages are fire-and-forget. A disconnect clears the paused set and production mode on the DLL side.

### Pause Player

**Bridge → DLL**

Adds a player to the paused set. While any alive, turn-active major civ is in the set, the DLL holds turn processing and does not resume by itself. The game-side behavior is in [civ5-dll/connection.md](../../docs/developers/civ5-dll/connection.md#flow-control-and-game-pacing).

```typescript
{
  "type": "pause_player",
  "playerID": number         // Player ID (0-based index)
}
```

### Unpause Player

**Bridge → DLL**

Removes a player from the paused set.

```typescript
{
  "type": "unpause_player",
  "playerID": number         // Player ID to remove from the set
}
```

### Clear Paused Players

**Bridge → DLL**

Removes every player from the paused set.

```typescript
{
  "type": "clear_paused_players"
}
```

### Set Production Mode

**Bridge → DLL**

Turns production mode on or off. While it is on, the end of an AI turn starts a 5-second cooldown. The cooldown holds turn processing while a living major AI is turn-active, whether or not any player is paused. While no living major civ is turn-active, such as during the city-state and barbarian turns, play continues and the 5 seconds keep counting. A human's turn becoming active cancels the cooldown. For example, the next AI waits until 5 seconds after the previous AI's turn ended, whether it plays in the same game turn or opens the next one; when a human's turn comes next, the game does not wait.

```typescript
{
  "type": "set_production_mode",
  "enabled": boolean
}
```

## Game Events

### Game Event

**DLL → Bridge**

The DLL sends these from two sources:

- **Forwarded game hook.** The DLL forwards each game hook that passes its filters. An event from this source always has a numeric `id` and a `payload`.
- **Custom event.** Lua can call `Game.BroadcastEvent(name, payload, generateId)` to send an event of its own. It has an `id` only when `generateId` is truthy and a `payload` only when the second argument is a table, and it skips the schema and the blacklist.

```typescript
{
  "type": "game_event",
  "id"?: number,                   // Event ID: (turn * 1000000) + sequence
  "event": string,                 // Event name (e.g., "PlayerDoTurn")
  "payload"?: object,              // Event-specific data
  "extraPayload"?: object,         // Added by a Lua post-processor
  "visibility"?: number[],         // Player visibility, added by a Lua post-processor
  "snapshot"?: unknown,            // Result of a registered event capture
  "snapshotError"?: {              // Sent instead of snapshot when the capture failed
    "code": "CAPTURE_FAILED" | "SNAPSHOT_TOO_LARGE",
    "message": string              // At most 256 UTF-8 bytes
  }
}
```

The bridge renames `event` to `type` before it broadcasts the event to SSE or the event pipe, so subscribers see a different shape; see [event-pipe.md](event-pipe.md).

**Event captures.** When MCP registers a capture for a forwarded hook, the DLL runs it while the game is still handling the hook and sends the result in `snapshot`, which can be several megabytes. A capture that fails sends `snapshotError` instead, with the same `id`, `payload`, `extraPayload` and `visibility`. A hook without a capture, or whose capture returns `nil`, has neither field and the same bytes as before. The [events page](../../docs/developers/mcp-server/knowledge/events.md#capturing-state-with-an-event) owns the capture contract.

**Example with a snapshot:**

```json
{
  "type": "game_event",
  "id": 81000412,
  "event": "PlayerDoneTurn",
  "payload": { "PlayerID": 63, "NextPlayerID": 0 },
  "snapshot": { "Turn": 81, "Players": [], "Cities": [] }
}
```

**Example:**

```json
{
  "type": "game_event",
  "id": 1000001,
  "event": "PlayerDoTurn",
  "payload": {
    "PlayerID": 0
  }
}
```

**Event ID Format:**

- Formula: `(turn * 1000000) + sequence`, where `turn` is `GC.getGame().getGameTurn()`
- Game turn 123, event 4567: `123004567`
- The sequence starts at 1 each turn
- The sequence is saved with the game and restored on load, so ids keep counting after a reload

**Payload Structure:**

- Properties are defined by event schemas in the DLL ([CvConnectionSchema.cpp](../../civ5-dll/CvGameCoreDLL_Expansion2/CvConnectionSchema.cpp))
- A list in a game hook's arguments, passed as a count followed by the items, becomes one JSON array on the wire. A schema entry with a `*` prefix names the array, and the names after it are the fields of each item. For example, `DealMade` sends `payload.TradedItems` as an array of objects with `FromPlayerID`, `ItemType`, `Data1`, `Data2`, `Data3` and `Duration`; there is no separate count property
- Boolean properties marked with a `!` prefix in the schema are converted from int
- A hook with no schema in the DLL is skipped

**Filtered Events:**

These high-frequency or low-value hooks are never forwarded:

- `GameCoreUpdateBegin`, `GameCoreUpdateEnd`
- `GameCoreTestVictory`
- `PlayerPreAIUnitUpdate`
- `BattleStarted`, `BattleJoined`, `BattleFinished`, `CombatEnded`
- `PlayerEndTurnInitiated`, `PlayerEndTurnCompleted`
- `UnitPrekill`
- `GatherPerTurnReplayStats`
- `TestEvent`
- `TerraformingPlot`
- `GameSave`
- `CityPrepared`
- `UnitGetSpecialExploreTarget`
- `PlayerCityFounded`
- `TeamSetHasTech`
- `BarbariansSpawnedUnit`
- `EspionageResult`
- `PlayerAdoptPolicyBranch`
- `PietyChange`
- `PietyRateChange`

Beyond the blacklist, `INVALIDATE_OBJECT_SYNC` is dropped before the list is checked, and `TileRevealed` is dropped when the unit owner is `-1` or is not a major civ. The DLL grows each base event from 128 KiB up to a 32 MiB conversion pool and caps escaped base JSON at 16 MiB. A failed base is refused and logged there; a Lua broadcast also raises a Lua error. A snapshot has its own limits and may fail without dropping the base.

## Other Messages

### Echo Response

**DLL → Bridge**

The DLL answers any message type it does not recognize with this message. Nothing in the bridge listens for it.

```typescript
{
  "type": "echo_response",
  "original": string,      // The unrecognized type
  "timestamp": number,     // DLL tick count
  "turn": number           // Elapsed game turns
}
```

## Connection Setup (TCP only)

On [loopback TCP](../../docs/developers/bridge-service/connection.md#loopback-tcp) these three messages pair a bridge with the right game before any other traffic. They use the normal delimiter framing. The named pipe has no setup messages. `instance` is the logical name only (`gamepipe.id` in the bridge, `VOX_DEORUM_PIPE_NAME` in the game), with no pipe path.

### Connection Hello

**Bridge → DLL**, the bridge's first message on every TCP connection.

```typescript
{
  "type": "connection_hello",
  "instance": string       // The game the bridge expects, e.g. "game-a"
}
```

### Connection Ready

**DLL → Bridge**, the game's first message when `instance` matches its own name.

```typescript
{
  "type": "connection_ready",
  "instance": string,      // The game's own name, equal to the hello's
  "pauseMutex"?: string    // Effective private external pause mutex, when supplied
}
```

### Connection Refused

**DLL → Bridge**, sent when the names differ. The game closes the connection right after it.

```typescript
{
  "type": "connection_refused",
  "reason": "instance mismatch",
  "instance": string       // The game's own name
}
```

Contract:

| Rule | Game | Bridge |
| --- | --- | --- |
| Deadline | Closes without a reply if no well-formed hello arrives within 5 s. | Fails the attempt if no `connection_ready` arrives within 5 s. |
| What pairs | A hello whose `instance` equals its name. | A `connection_ready` whose `instance` equals its `gamepipe.id` exactly, and whose `pauseMutex` matches if private pausing was requested. |
| Anything else first | Closes without a reply. | Fails the attempt, closes, and retries with the normal backoff. |
| Before pairing | Sends nothing else and accepts no calls. | Reports disconnected; sends return `DLL_DISCONNECTED`. |
| Bytes after the first message in the same read | Kept for normal framing. | Handled as normal messages. |

## Message Batching

Several messages can share one write, and one message can span many writes. They are joined by the delimiter, and the write ends with it:

`{"type":"lua_call","function":"GetUnit","args":[1],"id":"uuid1"}!@#$%^!{"type":"lua_call","function":"GetCity","args":[2],"id":"uuid2"}!@#$%^!`

A message never contains the delimiter text, even when a string in it does, in two cases: every message the bridge sends to the DLL, such as a `lua_execute` script, and every `game_event` from the DLL. The sender writes the leading `!` of every `!@#$%^!` inside a JSON string as `\u0021`, which JSON parsing turns back into `!`. The DLL also escapes raw control bytes in every game event. Other messages from the DLL are sent as before.

## Type Definitions

Full TypeScript type definitions are available in:

- [src/types/lua.ts](../src/types/lua.ts) - Lua operations
- [src/types/external.ts](../src/types/external.ts) - External functions
- [src/types/event.ts](../src/types/event.ts) - Game events and IPC messages
- [src/types/api.ts](../src/types/api.ts) - API responses and error codes
