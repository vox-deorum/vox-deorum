# API Reference

Complete HTTP API reference for the Bridge Service.

## Base URL

Default: `http://127.0.0.1:5000`

Configurable via `config.json` or environment variables (`PORT`, `HOST`).

## Response Format

JSON endpoints answer with the envelope defined in [src/types/api.ts](../src/types/api.ts). `POST /shutdown` is the one exception; it answers HTTP 202 with its own acknowledgement ([Graceful Shutdown](#graceful-shutdown)).

### Success Response

```typescript
{
  "success": true,
  "result": any  // Varies by endpoint
}
```

### Error Response

```typescript
{
  "success": false,
  "error": {
    "code": string,      // An ErrorCode value
    "message": string,   // Human-readable message
    "details"?: string   // Optional additional details
  }
}
```

Codes come from the `ErrorCode` enum, including the ones the DLL puts on a `lua_response`.

### Lua Responses

`POST /lua/call`, `POST /lua/execute` and each entry of `POST /lua/batch` return the DLL's `lua_response` message as it arrived, so a reply from the game also carries `type: "lua_response"` and the request `id`:

```json
{ "type": "lua_response", "id": "123e4567-e89b-12d3-a456-426614174000", "success": true, "result": 42 }
```

A failure the bridge creates itself, such as `DLL_DISCONNECTED` or `CALL_TIMEOUT`, is a plain envelope without `type` or `id`. Read `success`, `result` and `error` and ignore the other fields. `result` is the function's single return value, an array when it returns several values, and absent when it returns none.

### Failure Status and Details

A handler that returns an envelope answers with HTTP 200, including a failure envelope such as a Lua execution error. Check `success` in the body; a coded failure does not change the status.

An unexpected exception answers with HTTP 500 and `error.code` set to `INTERNAL_ERROR`. The message stays generic (`Internal server error`), and `error.details` carries the thrown text only when `NODE_ENV=development`. Test, production and an unset environment omit the field. Explicitly returned errors keep their own message and details.

## Service Endpoints

### Discover the Service

**GET** `/`

Answers the standard envelope with the discovery fields under `result`:

```typescript
{
  "success": true,
  "result": {
    "service": string, "version": string, "status": "running" | "stopped",
    "endpoints": object,     // Map of the service routes
    "documentation": string
  }
}
```

`endpoints` lists the health, shutdown, stats, Lua, external-register and events routes. It leaves out the pause routes.

### Health Check

**GET** `/health`

Check whether the service is running and connected to the DLL. The health object sits under `result`:

```typescript
{
  "success": true,
  "result": {
    "success": boolean,       // Service running and DLL connected
    "dll_connected": boolean,
    "uptime": number,         // Seconds
    "version"?: string        // Only when started through npm
  }
}
```

**Example:**

```bash
curl http://127.0.0.1:5000/health
```

The outer `success` reports that the route answered. The inner `success` is true only when the service is running and the DLL is connected. `version` comes from `npm_package_version`, so starting the service outside an npm script, such as with `node dist/index.js`, omits it.

### Service Statistics

**GET** `/stats`

Get detailed service statistics including connection info, function counts, event pipe, and memory usage.

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "uptime": number,                  // Seconds since service started
    "dll": { "connected": boolean, "pendingRequests": number, "reconnectAttempts": number },
    "lua": { "registeredFunctions": number },
    "external": { "registeredFunctions": number, "functionNames": string[] },
    "eventPipe": { "enabled": boolean, "clients": number, "pipeName": string },
    "memory": { "used": number, "total": number },  // Heap used and total in MB
    "sse": { "activeClients": number }
  }
}
```

**Example:**

```bash
curl http://127.0.0.1:5000/stats
```

While an isolated TCP game is paired, `dll` also includes `instance` (the accepted instance name), `remotePort` (the socket's actual remote port) and `pauseMutex` (the private mutex confirmed by the game). These fields disappear on disconnect. Compare them and `eventPipe.pipeName` with the isolated launch's discovery file.

### Graceful Shutdown

**POST** `/shutdown`

Request a graceful local shutdown. Intended for localhost-only orchestration.

Answers HTTP 202 with a short acknowledgement:

```typescript
{ "success": true, "message": "Shutdown initiated" }
```

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/shutdown
```

