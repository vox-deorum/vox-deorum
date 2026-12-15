# API Reference

Complete HTTP API reference for the Bridge Service.

## Base URL

Default: `http://127.0.0.1:5000`

Configurable via `config.json` or environment variables (`PORT`, `HOST`).

## Authentication

Currently no authentication is required. CORS is enabled for all origins in development.

**Production Note**: Consider adding authentication middleware before deploying to production.

## Response Format

All endpoints follow a standardized response format defined in [src/types/api.ts](../src/types/api.ts).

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
    "code": string,      // ErrorCode enum value
    "message": string,   // Human-readable message
    "details"?: string   // Optional additional details
  }
}
```

### Failure Status and Details

A handler that returns an envelope answers with HTTP 200, including a failure envelope such as a Lua execution error. Check `success` in the body; a coded failure does not change the status.

An unexpected exception answers with HTTP 500 and `error.code` set to `INTERNAL_ERROR`. The message stays generic (`Internal server error`), and `error.details` carries the thrown text only when `NODE_ENV=development`. Test, production and an unset environment omit the field. Explicitly returned errors keep their own message and details.

## Lua Operations

### Execute Single Function

**POST** `/lua/call`

Execute a registered Lua function and return its result.

**Request Body:**

```typescript
{
  "function": string,  // Function name (must be registered)
  "args": any          // Arguments (any JSON-compatible value, defaults to {})
}
```

**Success Response:**

```typescript
{
  "success": true,
  "result": any  // Function return value
}
```

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/lua/call \
  -H "Content-Type: application/json" \
  -d '{"function": "GetGameTurn", "args": {}}'
```

**Timeout:** 300 seconds

### Execute Batch Functions

**POST** `/lua/batch`

Execute multiple Lua functions in sequence. Optimized for performance - up to 10x faster than individual calls.

**Request Body:**

```typescript
Array<{
  function: string;
  args: any;
}>;
```

**Success Response:**

```typescript
{
  "success": true,  // True whenever per-call responses are returned
  "result": {
    "results": LuaResponse[]  // One response per request, in request order
  }
}
```

Each entry in `result.results` is a full Lua response: `{ "success": true, "result": any }` for a call that worked, or `{ "success": false, "error": { "code": string, "message": string } }` for one that failed. A failed call does not fail the batch.

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/lua/batch \
  -H "Content-Type: application/json" \
  -d '[
    {"function": "GetUnit", "args": {"id": 5}},
    {"function": "GetCity", "args": {"id": 10}}
  ]'
```

**Notes:**

- Results maintain request order, and each call reports its own success or error
- An empty array or a body that is not an array returns `INVALID_ARGUMENTS`
- Recommended batch size: < 50 functions to avoid timeout

### Execute Raw Lua Script

**POST** `/lua/execute`

Execute arbitrary Lua code and return the result.

**Request Body:**

```typescript
{
  "script": string  // Non-empty Lua code to execute
}
```

**Success Response:**

```typescript
{
  "success": true,
  "result": any  // Script return value
}
```

A missing, empty, or non-string `script` returns HTTP 200 with `success: false` and `error.code: "INVALID_SCRIPT"`. For example, `{"script": 42}` is rejected before any script is logged or sent to the game.

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/lua/execute \
  -H "Content-Type: application/json" \
  -d '{"script": "return Game.GetGameTurn() * 2"}'
```

**Security Note:** Validate and sanitize scripts in production environments.

### List Registered Functions

**GET** `/lua/functions`

Get all currently registered Lua functions.

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "functions": string[]  // Registered function names
  }
}
```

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
  "name": string,          // Function name (used in Lua)
  "url": string,           // HTTP endpoint URL
  "async": boolean,        // true: callback-based, false: blocking
  "timeout"?: number,      // Request timeout in ms (default: 5000)
  "description"?: string   // Optional description
}
```

**Success Response:**

```typescript
{
  "success": true
}
```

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

**Notes:**

- Registered functions persist until explicitly unregistered or DLL disconnects
- Functions are automatically re-registered after DLL reconnection
- The URL scheme must be `http` or `https`. Any other scheme, such as `file:///example`, is rejected with `INVALID_ARGUMENTS` before anything is stored or the DLL is notified

### Unregister External Function

**DELETE** `/external/register/:name`

Remove a registered external function.

**Path Parameters:**

- `name` (string): The function name to unregister

**Success Response:**

```typescript
{
  "success": true
}
```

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
      "name": string,
      "url": string,
      "async": boolean,
      "timeout": number,        // Milliseconds
      "description"?: string,
      "registeredAt": string    // ISO 8601 UTC timestamp
    }>
  }
}
```

**Example:**

An empty registry answers:

```json
{
  "success": true,
  "result": {
    "functions": []
  }
}
```

```bash
curl http://127.0.0.1:5000/external/functions
```

## Game Control

### Pause Game (Manual)

**POST** `/external/pause`

Manually pause the game. Prevents auto-resume until manually resumed.

**Request Body:** `{}` (empty object)

**Success Response:**

```typescript
{
  "success": true  // No result payload
}
```

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/external/pause \
  -H "Content-Type: application/json" \
  -d '{}'
```

**Notes:**

- Returns `INTERNAL_ERROR` when the pause mutex is unavailable (for example, the `windows-mutex-prebuilt` package is not installed)

### Resume Game (Manual)

**POST** `/external/resume`

Resume a manually paused game.

**Request Body:** `{}` (empty object)

**Success Response:**

