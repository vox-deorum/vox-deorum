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
  "id": string           // UUID assigned by the bridge
}
```

### Lua Response

**DLL → Bridge**

Answers `lua_call` and `lua_execute`.

```typescript
{
  "type": "lua_response",
  "id": string,          // Matches the request ID
  "success": boolean,
  "result"?: any,        // Returns of the call (on success)
  "error"?: {            // Error details (on failure)
    "code": string,
    "message": string,
    "details"?: string
  }
}
```

The bridge gives each request 600 seconds for its reply and then settles it with `CALL_TIMEOUT`. The bridge always uses this wait, which is set in `bridge-service/src/services/dll-connector.ts`; there is no setting for it.

The DLL returns `INVALID_FUNCTION` when the function is not registered, and `LUA_EXECUTION_ERROR` when the call or script raises an error. A `lua_call` whose argument list cannot be copied also gets `ARGS_SERIALIZATION_FAILED` or `ARGS_ISOLATION_FAILED`, and the bridge passes those two through even though they are not in its `ErrorCode` enum.

Errors use the standard response envelope. [error-handling.md](../../docs/developers/bridge-service/error-handling.md) owns the envelope and the code meanings.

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
  "function": string,        // Function name
  "description"?: string     // The current DLL always sends "Registered from Lua"
}
```

**Example:**

```json
{
  "type": "lua_register",
  "function": "GetCity",
  "description": "Registered from Lua"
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

Tells the DLL that an HTTP endpoint is available as a Lua function.

```typescript
{
  "type": "external_register",
  "name": string,            // Function name used in Lua
  "async": boolean           // true: Lua passes a callback, false: the call blocks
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
  "args"?: any,              // Arguments from Lua, when it passed any
  "async": boolean           // Matches the registration
}
```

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

Answers `external_call`. The bridge spreads the callback's response body into this message, so a body that follows the standard envelope supplies `success` and `result`. A callback that times out or fails returns `CALL_TIMEOUT`, `NETWORK_ERROR` or `INTERNAL_ERROR` ([src/services/external-manager.ts](../src/services/external-manager.ts), `executeExternalCall()`). [api-reference.md](api-reference.md#register-external-function) owns the callback contract.

```typescript
{
  "type": "external_response",
  "id": string,              // Matches the call ID
  "success": boolean,
  "result"?: any,            // Callback body (on success)
  "error"?: {                // Error details (on failure)
    "code": string,
    "message": string,
    "details"?: string
  }
}
```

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

Turns production mode on or off. While it is on, the DLL holds the game for 5 seconds after each AI turn ends.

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
  "visibility"?: number[]          // Player visibility, added by a Lua post-processor
}
```

The bridge renames `event` to `type` before it broadcasts the event to SSE or the event pipe, so subscribers see a different shape; see [event-pipe.md](event-pipe.md).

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

- Properties are defined by event schemas in the DLL
- Arrays are sent as a count property followed by array items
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

Beyond the blacklist, `INVALIDATE_OBJECT_SYNC` is dropped before the list is checked, and `TileRevealed` is dropped when the unit owner is `-1` or is not a major civ. An event whose JSON overflows the DLL's message buffer is refused and logged there.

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

## Message Batching

Several messages can share one write. They are joined by the delimiter, and the write ends with it:

`{"type":"lua_call","function":"GetUnit","args":[1],"id":"uuid1"}!@#$%^!{"type":"lua_call","function":"GetCity","args":[2],"id":"uuid2"}!@#$%^!`

## Type Definitions

Full TypeScript type definitions are available in:

- [src/types/lua.ts](../src/types/lua.ts) - Lua operations
- [src/types/external.ts](../src/types/external.ts) - External functions
- [src/types/event.ts](../src/types/event.ts) - Game events and IPC messages
- [src/types/api.ts](../src/types/api.ts) - API responses and error codes