## Lua Operations

### Request Size Limits

The DLL reads each request into a 512 KiB JSON pool, which holds its values and a copy of its text, and follows at most 32 levels of nesting, counting the message itself. A request over either limit, such as one with a 1 MB argument, runs nothing and is answered at once with `success: false` and `SERIALIZATION_ERROR`. This applies to all three routes below. In a batch, only that entry fails.

The arguments of `/lua/call` and `/lua/batch` must also fit the [Lua stack](../../docs/developers/civ5-dll/connection.md#lua-stack-room), which holds about 8,000 separate arguments, fewer when nested values take space. A list counts as one argument, whatever its length. A call that does not fit runs nothing and is answered with `success: false`, `SERIALIZATION_ERROR` and a message about its arguments. In a batch, only that entry fails.

A much larger request meets other limits first. The bridge refuses a body over 10 MB with HTTP 500 `INTERNAL_ERROR`. The DLL can discard a message over about 10 MB before reading it, so that request ends in `CALL_TIMEOUT`.

### Result Size Limit

The DLL builds each reply from the game in a second 512 KiB JSON pool. The pool holds every value plus the reply's own fields, so a list of about 16,000 numbers fills it. String values and string keys are referenced without a copy, so their length does not count. A result that does not fit is discarded and answered with `success: false`, `RESULT_TOO_LARGE` and no `result`, still with HTTP 200. This applies to all three routes below. In a batch, only that entry fails.

Unlike a request that cannot be read, this code means the Lua already ran. Retrying may repeat its side effects: a script that adds gold and then returns a huge list adds the gold again. Ask for less instead, for example one page of the list at a time, without repeating the change.

### Execute Single Function

**POST** `/lua/call`

Execute a registered Lua function and return its result.

**Request Body:**

```typescript
{
  "function": string,  // Registered function name
  "args"?: any[]       // Positional arguments, in order
}
```

`args` is a list of positional arguments: each entry becomes one Lua argument. To pass one object, wrap it: `"args": [{"playerId": 0}]`. Leave `args` out for a call with no arguments. The DLL reads only an array, so a bare object such as `"args": {"playerId": 0}` reaches Lua as zero arguments; the bridge forwards the value unchecked (and defaults a missing `args` to `{}`, which also means zero arguments).

A missing or empty `function` answers `INVALID_ARGUMENTS`.

**Success Response:**

```typescript
{ "type": "lua_response", "id": string, "success": true, "result": any }  // Function return value
```

See [Lua Responses](#lua-responses) for the fields and for bridge-created failures.

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/lua/call \
  -H "Content-Type: application/json" \
  -d '{"function": "GetPlayerSummary", "args": [{"playerId": 0}]}'
```

**Timeout:** 600 seconds

### Execute Batch Functions

**POST** `/lua/batch`

Execute multiple Lua functions. The calls are sent together in one pipe write and answered in request order.

**Request Body:** `Array<{ "function": string, "args"?: any[] }>`, with `args` positional as in [Execute Single Function](#execute-single-function).

**Success Response:**

```typescript
{
  "success": true,  // True whenever per-call responses are returned
  "result": {
    "results": [   // One response per request, in request order
      { "type": "lua_response", "id": string, "success": true, "result": any },
      { "type": "lua_response", "id": string, "success": false, "error": { "code": string, "message": string } }
    ]
  }
}
```

Each entry is a [Lua response](#lua-responses); one the bridge settled itself, such as a `CALL_TIMEOUT`, has no `type` or `id`.

A failed call does not fail the batch. Each entry reports its own success or error. An empty array or a body that is not an array returns `INVALID_ARGUMENTS`, and each call has its own 600-second timeout.

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/lua/batch \
  -H "Content-Type: application/json" \
  -d '[
    {"function": "GetUnit", "args": [5]},
    {"function": "GetCity", "args": [10]}
  ]'
```

### Execute Raw Lua Script

**POST** `/lua/execute`

Execute arbitrary Lua code and return the result.

**Request Body:** `{ "script": string, "target"?: "gameplay" | "client" }` (non-empty Lua code)

`target` picks the Lua context: `gameplay` when omitted, or `client`.

**Success Response:** `{ "type": "lua_response", "id": string, "success": true, "result": any }` (script return value; see [Lua Responses](#lua-responses))

A missing, empty, or non-string `script` returns HTTP 200 with `success: false` and `error.code: "INVALID_SCRIPT"`. For example, `{"script": 42}` is rejected before any script is logged or sent to the game. A `target` other than `gameplay` or `client`, including an explicit null or a non-string value, returns `error.code: "INVALID_TARGET"` before dispatch.

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/lua/execute \
  -H "Content-Type: application/json" \
  -d '{"script": "return Game.GetGameTurn() * 2"}'
```

### List Registered Functions

**GET** `/lua/functions`

Get all currently registered Lua functions.

**Success Response:** `{ "success": true, "result": { "functions": string[] } }`

For example, `["GetGameTurn"]` when the game has registered one function, and `[]` when it has registered none.

**Example:**

```bash
curl http://127.0.0.1:5000/lua/functions
```

## External Functions

### Register External Function

**POST** `/external/register`

Register an HTTP endpoint as a Lua-callable function.

**Request Body:**

```typescript
{
  "name": string,          // Identifier: letters, digits, underscores; no leading digit
  "url": string,           // HTTP or HTTPS endpoint
  "async": boolean,        // Required registration flag
  "timeout"?: number,      // Milliseconds (default: 5000)
  "description"?: string
}
```

Validation runs before anything is stored or the DLL is notified. `name` must match `^[a-zA-Z_][a-zA-Z0-9_]*$` and must not already be registered; `url` must parse and use `http:` or `https:` (for example, `file:///example` is rejected); `async` is required and must be a boolean; `timeout`, when given, must be a positive integer. Any failure answers `INVALID_ARGUMENTS`.

The reply is the result of the notify write. It is `{ "success": true }` when the registration is written to the DLL pipe, and `DLL_DISCONNECTED` while the game is down; the bridge still keeps the registration and replays it when the DLL reconnects.

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/external/register \
  -H "Content-Type: application/json" \
  -d '{
    "name": "AnalyzeThreat",
    "url": "http://127.0.0.1:4000/analyze",
    "async": true,
    "timeout": 10000,
    "description": "AI-powered threat analysis"
  }'
```

The bridge keeps each registration until `DELETE /external/register/:name` or a restart, and replays it to the DLL after a reconnect.

#### Callback Request

When game Lua calls a registered function, the bridge sends `POST <url>` with `{ "args"?: any, "id": string }`, where `id` is a new UUID. It sets `Content-Type: application/json` and `User-Agent: VoxDeorum-BridgeService/1.0`, and waits up to the registered timeout.

`args` depends on how many arguments Lua passed: none leaves `args` out, one sends that value as is (`Game.CallExternal("AnalyzeThreat", {unitId = 5})` sends `{"unitId": 5}`), and several send an array.

Answer with the standard envelope: `{ "success": true, "result": ... }` or `{ "success": false, "error": { "code": ..., "message": ... } }`. Do not put `type` or `id` at the top level of the body; the bridge copies the body's fields over its own message, so they would replace the call's. A non-2xx status or an unreachable endpoint becomes `NETWORK_ERROR`, and a timeout becomes `CALL_TIMEOUT`.

Lua receives two values, a result and an error code, as the return values of a synchronous `Game.CallExternal` or as the arguments of an async call's callback. Nothing else from the body reaches Lua:

| Callback answer | Lua receives |
| --- | --- |
| `{"success": true, "result": {"threat": 3}}` | `{threat = 3}`, `nil` |
| `{"success": true}` | `nil`, `nil` |
| `{"success": false, "error": {"code": "CALL_FAILED", "message": "Busy"}}` | `nil`, `"CALL_FAILED"` (the message does not reach Lua) |
| a successful answer the DLL cannot read, for example one too large or nested too deeply | `nil`, `"SERIALIZATION_ERROR"` |

The DLL builds each request and parses each answer in a [512 KiB JSON pool](../../docs/developers/civ5-dll/connection.md#external-call-size). It cannot read an answer too large for the pool or nested more than 32 levels. Lua then receives `nil` and `"SERIALIZATION_ERROR"`, or the answer's own `error.code` if it reported a failure. An answer over about 10 MB can be discarded before it is read, so a synchronous call returns `CALL_TIMEOUT` and an async callback never runs. Arguments that do not fit the request are not sent, and Lua receives `nil`, `"SERIALIZATION_ERROR"`. At least 15,000 values fit.

The result must also fit the [Lua stack](../../docs/developers/civ5-dll/connection.md#lua-stack-room). A synchronous call that passed thousands of separate arguments can receive `nil`, `"SERIALIZATION_ERROR"` for a nested result. An async callback still receives it.

The last Lua argument determines the call mode. Both forms work with the same registration, even one with `async: true`:

- `Game.CallExternal("AnalyzeThreat", data)` waits for the result. The DLL stops waiting after 1 second and Lua receives `CALL_TIMEOUT` if the service has not answered, even if the registered timeout is longer.
- `Game.CallExternal("AnalyzeThreat", data, onThreat)` returns without waiting when `onThreat` is a function. Lua receives the two values through `onThreat`, which is excluded from the HTTP arguments.

### Unregister External Function

**DELETE** `/external/register/:name`

Remove a registered external function.

**Path Parameters:**

- `name` (string): The function name to unregister

Answers `{ "success": true, "result": {} }`. An unknown name answers `INVALID_FUNCTION`.

**Example:**

```bash
curl -X DELETE http://127.0.0.1:5000/external/register/AnalyzeThreat
```

### List External Functions

**GET** `/external/functions`

Get all currently registered external functions.

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "functions": Array<{
      "name": string, "url": string, "async": boolean, "timeout": number,  // ms
      "description"?: string, "registeredAt": string  // ISO 8601 UTC
    }>
  }
}
```

**Example:**

An empty registry answers `{ "success": true, "result": { "functions": [] } }`.

```bash
curl http://127.0.0.1:5000/external/functions
```

## Game Control

### Pause Game (Manual)

**POST** `/external/pause`

Pause the game by holding the Windows mutex `TurnByTurn` until `POST /external/resume`. An isolated TCP game uses its confirmed `VOX_DEORUM_PAUSE_MUTEX_NAME` instead. This pause is independent of per-player auto-pause.

**Request Body:** `{}` (empty object)

Answers `{ "success": true }`. Pausing a game that is already paused also succeeds.

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/external/pause \
  -H "Content-Type: application/json" \
  -d '{}'
```

Returns `INTERNAL_ERROR` when the pause mutex is unavailable (for example, the `windows-mutex-prebuilt` package is not installed).

### Resume Game (Manual)

**POST** `/external/resume`

Release the manual pause.

**Request Body:** `{}` (empty object)

Answers `{ "success": true }`. Resuming a game that is not paused also succeeds, and a missing mutex package answers `INTERNAL_ERROR`.

### Register Player for Auto-Pause

**POST** `/external/pause-player/:id`

Add a player to the auto-pause set. The DLL holds turn processing while any alive, turn-active major civilization is in that set.

**Path Parameters:**

- `id` (number): Player ID (0-based index, valid range: 0-63)

**Success Response:** `{ "success": true, "result": { "pausedPlayers": number[] } }` (updated list)

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/external/pause-player/0 \
  -H "Content-Type: application/json" \
  -d '{}'
```

**Notes:**

- No game event drives the pause. The DLL checks the set each time it updates the game. The game-side behavior is described in [civ5-dll connection.md](../../docs/developers/civ5-dll/connection.md#flow-control-and-game-pacing)
- Removing the player clears its entry and lets the turn continue unless another paused player or a manual pause still holds it; losing the DLL connection clears the whole set
- Lua calls are still answered while the turn is held
- Multiple players can be registered simultaneously
- An out-of-range `id` returns `INVALID_ARGUMENTS`; a failed DLL sync returns `DLL_DISCONNECTED`

### Unregister Player from Auto-Pause

**DELETE** `/external/pause-player/:id`

Remove a player from the auto-pause set.

**Path Parameters:**

- `id` (number): Player ID to unregister (valid range: 0-63)

**Success Response:** `{ "success": true, "result": { "pausedPlayers": number[] } }` (updated list)

Removing the player lifts the hold for that player. An out-of-range `id` returns `INVALID_ARGUMENTS`, and a failed DLL sync returns `DLL_DISCONNECTED`.

### Get Paused Players

**GET** `/external/paused-players`

Get the auto-pause player set and the manual pause state.

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "pausedPlayers": number[],
    "isGamePaused": boolean   // Manual pause holds the mutex
  }
}
```

`isGamePaused` reports only the manual pause. The per-player set appears in `pausedPlayers`.

### Clear All Paused Players

**DELETE** `/external/paused-players`

Remove all players from the auto-pause set.

**Success Response:** `{ "success": true, "result": { "pausedPlayers": [] } }`

The route always succeeds. It notifies the DLL only when the set was non-empty.

### Set Production Mode

**POST** `/external/production-mode`

Enable or disable production mode, which allows the DLL to apply a [cooldown between AI turns](message-types.md#set-production-mode).

**Request Body:** `{ "enabled": boolean }` (truthy values enable production mode)

**Success Response:** `{ "success": true, "result": { "productionMode": boolean } }` (mode after the update)

Production mode is re-synced with the DLL on reconnection.

## Event Streaming

### Subscribe to Events (SSE)

**GET** `/events`

Open a Server-Sent Events stream of real-time game events. Any GET request opens the stream; the route does not check request headers.

**Response Format:**

```text
event: message
data: {"id":123456,"type":"PlayerDoTurn","payload":{...}}

event: connected
data: {"clientId":"...","timestamp":"...","message":"Successfully connected to event stream"}

event: ping
data: {"timestamp":"..."}
```

Game events arrive under the event name `message`. The route also sends one `connected` event when a client joins and a `ping` event every 5 seconds.

**Game Event Data:**

Every game event has a `type` field that names the event. The other fields vary by source:

| Variant | `id` | `payload` | `extraPayload` and `visibility` |
| --- | --- | --- | --- |
| Forwarded game hook | Always, a number | Always, an object | Optional, set by a Lua post-processor |
| Custom event from `Game.BroadcastEvent` | Only when `generateId` is truthy | Only when `payload` is a table | Absent |
| `dll_status` | Absent | `{ "connected": boolean }` | Absent |

A forwarded hook's `id` is `turn * 1000000 + sequence`. A client must not assume `id` or `payload` exists.

**Example (JavaScript):**

```javascript
const events = new EventSource("http://127.0.0.1:5000/events");

events.onmessage = (e) => {
  const event = JSON.parse(e.data);
  console.log(event.type, event);
};

events.onerror = () => {
  console.error("SSE connection error");
};
```

**Notes:**

- A `ping` event is sent every 5 seconds
- Game events are batched (50 ms timeout or 100 events max). A `dll_status` or `NewspaperRequest` event flushes the batch immediately.
- The stream sets a 1000 ms retry hint, so a browser `EventSource` reconnects about a second after a drop
- See [message-types.md#game-event](message-types.md#game-event) for the blacklist and payload rules, and the [MCP event schemas](../../docs/developers/mcp-server/schemas/events.md) for event payload definitions

## Security

The bridge has no authentication and no rate limiting. CORS runs in every environment with `origin: true` and credentials enabled, so it accepts any origin that asks. The security posture and its consequences are described in [overview.md#security-posture](../../docs/developers/bridge-service/overview.md#security-posture).

## Error Codes

Every error carries a `code`, usually from the `ErrorCode` enum and sometimes passed through from the DLL ([Error Response](#error-response)). The [error-handling guide](../../docs/developers/bridge-service/error-handling.md) owns the code table and what each code means.