```typescript
{
  "success": true  // No result payload
}
```

### Register Player for Auto-Pause

**POST** `/external/pause-player/:id`

Automatically pause the game when a specific player's turn begins.

**Path Parameters:**

- `id` (number): Player ID (0-based index, valid range: 0-63)

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "pausedPlayers": number[]  // Updated list of paused player IDs
  }
}
```

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/external/pause-player/0 \
  -H "Content-Type: application/json" \
  -d '{}'
```

**Notes:**

- Game auto-pauses when registered player's turn starts (PlayerDoTurn event)
- Game auto-resumes when registered player's turn ends
- Multiple players can be registered simultaneously
- Auto-pause is synced with the DLL
- An out-of-range `id` returns `INVALID_ARGUMENTS`; a failed DLL sync returns `DLL_DISCONNECTED`

### Unregister Player from Auto-Pause

**DELETE** `/external/pause-player/:id`

Remove a player from auto-pause list.

**Path Parameters:**

- `id` (number): Player ID to unregister (valid range: 0-63)

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "pausedPlayers": number[]  // Updated list
  }
}
```

**Notes:**

- An out-of-range `id` returns `INVALID_ARGUMENTS`; a failed DLL sync returns `DLL_DISCONNECTED`

### Get Paused Players

**GET** `/external/paused-players`

Get the list of players registered for auto-pause and current game pause state.

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "pausedPlayers": number[],
    "isGamePaused": boolean
  }
}
```

### Clear All Paused Players

**DELETE** `/external/paused-players`

Remove all players from auto-pause list.

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "pausedPlayers": []
  }
}
```

### Set Production Mode

**POST** `/external/production-mode`

Enable or disable production mode, which turns on the DLL's AI turn cooldown.

**Request Body:**

```typescript
{
  "enabled": boolean  // Truthy values enable production mode
}
```

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "productionMode": boolean  // Mode after the update
  }
}
```

**Notes:**

- Production mode is re-synced with the DLL on reconnection

## Event Streaming

### Subscribe to Events (SSE)

**GET** `/events`

Establish a Server-Sent Events connection to receive real-time game events.

**Headers Required:**

- `Accept: text/event-stream`

**Response Format:**

```
event: <event-type>
data: <json-payload>

```

**Event Data Structure:**

```typescript
{
  "id": number,      // Event ID: (turn * 1000000) + sequence
  "type": string,    // Event type
  "payload": object  // Event-specific data
}
```

**Example (JavaScript):**

```javascript
const events = new EventSource("http://127.0.0.1:5000/events");

events.onmessage = (e) => {
  const event = JSON.parse(e.data);
  console.log(`Event ${event.id}: ${event.type}`);
};

events.onerror = () => {
  console.error("SSE connection error");
};
```

**Notes:**

- Keep-alive messages sent every 5 seconds
- Connection automatically reconnects on network issues
- Events are batched (50ms timeout or 100 events max) before delivery
- See [protocol.md](protocol.md) for complete event list and formats

## Health & Monitoring

### Health Check

**GET** `/health`

Check if the service is running and connected to the DLL.

**Success Response:**

```typescript
{
  "success": true,
  "dll_connected": boolean,
  "uptime": number,     // Seconds since service started
  "version": string
}
```

**Example:**

```bash
curl http://127.0.0.1:5000/health
```

### Graceful Shutdown

**POST** `/shutdown`

Request a graceful local shutdown. Intended for localhost-only orchestration.

**Success Response:**

```typescript
{
  "success": true,
  "message": "Shutdown initiated"
}
```

**Example:**

```bash
curl -X POST http://127.0.0.1:5000/shutdown
```

### Service Statistics

**GET** `/stats`

Get detailed service statistics including connection info, function counts, event pipe, and memory usage.

**Success Response:**

```typescript
{
  "success": true,
  "result": {
    "uptime": number,              // Seconds since service started
    "dll": {
      "connected": boolean,
      "pendingRequests": number,
      "reconnectAttempts": number
    },
    "lua": {
      "registeredFunctions": number
    },
    "external": {
      "registeredFunctions": number,
      "functionNames": string[]
    },
    "eventPipe": {
      "enabled": boolean,
      "clients": number,
      "pipeName": string
    },
    "memory": {
      "used": number,             // Heap used in MB
      "total": number             // Heap total in MB
    },
    "sse": {
      "activeClients": number,
      "eventPipeStats": {
        "enabled": boolean,
        "clients": number,
        "pipeName": string
      }
    }
  }
}
```

**Example:**

```bash
curl http://127.0.0.1:5000/stats
```

## Error Codes

All errors include a `code` field from the `ErrorCode` enum. See [error-handling.md](../../docs/developers/bridge-service/error-handling.md) for complete error documentation.

Common error codes:

- `DLL_DISCONNECTED` - Bridge lost connection to game DLL
- `CALL_TIMEOUT` - Function execution exceeded timeout
- `INVALID_FUNCTION` - Function not registered
- `INVALID_ARGUMENTS` - Invalid request, including a registration URL that is not HTTP or HTTPS
- `LUA_EXECUTION_ERROR` - Lua script failed to execute
- `NETWORK_ERROR` - External callback answered with a non-2xx status or could not be reached
- `CALL_FAILED` - Error code an external callback reports inside its own 2xx response

## Rate Limiting

Currently no rate limiting is implemented. Consider adding rate limiting middleware for production deployments.

## CORS

Cross-Origin Resource Sharing (CORS) is enabled for all origins in development. Configure appropriately for production.
