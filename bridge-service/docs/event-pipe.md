# Event Pipe

The event pipe broadcasts game events from the bridge to local processes over a named pipe on Windows. It is the alternative to SSE for a client that reads events without an HTTP connection.

## Settings

The pipe is controlled by `eventpipe.enabled` and `eventpipe.name`, or by `EVENTPIPE_ENABLED` and `EVENTPIPE_NAME`. The built-in default is off, but the committed `bridge-service/config.json` sets `"enabled": true`, so a normal run from that folder has the pipe on; the MCP server prefers it over SSE ([bridge.md](../../docs/developers/mcp-server/bridge.md#consuming-the-event-stream)). `EVENTPIPE_ENABLED` overrides the file, and only the exact string `true` enables the pipe: any other value, such as `1`, disables it. [configuration.md](../../docs/developers/bridge-service/configuration.md) owns the settings.

## Transport

| Property | Value |
| --- | --- |
| Pipe path | `\\.\pipe\tmp-app.{name}`, for example `\\.\pipe\tmp-app.vox-deorum-events`. `node-ipc` adds the `tmp-app.` prefix to the configured name. |
| Mode | Named pipe using `node-ipc` in raw buffer mode. |
| Delimiter | `!@#$%^!`, the same as the DLL pipe. |
| Direction | Outbound only. The bridge is the server and accepts several clients. |
| Batching | Events are flushed every 50 ms or at 100 events. `dll_status` events are flushed at once. One write can carry several events. |

A client buffers incoming bytes and splits on the delimiter, exactly as the bridge does for the DLL. A raw socket (`net.createConnection` on the pipe path) works too, with the same buffering.

## Event Format

Each event is a JSON object, and its fields depend on the source:

| Source | `id` | `payload` | Other fields |
| --- | --- | --- | --- |
| Forwarded game hook | number, always | object, always | `extraPayload` and `visibility` when a Lua post-processor sets them |
| Custom `Game.BroadcastEvent` event | only when `generateId` is truthy | only when the second argument is a table | none |
| `dll_status` | absent | `{ "connected": boolean }` | none |
| `connected`, `disconnecting` | absent | absent | `timestamp` and `message` |

Every event carries a `type`. For a game event it is the DLL's `event` name, which the bridge renames on the way out, so pipe events differ from the raw `game_event` message described in [message-types.md](message-types.md#game-event). A client must not assume `id` or `payload` exists.

### Game Events

```typescript
{
  type: string; // Event type, for example "PlayerDoTurn"
  id?: number;
  payload?: object;
  extraPayload?: object;
  visibility?: number[];
}
```

### DLL Status

Sent when the DLL connects or disconnects:

```json
{
  "type": "dll_status",
  "payload": { "connected": true }
}
```

### Connection Events

The pipe server sends `connected` to a client as it joins, addressed to that client alone, and `disconnecting` to every client as it shuts down:

```json
{
  "type": "connected",
  "timestamp": "2025-09-30T15:30:00.000Z",
  "message": "Connected to event pipe"
}
```

```json
{
  "type": "disconnecting",
  "timestamp": "2025-09-30T15:30:00.000Z",
  "message": "Server shutting down"
}
```

## Client Example

A client connects with `node-ipc` in raw buffer mode, buffers incoming bytes and parses each complete message:

```javascript
import ipc from "node-ipc";

const pipeName = "vox-deorum-events"; // Must match eventpipe.name

ipc.config.rawBuffer = true;
ipc.config.encoding = "utf8";
ipc.config.silent = true;

let buffer = "";

ipc.connectTo(pipeName, () => {
  ipc.of[pipeName].on("data", (data) => {
    buffer += data.toString();
    const messages = buffer.split("!@#$%^!");
    buffer = messages.pop() || "";

    for (const message of messages) {
      if (!message.trim()) continue;
      const event = JSON.parse(message.trim());
      console.log(event.type, event.payload);
    }
  });
});
```

[examples/event-pipe-client.js](../examples/event-pipe-client.js) is a fuller client with statistics and shutdown handling. It still uses CommonJS and does not run under this package's `"type": "module"` until it is converted.

## Monitoring

`GET /stats` reports the pipe inside the response envelope at `result.eventPipe`, with a copy at `result.sse.eventPipeStats`:

```bash
curl http://127.0.0.1:5000/stats
```

```json
{
  "success": true,
  "result": {
    "eventPipe": {
      "enabled": true,
      "clients": 3,
      "pipeName": "vox-deorum-events"
    }
  }
}
```
