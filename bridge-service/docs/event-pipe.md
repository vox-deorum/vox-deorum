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
| Batching | Events are flushed after 50 ms or at 100 events. A `dll_status` or `NewspaperRequest` event flushes the batch immediately. An event with `snapshot` or `snapshotError` first flushes the events before it, then goes out alone at once. One write can carry several events, and one event can span many reads. |

A client buffers incoming bytes and splits on the delimiter, exactly as the bridge does for the DLL. A raw socket (`net.createConnection` on the pipe path) works too, with the same buffering.

## Delivery

| Situation | What a client sees |
| --- | --- |
| Connected and reading | Every event, whole and in the order the DLL produced it. |
| Connected but reading slowly | The same. Unsent bytes wait in that client's socket buffer, so the bridge's memory grows with the backlog, and other clients are not held up. |
| Disconnects | Bytes still queued for that socket are dropped, including part of an event. A new connection starts with the `connected` welcome and then the next event the bridge flushes. Nothing is replayed. |
| A string contains `!@#$%^!` | In every event, including ID-less broadcasts, the bridge writes the leading `!` as `\u0021`, so the delimiter never appears inside the event and JSON parsing restores the text. |

SSE clients get the same order, whole events and slow-reader and disconnect behavior, with the SSE `connected` event as their welcome. The delimiter row is for the pipe only: SSE sends each event as its own SSE message, so its JSON data can hold `!@#$%^!` as written. The bridge's connection page covers [where events can go missing](../../docs/developers/bridge-service/connection.md#when-an-event-never-arrives) before they reach the bridge.

## Event Format

Each event is a JSON object, and its fields depend on the source:

| Source | `id` | `payload` | Other fields |
| --- | --- | --- | --- |
| Forwarded game hook | number, always | object, always | `extraPayload` and `visibility` when a Lua post-processor sets them; `snapshot` or `snapshotError` when MCP registered a [capture](../../docs/developers/mcp-server/knowledge/events.md#capturing-state-with-an-event) for the hook |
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
  snapshot?: unknown; // Capture result, possibly several megabytes
  snapshotError?: { code: "CAPTURE_FAILED" | "SNAPSHOT_TOO_LARGE"; message: string };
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

A client connects with `node-ipc` in raw buffer mode and parses each complete message. A pipe read can end in the middle of a message, so the client keeps the unfinished message for the next read. A base event or snapshot can be many megabytes, so the client keeps the unfinished message as pieces, scans only new text for the delimiter, and joins the pieces once. It clears them on every connect and disconnect, so a partial message left by a dropped connection cannot swallow the next connection's first message.

A read can also end inside a multibyte UTF-8 character, such as the `é` in a city name. With `encoding = "utf8"`, `node-ipc` decodes the socket as a stream and holds such a byte back until the rest arrives. The snippet still decodes through a streaming `StringDecoder`, as the bridge's own pipe reader in `src/services/dll-connector.ts` does, so it stays correct if `node-ipc` ever hands over raw bytes.

```javascript
import { StringDecoder } from "node:string_decoder";
import ipc from "node-ipc";

const pipeName = "vox-deorum-events"; // Must match eventpipe.name
const delimiter = "!@#$%^!";

ipc.config.rawBuffer = true;
ipc.config.encoding = "utf8";
ipc.config.silent = true;

let decoder = new StringDecoder("utf8");
let parts = []; // Pieces of the unfinished message
let tail = "";  // Last few characters, which may begin a delimiter

// Drop any unfinished message and partial character from the previous connection
function reset() {
  decoder = new StringDecoder("utf8");
  parts = [];
  tail = "";
}

ipc.connectTo(pipeName, () => {
  const pipe = ipc.of[pipeName];
  pipe.on("connect", reset);
  pipe.on("disconnect", reset);
  pipe.on("data", (data) => {
    const input = tail + decoder.write(data);
    let start = 0;
    let end;
    while ((end = input.indexOf(delimiter, start)) !== -1) {
      parts.push(input.slice(start, end));
      const message = parts.join("");
      parts = [];
      start = end + delimiter.length;
      if (!message.trim()) continue;
      const event = JSON.parse(message);
      console.log(event.type, event.payload);
    }
    const keep = Math.max(start, input.length - delimiter.length + 1);
    parts.push(input.slice(start, keep));
    tail = input.slice(keep);
  });
});
```

`node-ipc` reconnects by itself after a drop, and the first message on each connection is the `connected` welcome.

[examples/event-pipe-client.js](../examples/event-pipe-client.js) is a fuller client with statistics and shutdown handling. It is an ES module with the same imports as the snippet above. Run it from `bridge-service/` with `node examples/event-pipe-client.js` while the bridge has the pipe enabled.

## Monitoring

`GET /stats` reports the pipe inside the response envelope at `result.eventPipe`:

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
