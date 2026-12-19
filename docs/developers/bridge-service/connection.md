# bridge-service: DLL Connection

The bridge talks to the game over a Windows named pipe by default, or over loopback TCP for isolated Windows checks and games under Wine on Linux. The **DLL connector** (`bridge-service/src/services/dll-connector.ts`) owns that link: connecting, framing messages, tracking responses, and recovering from disconnects.

The bridge is the **sole client** of the game's pipe or TCP port; the DLL is the server that creates it and waits. This page describes the bridge end and [civ5-dll/connection.md](../civ5-dll/connection.md) describes the DLL end. They share one wire format, so read them together.

```mermaid
flowchart TD
    C["connect<br/>sole client dials the pipe"]
    C -->|connect event| S["connect()<br/>resolves 100 ms later"]
    C -->|no game yet| R["reconnect loop<br/>300 ms first, ×1.5, 5 s cap"]
    R --> C
    S --> F["framing<br/>split bytes on the delimiter"]
    F --> M{"message type"}
    M -->|lua_response| P["pending map<br/>match the id, settle the caller"]
    M -->|anything else| E["re-emitted as an event<br/>named after its type"]
    F -.->|pipe drops| D["drop<br/>settle pending, clear the buffer"]
    D --> R
    R -->|connected| H["rebuild DLL-side state<br/>external manager and pause manager"]
```

