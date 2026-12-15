# Communication Protocol

This page follows each message flow end to end across an external service, the bridge and the DLL. The HTTP shapes are owned by [api-reference.md](api-reference.md) and the JSON messages on the pipes by [message-types.md](message-types.md).

The bridge is the only client of the game's named pipe, and it serves HTTP routes and two event streams. The pipe name, framing and batching live in [connection.md](../../docs/developers/bridge-service/connection.md).

## Protocol Flows

Calls run both ways through the bridge, and game events and pause control run alongside them.

### Lua Call

The external service asks the bridge to run Lua in the game. The bridge forwards the call on the pipe and returns the DLL's answer as the HTTP reply.

#### Single Function Call

```mermaid
sequenceDiagram
    participant E as External service
    participant B as Bridge
    participant D as DLL
    E->>B: POST /lua/call
    B->>D: lua_call
    Note over D: runs the function
    D-->>B: lua_response
    B-->>E: HTTP 200, result
```

- The bridge assigns the message id and settles the HTTP reply when the matching `lua_response` arrives. A call the game never answers ends as `CALL_TIMEOUT` ([error-handling.md](../../docs/developers/bridge-service/error-handling.md)).
- An unknown function answers `INVALID_FUNCTION`, and a Lua error answers `LUA_EXECUTION_ERROR`. Either one still sends HTTP 200 with `success: false` ([api-reference.md](api-reference.md#response-format)).
- A request without `function` answers `INVALID_ARGUMENTS`.
- The request body is in [api-reference.md](api-reference.md#execute-single-function), and the `lua_call` message is in [message-types.md](message-types.md#lua-operations).

#### Batch Function Calls

```mermaid
sequenceDiagram
    participant E as External service
    participant B as Bridge
    participant D as DLL
    E->>B: POST /lua/batch
    B->>D: lua_call, lua_call (one write)
    Note over D: runs each call
    D-->>B: lua_response per call
    B-->>E: HTTP 200, result.results
```

- The calls go out together in one pipe write, and the reply holds one envelope per call in request order, under `result.results` ([api-reference.md](api-reference.md)).
- A body that is empty or not an array answers `INVALID_ARGUMENTS`.

#### Raw Lua Script

```mermaid
sequenceDiagram
    participant E as External service
    participant B as Bridge
    participant D as DLL
    E->>B: POST /lua/execute
    B->>D: lua_execute
    Note over D: evaluates the script
    D-->>B: lua_response
    B-->>E: HTTP 200, result
```

A missing or non-string `script` answers `INVALID_SCRIPT`.

### External Function

Game Lua calls an HTTP endpoint through the bridge. The external service registers the function first.

#### Registration

```mermaid
sequenceDiagram
    participant E as External service
    participant B as Bridge
    participant D as DLL
    E->>B: POST /external/register
    B->>B: validates the registration
    B->>D: external_register (no reply)
    B->>B: stores the registration
    B-->>E: HTTP 200, send result
```

- The reply is the result of notifying the DLL: `success` when the DLL is connected, a `DLL_DISCONNECTED` envelope when it is not. The bridge keeps the registration either way and replays it when the DLL reconnects.
- A name that already exists, a URL that is not HTTP or HTTPS, or a missing `async` answers `INVALID_ARGUMENTS` before the DLL is contacted.
- The DLL registers the name for `Game.CallExternal(name, args)`.

#### Invocation

```mermaid
sequenceDiagram
    participant G as Game Lua
    participant D as DLL
    participant B as Bridge
    participant E as External service
    G->>D: Game.CallExternal(name, args)
    D->>B: external_call
    B->>E: POST registered url
    E-->>B: 2xx body
    B->>D: external_response
    D-->>G: result, or an error code
```

- Sync (`async: false`): Lua waits at most 1 second for the answer and then receives `CALL_TIMEOUT`, even when the registration allows a longer timeout. Async (`async: true`): Lua continues and the callback runs when the answer arrives.
- A non-2xx answer or an unreachable endpoint becomes `NETWORK_ERROR`, with no retry. A 2xx body reaches Lua unchanged, including an application error such as `CALL_FAILED`. The registration stays in place.
- The registration fields and the callback request are in [api-reference.md](api-reference.md).

### Game Events

The game pushes events through the DLL. The bridge renames the DLL's `event` field to `type` and fans the event out.

```mermaid
sequenceDiagram
    participant G as Game Lua
    participant D as DLL
    participant B as Bridge
    participant S as SSE clients
    participant P as Event pipe
    G->>D: event hook, or Game.BroadcastEvent(name, payload, generateId)
    D->>B: game_event
    B->>B: renames event to type
    B-->>S: message
    B-->>P: event JSON
```

- A forwarded game hook always carries a numeric `id` and a `payload`, and a Lua post-processor may add `extraPayload` and `visibility`. A `Game.BroadcastEvent` event carries `id` only when `generateId` is truthy and `payload` only when the second argument is a table. Such an event skips the schema and the blacklist.
- The DLL drops blacklisted events and events whose JSON overflows its buffer. The raw message shape, the event id format and the blacklist are in [message-types.md](message-types.md#game-event); the consumer-side fields are in [event-pipe.md](event-pipe.md).
- The bridge adds a `dll_status` event (`payload.connected`, no `id`) when the DLL connects or disconnects. It batches events for 50 ms or until 100 events are queued, and flushes `dll_status` at once.

### Pausing

An external service can hold a player's turn so that an agent can decide for it.

```mermaid
sequenceDiagram
    participant E as External service
    participant B as Bridge
    participant D as DLL
    participant G as Game
    E->>B: POST /external/pause-player/3
    B->>D: pause_player
    D->>D: adds the id to the paused set
    B-->>E: HTTP 200, result.pausedPlayers
    G->>D: update() calls ShouldPauseGameCore()
    D-->>G: true while a paused player is turn-active
    Note over G: turn advancement and automoves wait, the UI keeps running
```

- The bridge keeps the paused set and forwards each change. The DLL holds the turn while any alive, turn-active major civ is in it ([civ5-dll/connection.md](../../docs/developers/civ5-dll/connection.md#flow-control-and-game-pacing)).
- `DELETE /external/pause-player/:id` or a pipe drop lifts that player's hold, so the turn continues unless another paused player or a manual pause still holds it. A manual pause (`POST /external/pause`) holds the `TurnByTurn` Windows mutex instead and is independent of the set; it lasts until `POST /external/resume`.
- Lua calls are still answered while the turn is held, because `update()` drains messages before the pause check.

### Related Pages

- [api-reference.md](api-reference.md#response-format): the response envelope and the routes that return it.
- [message-types.md](message-types.md): every JSON message on the pipe.
- [event-pipe.md](event-pipe.md): the event-pipe wire format and a client.
- [error-handling.md](../../docs/developers/bridge-service/error-handling.md): error codes, timeouts and what each one means.
- [connection.md](../../docs/developers/bridge-service/connection.md#reconnection): framing, batching, reconnection and the event pipe.
- [configuration.md](../../docs/developers/bridge-service/configuration.md): settings and fixed values.
- [overview.md](../../docs/developers/bridge-service/overview.md): where the bridge sits and where the code lives.