| Job | Section |
| --- | --- |
| Dial the pipe and wait for the game | [The pipe](#the-pipe) |
| Dial the game over loopback TCP and check it is the right game | [Loopback TCP](#loopback-tcp) |
| Split the byte stream into JSON messages | [Message framing](#message-framing) |
| Match responses to callers | [Sending and tracking responses](#sending-and-tracking-responses) |
| Recover from a drop on either side | [Reconnection](#reconnection) |
| Shut down without triggering a reconnect | [Graceful shutdown](#graceful-shutdown) |
| Broadcast events on a second pipe | [The event pipe](#the-event-pipe) |

The exact message types that travel over the pipe are listed in [message-types.md](../../../bridge-service/docs/message-types.md).

## The pipe

The bridge dials a Windows named pipe with `node-ipc`, set to raw-buffer mode with UTF-8 encoding. Two independent settings have to name the same value:

| Side | Setting | Default | Full path |
| --- | --- | --- | --- |
| Bridge | `gamepipe.id` in `config.json`, or the `gamepipe_ID` environment variable | `vox-deorum-bridge` | `\\.\pipe\tmp-app.vox-deorum-bridge` |
| Game DLL | `VOX_DEORUM_PIPE_NAME` environment variable | `vox-deorum-bridge` | `\\.\pipe\tmp-app.vox-deorum-bridge` |

`node-ipc` adds the `tmp-app.` prefix on the bridge side; the DLL builds the same path from its own variable.

- **Mismatch:** changing only one setting leaves the bridge dialing a pipe nobody serves. It retries forever, and the log still says it is waiting for the game and mod to load. See [configuration.md](configuration.md) for how to keep the two names in step.
- **Several games:** give each game and its bridge a distinct matching name.
- **One client:** only the bridge connects.
- **Game not running yet:** the first connection fails and the bridge enters its [reconnection loop](#reconnection), waiting for the game and mod to load.
- **Settling delay:** a successful `connect()` resolves 100 ms after `node-ipc` reports the connection, because Windows needs a moment before the pipe is fully usable. The delay is a literal in `dll-connector.ts`. The connector emits `connected` as soon as `node-ipc` reports the connection, so the external and pause managers restore their state at once and only the `connect()` promise waits.

## Loopback TCP

A native Linux bridge cannot open a named pipe inside Wine, so the game and the bridge can use loopback TCP instead. Setting a port on both sides turns it on; with no port, the named pipe above is used exactly as before. Everything above the connection behaves the same on both: message format, ids, events, [reconnection](#reconnection), and the per-player pause and production mode that control LLM turns.

| Side | Setting | Default | Meaning |
| --- | --- | --- | --- |
| Bridge | `gamepipe.tcpPort` in `config.json`, or `gamepipe_TCP_PORT` | unset | A port from 1 to 65535 dials `127.0.0.1:<port>`. A malformed value stops startup with an error; see [configuration.md](configuration.md#how-loading-behaves) for the exact rules. |
| Game DLL | `VOX_DEORUM_TCP_PORT` environment variable | unset | Listens on `127.0.0.1:<port>`. See [civ5-dll/connection.md](../civ5-dll/connection.md#loopback-tcp). |
| Both | `gamepipe.id` and `VOX_DEORUM_PIPE_NAME` | `vox-deorum-bridge` | On TCP, the **instance name** checked when the bridge connects. |

The address is always `127.0.0.1`, so no other machine can connect. The connector dials with `node-ipc`'s `connectToNet` and shares framing, the pending map and the backoff with the pipe. It skips the pipe's 100 ms settling delay. The startup log names the transport, address and instance name.

### Pairing check

On TCP the bridge counts itself connected only after the game confirms its instance name. That stops a bridge from driving the wrong game, for example a stale bridge still retrying a port that another game now holds.

```mermaid
sequenceDiagram
    participant B as Bridge (gamepipe.id = game-a)
    participant G as Game DLL (VOX_DEORUM_PIPE_NAME = game-a)
    B->>G: TCP connect 127.0.0.1:7801
    B->>G: connection_hello, instance game-a
    alt name matches
        G->>B: connection_ready, instance game-a
        Note over B: emits connected, rebuilds state
    else name differs
        G->>B: connection_refused, then close
        Note over B: logs both names, retries
    else no answer within 5 s
        B--xG: close
        Note over B: logs the port, retries
    end
```

- The bridge sends `connection_hello` as soon as the socket connects. The message shapes are in [message-types.md](../../../bridge-service/docs/message-types.md#connection-setup-tcp-only).
- Only `connection_ready` with exactly the bridge's own name pairs. A refusal, any other first message, a close, an error, or 5 seconds of silence fails the attempt.
- For private pausing, `connection_ready` must also include the matching `pauseMutex` value. A missing or different name fails pairing and reports that the matching Release DLL is needed. While connected, `GET /stats` reports the accepted name, mutex and actual socket remote port.
- A failed attempt logs one warning naming the port and both names where known, closes the socket, drops any partial data, resolves `connect()` to `false` and schedules exactly one retry with the normal backoff. `BridgeService.start()` therefore finishes and starts the event pipe even while the game is unreachable.
- Until `connection_ready`, calls return `DLL_DISCONNECTED` and the external and pause managers send nothing, so no Lua call or registration reaches an unpaired game.
- Messages that arrive in the same read as `connection_ready` are handled normally after it.
- The game accepts one bridge. A second client is accepted and closed at once, and the first bridge is not disturbed.

The check assumes trusted local processes. Any local process can read or copy the name, so it is not authentication. It catches a wrong port and a stale bridge, but it cannot tell apart two games that share both a port and a name. Give games that could overlap their own port and their own name, and keep a game's name the same across its restarts so its bridge re-pairs. [configuration.md](configuration.md#running-several-games) has a worked setup.

For [isolated Windows checks](../testing.md#isolated-windows-headless-checks), the launcher assigns both the TCP identity and a fresh `EVENTPIPE_NAME`, enables the event pipe in Bridge and MCP, and discovers their actual HTTP addresses. It also sets the same private `VOX_DEORUM_PAUSE_MUTEX_NAME` on Bridge and the game. All manual and automatic whole-game pause requests use that mutex; per-player pause continues over the paired game connection.

### Manual pause on Linux

Manual pause (`POST /external/pause`) holds a named Windows mutex that the game watches. A native Linux bridge cannot hold a mutex inside Wine, so off Windows the pause manager does not load the mutex package. It logs one warning at startup, and the manual pause and resume routes report failure, as they do on Windows when the package is missing. Per-player pause and production mode travel over the connection and keep working.

## Message framing

Every message in either direction is a JSON object, and the literal delimiter `!@#$%^!` separates messages. One pipe write can carry several messages joined by that delimiter, which is how the bridge batches calls to cut per-message overhead (see [lua.md](lua.md)). The bridge writes the leading `!` of a delimiter inside a JSON string, for example in a Lua script, as `\u0021`, so the DLL never splits a request there. The DLL does the same for every game event and escapes raw control bytes in those events. The bridge also escapes delimiters in every event forwarded on its event pipe to MCP.

The pipe and TCP both deliver a byte stream. Each connection attempt gets its own UTF-8 decoder and frame reader (`src/utils/frame-reader.ts`), which for every read:

1. Searches only the new text, plus the last six characters of the previous read, for the delimiter.
2. Hands over every complete message, in order.
3. Keeps a trailing partial message as a list of pieces and joins them once the delimiter arrives, so a multi-megabyte [event snapshot](../mcp-server/knowledge/events.md#capturing-state-with-an-event) is scanned and copied once.

- A UTF-8 decoder keeps a multi-byte character that is split across two reads, and a delimiter split across reads is found once the rest arrives.
- A dropped connection takes its reader and decoder with it, and late callbacks from its socket are ignored, so a half-received message never spills into the next connection.
- The DLL can still emit raw control characters in non-event messages, such as `lua_response`. The connector escapes them before parsing; the remaining DLL-side fix concerns those messages.
- A message that still fails to parse is logged with its size, without its text, and dropped. The connector keeps running.

## Sending and tracking responses

Three shapes of traffic cross the connector:

| Shape | Examples | How it is tracked | On failure |
| --- | --- | --- | --- |
| Request/response call | Lua calls and batches | Each message gets an id and a pending entry with its own timeout (600 seconds by default for Lua). A `lua_response` matches by id, clears the timeout, and settles the caller; its `success` flag reports the outcome. | A timeout gives `CALL_TIMEOUT`, a send while disconnected gives `DLL_DISCONNECTED`, and a failed write gives `NETWORK_ERROR`. |
| Fire-and-forget notification | Registering an external function, pausing a player | None. `sendNoWait` returns at once. | Success, `DLL_DISCONNECTED` when the pipe is down, or `NETWORK_ERROR` if the write throws. |
| Inbound message that is not a response | Game events, registry notifications, external-call requests | None. The connector re-emits it as an event named after its `type`. | Not applicable; nothing awaits it. |

A batch works like a single call: every message in it gets its own id and pending entry, and the batch resolves once all of them have answered or timed out. A timeout removes the pending entry, so a late answer arrives as an unknown id, which is logged and ignored.

The re-emitted events go to the services that subscribe:

- `game_event` reaches the event routes for SSE and the event pipe.
- `lua_register` and `lua_unregister` update the [Lua manager](lua.md) registry.
- `lua_clear` makes the [Lua manager](lua.md) drop its whole registry, though the current DLL never sends it, and `echo_response`, the DLL's reply to a message type it does not recognize, has no listener.
- `external_call` goes to the [external manager](lua.md).

A send attempted while disconnected returns a `DLL_DISCONNECTED` error response immediately rather than blocking. See [error-handling.md](error-handling.md).

## Reconnection

The link is built to survive either side restarting, and the bridge never gives up on the game. When the connection drops unexpectedly, the connector:

1. Retires the connection, closing its socket and dropping its partial message, and marks itself disconnected.
2. Immediately settles every pending request with `DLL_DISCONNECTED`, so no caller is left hanging.
3. Schedules a reconnection attempt, which opens a new connection with its own buffer.

| Part | Value | Where it is set |
| --- | --- | --- |
| First retry | 300 ms (`200 ms × 1.5`; the attempt counter increments before the delay is computed) | Literal in `dll-connector.ts` |
| Growth | ×1.5 per attempt | Literal in `dll-connector.ts` |
| Ceiling | 5 seconds | Literal in `dll-connector.ts` |
| Retries | Infinite | `maxRetries = false` in the connector's IPC setup |
| Concurrent attempts | One | A live reconnect timer suppresses another |
| Retries after a graceful shutdown | None | The shutting-down flag |

None of these values are configurable, and none appear in `config.json`; see [configuration.md](configuration.md).

A successful reconnection emits a `connected` event. On TCP that happens only after the [pairing check](#pairing-check) passes. Two services rebuild state the DLL lost:

| Service | Action | Reason |
| --- | --- | --- |
| External manager | Re-registers every outbound function it knows about | The DLL drops its Lua bindings on disconnect |
| Pause manager | Re-enables production mode if it was on | The DLL resets per-connection state on disconnect |

The event routes clear the paused-player set the moment the connection drops, so a crash cannot leave a player frozen with nobody left to un-freeze them. **Auto-paused players are deliberately not replayed**; an agent that still wants a player paused re-registers it.

Manual pause is unaffected, because the bridge holds that mutex itself (Windows only; see [Manual pause on Linux](#manual-pause-on-linux)). The three mechanisms are compared in [overview.md](overview.md).

## Graceful shutdown

Unlike an unexpected drop, a graceful shutdown must not trigger a reconnect. The connector handles it in order:

1. Sets a shutting-down flag that suppresses the reconnection loop and clears the connected flag.
2. Settles any remaining pending requests with a `DLL_DISCONNECTED` response carrying the message that the service was shutting down.
3. Clears its reconnection timer and retires the current attempt, so later callbacks from its socket are ignored and its partial message is dropped.
4. Disconnects the pipe and emits `disconnected` itself, without waiting for an acknowledgement.

Because the flag is checked throughout, a disconnect during shutdown does not start a reconnect. A shutdown during the first connection attempt, such as a TCP game that is slow to pair, settles that attempt at once, and `BridgeService.start` then returns without opening the event pipe.

## The event pipe

The bridge can also run a second, outbound-only named pipe that broadcasts game events to local subscribers. For processes that prefer a pipe, it is an alternative to SSE.

`bridge-service/src/services/event-pipe.ts` implements it. The built-in default for `eventpipe.enabled` is `false`, but the committed `bridge-service/config.json` sets it to `true`, and the launcher starts the bridge from `bridge-service/`, so a launched bridge serves the event pipe. See [configuration.md](configuration.md).

| Property | Value |
| --- | --- |
| Role | The bridge is the **server** and accepts multiple clients. |
| Direction | Outbound only. |
| Settings | `eventpipe.enabled` (built-in `false`; `true` in the committed `config.json`) and `eventpipe.name` (`vox-deorum-events`). |
| On a client joining | A welcome message addressed to that client alone, so existing subscribers see nothing. |
| On shutdown | One goodbye broadcast to everybody. |
| Batching | The same 50 ms and 100-event window the SSE stream uses, with DLL status changes flushed immediately. An event with `snapshot` or `snapshotError` flushes the events before it and is then sent alone, on both SSE and the pipe. |
| Transport | The same `node-ipc` raw-buffer mode and the same `!@#$%^!` delimiter as the DLL pipe, so a client buffers and splits incoming bytes exactly as the bridge does for the DLL. |

The wire format is in [event-pipe.md](../../../bridge-service/docs/event-pipe.md), which also links a complete client example.

### When an event never arrives

When an expected game event never reaches SSE or the event pipe, the cause is usually in the DLL. It filters events before sending them and reshapes the ones it does send. `ForwardGameEvent` in `CvConnectionService.cpp` is the source of truth for what is sent; [message-types.md](../../../bridge-service/docs/message-types.md) mirrors it.

| Symptom | Cause |
| --- | --- |
| An expected event never arrives | It is on the DLL's blacklist of high-frequency events dropped on purpose, or it has no schema, so the DLL skips it. |
| `TileRevealed` never arrives for some players | The DLL forwards it only when the revealing unit is owned by a major civ. |
| A list field, or its count, looks missing | The hook passes a list as a count plus items, and the DLL turns them into one JSON array named by the schema's `*` entry. `DealMade` sends `payload.TradedItems` as an array of objects; there is no count property. A schema field after the hook's last argument is left out. |
| A field is `0` or `1` instead of `false` or `true` | Schema fields with a `!` prefix are converted from integers to booleans. |
| A large event never arrives and the game log reports `Refusing event` | The DLL could not build its base event. The log names the event, source, ID if present, and failure: 32 MiB conversion pool, 16 MiB escaped JSON, allocation or encoding. A snapshot failure alone preserves the base event. |
| An event you send with `Game.BroadcastEvent` keeps its Lua payload, and a blacklisted name still arrives | The Lua broadcast path skips the blacklist and the schema, so the payload is sent exactly as Lua built it. |
| An event arrives with `snapshotError` instead of `snapshot` | Its [capture](../mcp-server/knowledge/events.md#capturing-state-with-an-event) failed or was too large. The event itself is unchanged, and the error message says why. |
| The event in flight when the DLL, bridge or a subscriber disconnected never arrives | A disconnect at either hop can lose the event being written. The DLL discards output queued for the old connection, including a capture that finishes after it ended, and neither hop replays it. The next connection starts at the next complete event. Restoring the game's event log is the [MCP store's resync](../mcp-server/knowledge/events.md#ordinary-game-events), not the transport's job. |

## See also

- [civ5-dll/connection.md](../civ5-dll/connection.md) is the server end of the same pipe. Keep it open alongside this page.
- [configuration.md](configuration.md) covers `gamepipe.id`, `gamepipe.tcpPort`, `eventpipe.*`, and the values fixed in source.
- [message-types.md](../../../bridge-service/docs/message-types.md) lists the exact JSON message types.
- [bridge-service/docs/protocol.md](../../../bridge-service/docs/protocol.md) has sequence diagrams for each flow.
- [protocol.md](../protocol.md) is the end-to-end narrative across all layers.
