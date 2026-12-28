# civ5-dll: Connection Service

The connection service carries every message between the running game and the rest of Vox Deorum. It is a DLL singleton, `CvConnectionService`, and it owns one inter-process channel, a Windows named pipe by default or loopback TCP when the game runs under Wine: the game's state and events flow out, and commands flow in.

The other end is the [Bridge Service](../bridge-service/overview.md). The DLL is the **server** and the bridge its sole client. This page covers the DLL end, and the bridge's [connection page](../bridge-service/connection.md) covers the client end of the same wire format.

Start with `CvGameCoreDLL_Expansion2/CvConnectionService.cpp` and its header, then read `Setup`, `NamedPipeServerThread`, `DrainIncomingMessages` and `RouteMessage` in that order. The channel stays dormant until the gamecore option `IPC_CHANNEL` is on, which the [Vox Deorum mod](../civ5-mod/overview.md) sets; the [component overview](overview.md#how-it-hooks-into-the-game) lists the lifecycle hooks.

```mermaid
flowchart TD
    Bridge["Bridge Service<br/>sole client"]
    subgraph PipeThread["Pipe thread<br/>blocking pipe I/O only"]
        Listen["Listen and accept<br/>one instance, one client"]
        Frame["Frame bytes<br/>split and join on delimiter"]
        Teardown["Client leaves<br/>tear down per-connection state"]
    end
    InQ["Incoming queue<br/>critical section"]
    OutQ["Outgoing queue<br/>critical section"]
    subgraph Drains["Drains that route messages"]
        Pump["Game-core pump<br/>ProcessMessages at safe points"]
        UI["UI drain<br/>Game.ProcessConnectionMessages"]
        Route["RouteMessage<br/>dispatch by type"]
    end
    Bridge -->|"JSON plus delimiter"| Listen
    Listen --> Frame
    Frame --> InQ
    InQ --> Pump
    InQ --> UI
    Pump --> Route
    UI -->|"routing policy"| Route
    Route --> OutQ
    OutQ --> Frame
    Frame -->|"JSON plus delimiter"| Bridge
    Listen --> Teardown
```

| Part | Job | Detail |
| --- | --- | --- |
| Pipe thread | Listens, frames bytes, and moves JSON between the pipe or TCP socket and two queues. | [The named pipe](#the-named-pipe), [Loopback TCP](#loopback-tcp), [Framing](#framing) |
| Queues | Pass messages between the pipe thread and the game threads. | [Threads and pump points](#threads-and-pump-points) |
| Game-core pump | Drains the incoming queue at safe points and dispatches each message. | [Threads and pump points](#threads-and-pump-points) |
| UI drain | Routes UI-safe messages while the game core is not ticking. | [The UI-thread drain](#the-ui-thread-drain) |
| `RouteMessage` | Reads `type` and calls the matching handler. | [The message format](#the-message-format) |
| Flow control | Pauses players and paces AI turns for the bridge. | [Flow control and game pacing](#flow-control-and-game-pacing) |

## The named pipe

The channel is a **Windows named pipe** with a fixed shape:

| Property | Value | Why |
| --- | --- | --- |
| Direction | Duplex | Commands and events share one handle. |
| Mode | Message mode, non-blocking, one instance | The pipe thread polls for a client, so the game never blocks waiting for one. |
| Clients | One, the bridge | A second connection is refused. |
| Name | `\\.\pipe\tmp-app.<pipe name>` | The prefix is fixed; only `<pipe name>` is configurable. |

The pipe name comes from a setting on each side:

| Setting | Default | Read by | Where set |
| --- | --- | --- | --- |
| `VOX_DEORUM_PIPE_NAME` | `vox-deorum-bridge` | The DLL, in `NamedPipeServerThread` | `VP64Server.exe` inherits it from the client in live play. Set it before starting Civ V or the standalone server. |
| `gamepipe.id` | `vox-deorum-bridge` | The bridge, in `dll-connector.ts` | Bridge `config.json`, or the `gamepipe_ID` environment variable |

The default full name is `\\.\pipe\tmp-app.vox-deorum-bridge`. The two settings are independent and meet only when both name the same value. Change one alone, and the bridge keeps retrying a name that no game is serving.

To run several games side by side, give each game and its matching bridge a distinct pair of names; the bridge's [configuration page](../bridge-service/configuration.md) covers the setup.

The service accepts one client at a time:

- No client: the pipe thread listens, polling every 50 ms.
- Client connects: the pipe thread marks the connection and handles it.
- Client disconnects: the pipe thread tears down per-connection state, drops any message from that bridge that has not been routed, closes the handle, and listens again, so a bridge restart never strands the game.

## Loopback TCP

A native Linux bridge cannot open a named pipe inside Wine, so the DLL can listen on loopback TCP instead. The pipe thread reads `VOX_DEORUM_TCP_PORT` once when it starts:

| Value | What the thread does |
| --- | --- |
| Unset or empty | Runs the named pipe exactly as above. |
| 1 to 65535 in plain digits, with no sign, spaces or leading zero | Runs `RunTcpServer` on `127.0.0.1:<port>`, and never touches the pipe. The bridge's `gamepipe_TCP_PORT` follows the same rule. |
| Anything else | Logs an error naming the value and opens no channel, so a typo never falls back to the pipe silently. |

Wine passes Linux environment variables to the game, so `VOX_DEORUM_TCP_PORT=7801 VOX_DEORUM_PIPE_NAME=game-a wine Civ5.exe` works the same as setting them on Windows. The bridge side is described in its [connection page](../bridge-service/connection.md#loopback-tcp).

```mermaid
flowchart TD
    L["Bind 127.0.0.1:port<br/>exclusive where supported"] -->|fails| E["Log port and Winsock error<br/>retry every 5 s"]
    E --> L
    L -->|ok| A["Accept, polling every 50 ms"]
    A --> H["Pairing check<br/>5 s for a valid hello"]
    H -->|refused or closed| A
    H -->|paired| C["Shared client loop<br/>extra connections closed"]
    C -->|client gone| T["Shared teardown"]
    T --> A
```

- **Address.** The listener binds `127.0.0.1` only, so no other machine can connect. It asks for exclusive use of the port where the platform supports it.
- **Bind errors.** If the port is taken, by another game or any other program, the connection log gets an error with the port and the Winsock error code. The thread retries every 5 seconds and repeats the log once a minute while the bind keeps failing. It never falls back to the pipe or another port, and it recovers once the port is free.
- **Pairing check.** The first message on a new connection must be `connection_hello` within 5 seconds. Its `instance` is compared with `VOX_DEORUM_PIPE_NAME`, the same name the pipe uses. A match is answered with `connection_ready`, and only after that is sent does the thread mark the client connected, so game threads never send events or Lua traffic to an unpaired peer. A different name is answered with `connection_refused` and closed. A malformed first message or silence is closed without a reply, so a silent peer cannot hold the game's only client slot. Every failure is logged with the port and, where known, both names. Message shapes are in [message-types.md](../../../bridge-service/docs/message-types.md#connection-setup-tcp-only).
- **Private pause.** The game resolves `VOX_DEORUM_PAUSE_MUTEX_NAME` once per process. When unset it uses `TurnByTurn`; a private name uses 1 to 128 letters, digits, underscores or hyphens. An invalid explicit name, including `TurnByTurn`, opens no mutex. A valid private name is included in `connection_ready`, so the bridge can refuse a DLL that does not honor the isolation contract.
- **Bytes after the hello** in the same read go straight into the normal framing buffer.
- **One client.** While a bridge is paired, any other connection is accepted and closed at once.
- **Shutdown.** Every wait in the TCP thread polls at most 50 ms, so it sees the shutdown flag and closes its own sockets well inside `Shutdown`'s 5-second wait.
- **Winsock.** The [x64 gamecore build](../../../civ5-dll/64bit/tools/x64-dll/build.py) links `ws2_32`, which ships with Windows and Wine.

The name check catches a wrong port or a stale bridge, but any local process can read or copy the name, so TCP mode assumes trusted local processes.

### The shared client loop

After the pipe connects or a TCP bridge pairs, both transports run the same `RunClientLoop`, `QueueBufferedFrames` and `EndClientConnection`. Only reading, writing and idling differ:

| Step | Named pipe | Loopback TCP |
| --- | --- | --- |
| Read | Non-blocking `ReadFile` | Non-blocking `recv` |
| Write | Non-blocking `WriteFile` of at most 32 KB | Non-blocking `send` of at most 32 KB |
| Idle | `Sleep(20)` | Waits up to 20 ms on the socket, waking for input, for writability while a message is half sent, or for an extra client |

Writing works the same on both transports. The loop keeps the current framed message and how much of it was sent. A short write advances by the bytes written. A full pipe (zero bytes written, `ERROR_PIPE_BUSY` or `ERROR_NO_DATA`) or a would-block socket returns to the loop, which reads and checks for a disconnect before trying again and idles as above when nothing else is waiting. The next message never starts until the current one is fully sent, and each pass sends at most 256 KB so reads and shutdown stay serviced. Any other write error ends the connection. The pipe no longer calls `FlushFileBuffers`, which would block the pipe thread until a slow reader caught up.

Each pass queues up to 100 complete frames already in the buffer before reading more, so a burst of more than 100 requests in one read is never left waiting for further input. When frames remain, the loop runs again without idling. A pass that hits the limit logs `Reached max messages per iteration limit`, adding `complete frames still buffered` when the next pass will pick up a frame without new input. The 10 MB guard on an incomplete message is unchanged. The framing buffer and any half-sent message belong to the connection, so neither leaks into the next one.

Nothing a departed bridge sent acts after teardown, on either transport. `EndClientConnection` empties the incoming queue, and a pause or production-mode message that a drain had already taken is checked against the connection it arrived on, under the same lock teardown uses, and dropped if that connection has closed. So a bridge that sends `pause_player` and exits before the game drains it leaves the player released and production mode off until the next bridge restores them.

Nothing meant for a departed bridge reaches the next one either. Under the outgoing-queue lock, `EndClientConnection` marks the client gone and empties the outgoing queue, and a new connection advances the connection counter. A forwarded hook reads the counter when it starts and queues its event only if that connection is still current, so an event or [capture](#event-capture) that finishes after a reconnect is dropped and logged. Other outgoing messages, such as `lua_register`, are queued as before.

## Framing

A write boundary says nothing about where a message ends: one message can span several writes, and one write can carry several messages. The service frames every message itself, splitting and joining on the literal delimiter `!@#$%^!`:

| Direction | Behavior |
| --- | --- |
| Outgoing | Each serialized JSON object gets the delimiter appended and is written in chunks of at most 32 KB, so one message can span several writes. In every message, every `!@#$%^!` inside a JSON string is written with its leading `!` as `\u0021`, so the delimiter only ever ends a message. Raw control bytes are escaped as well. |
| Incoming | Bytes accumulate in a buffer, and every complete segment up to a delimiter is queued as one message. The bridge writes a delimiter inside a JSON string, such as one in a Lua script, with its leading `!` as `\u0021`, which the JSON parser decodes. |

A single pipe write can therefore carry a batch of messages, which is how the bridge amortizes per-message overhead. The delimiter is a literal shared with the bridge, so the two ends have to stay in step; the bridge describes the same framing in its [connection page](../bridge-service/connection.md#message-framing).

## Threads and pump points

The gamecore is strict about when its state changes: a mutation from the wrong context risks "out of sync" errors in networked games and corrupts the brittle savegame serialization. Blocking pipe I/O on the main thread would stall the game. The service splits the work in two:

| Thread | Owns | Game state |
| --- | --- | --- |
| **Pipe thread**, started in `Setup` at high priority | All blocking pipe I/O, both queue directions, disconnect teardown | Moves serialized JSON only; never reads or writes game state |
| **Main game thread** | Game-core pumps and message handlers | Changes only at pump points |

Pump points are the safe places where the gamecore calls `ProcessMessages`:

- `CvGame` pumps at the top of an update and between teams and turn phases.
- `CvPlayer` pumps between blocks of per-player work.
- `CvPlayerAI` and `CvMilitaryAI` pump after unit and operation work.
- `ForwardGameEvent` pumps after it forwards an event.

The incoming and outgoing queues, each guarded by its own critical section, are how messages pass between the pipe thread and the game's threads.

Those two sections are recreated by every `Setup`, so a force-terminated pipe thread cannot leave one held for the next game. That means `Shutdown` must keep the game's threads out before deleting them. The drain lock does this for the incoming queue. UI Lua can send without draining (`Game.BroadcastEvent`, `Game.CallExternal`), so every send also passes a second lock that lives as long as the service and that the pipe thread never takes. A send that overlaps `Shutdown` either queues before it or is dropped and logged.

## The UI-thread drain

`ProcessMessagesFromUI` is a second drain, exposed to Lua as `Game.ProcessConnectionMessages`, and it exists for the leaderhead scene.

The engine stops ticking `CvGame::update` while that scene is up, and the game-core pump points hang off that tick.

For as long as a player sits in a diplomacy conversation, nothing routes the bridge's pushes: the bridge's call never returns, neither end raises an error, and the in-game panel reaches its timeout. A UI context keeps running there, so the mod's [diplomacy panel](../civ5-mod/diplomacy-panel.md) and [deal screen](../civ5-mod/deal-screen.md) call the drain once per frame.

| Drain | Entry point | Caller | Nests | Routes |
| --- | --- | --- | --- | --- |
| Game-core pump | `ProcessMessages` | Gamecore | No | Every type |
| UI drain | `ProcessMessagesFromUI`, or `Game.ProcessConnectionMessages` from Lua | UI context | No | Types that `IsGameCoreOnlyMessageType` does not claim; declined messages return to the queue in arrival order |
| External-call wait loop | Inside a synchronous `Game.CallExternal` | The caller waiting for its response | Yes, capped at depth 4 (`MAX_DRAIN_DEPTH`) | Inherits the outermost drain's policy, and takes the restrictive UI policy when it starts the drain itself |

The UI drain runs under a separate routing policy:

- Before routing, `RouteMessage` asks `IsGameCoreOnlyMessageType` whether the type must wait for a game-core pump. The predicate is a stub that claims no type today, so the UI drain admits every type; treat it as the hook to extend.
- **When you add a message type, decide whether it is safe to route from the UI thread.** A handler that mutates game state, advances a turn, or reaches into the AI belongs on a game-core pump; name the type in `IsGameCoreOnlyMessageType` so every UI drain declines it.
- Only one thread drains at a time. A caller that finds another thread draining skips that pump, so neither a render frame nor a turn stalls.
- Drains do not nest, with one exception: the wait loop inside a synchronous `Game.CallExternal`. That loop is the only path that can route the `external_response` it is waiting for, and the depth cap makes a misused synchronous call time out instead of recursing without bound.

## The message format

Every message in either direction is a JSON object with a `type` field naming its kind. A drain passes each queued message to `RouteMessage`, which parses it, reads `type`, and calls the matching handler.

Incoming, bridge to game:

| `type` | Purpose |
| --- | --- |
| `lua_execute` | Runs a Lua script string inside the game. On [desktop VP64](../../plans/vp64/lua-architecture.md), gameplay runs locally in 64-bit Lua. Client scripts run in the 32-bit engine. Standalone and classic use one state for both targets. An optional `target` names the Lua context: `gameplay` when omitted, or `client`; any other value, including null, is answered with `INVALID_TARGET`. Answered with a `lua_response` carrying the caller's `id`. |
| `lua_call` | Calls a game-registered Lua function by name with a JSON array of `args`. Answered with a `lua_response`. |
| `external_register` / `external_unregister` | Adds or drops a name in the registry of functions the **bridge** implements. The DLL ignores the `async` flag that `external_register` carries. |
| `external_response` | The bridge's answer to an `external_call`, matched by `id`. |
| `pause_player` / `unpause_player` | Adds or removes one `playerID` in the paused set. |
| `clear_paused_players` | Empties the paused set. |
| `set_production_mode` | Turns production mode on or off. |

Outgoing, game to bridge:

| `type` | Purpose |
| --- | --- |
| `lua_response` | Result or error for a `lua_execute` or `lua_call`, tagged with the request `id`. |
| `game_event` | A game event the bridge cares about. Gamecore events carry a payload shaped by the event's schema and an `id` of turn × 1,000,000 (a million sequence slots per turn) plus a running sequence. A gamecore event whose hook has a registered capture also carries `snapshot` or `snapshotError` ([Event capture](#event-capture)). Lua broadcasts may carry a free-form table and get an id only when they ask for it. Gamecore events on the blacklist or without a schema are dropped before sending. |
| `lua_register` / `lua_unregister` | Sent when game-side Lua registers or drops a callable function, so the bridge learns what it may call. |
| `external_call` | The game invoking a bridge-implemented function, carrying an `id` the bridge echoes back in its `external_response`, and an `async` flag that is true when game Lua passed a callback instead of waiting. |
| `echo_response` | Answer to any message whose `type` matches no handler; it names the unmatched type in `original`. Doubles as a connectivity check. |

One sharp edge when reading the code: the JSON library returns pointers that alias shared scratch buffers. Handlers copy every string they need into stable locals before doing work that might re-enter `RouteMessage`. The source comments mark each such site.

### Request and reply tracking

Traffic takes four shapes:

| Shape | Examples | How it is tracked |
| --- | --- | --- |
| Request with a reply | `lua_execute`, `lua_call` | Each carries an `id`; the DLL answers with a `lua_response` carrying the same `id`, and the bridge settles its pending call. The DLL keeps no pending entry. |
| Call into the bridge | `external_call` | Carries an `id` and an `async` flag. With `async` true the game passes a Lua callback and the reply runs it later; with `async` false the game waits up to 1 s for the reply. The DLL stores the pending call by `id` and applies the matching `external_response` by that `id`. |
| Notification without a reply | `pause_player`, `unpause_player`, `clear_paused_players`, `set_production_mode`, `lua_register`, `lua_unregister`, `external_register`, `external_unregister`, `game_event` | Applied or forwarded on arrival; no reply is sent. The DLL ignores the `async` flag that `external_register` carries. |
| Unmatched type | Any other `type` | Answered with `echo_response`, which names the unmatched type in `original` and doubles as a connectivity check. |

### The two registries

Both sides publish the functions the other may call. The messages point in opposite directions:

| Message | Announces | Called by |
| --- | --- | --- |
| `lua_register` / `lua_unregister` | A function that lives **in the game** | The bridge, with `lua_call` |
| `external_register` / `external_unregister` | A function that lives **in the bridge** | The game, with `external_call`, which game Lua reaches through `Game.CallExternal` |

### Lua registry tables

Inside the game, the service keeps registered functions in a private Lua registry table keyed by function name, and async `Game.CallExternal` callbacks in a second table keyed by call ID.

- The service avoids `luaL_ref`. Its numbered slots come from a free list that the engine and every UI context share without a lock, while the service runs Lua from both the game-core and UI threads. A lost race on that list can give two functions the same slot, so calls to one silently run the other. Name keys avoid the list entirely.
- If a function's entry is missing, `lua_call` answers `INVALID_FUNCTION`, and the MCP server registers the function again and retries.

When the service is not running (`IPC_CHANNEL` off, a failed `Setup`, or after `Shutdown`), these calls are still safe from Lua:

| Call | Result |
| --- | --- |
| `Game.RegisterFunction` | The registration is ignored and logged. An [event capture](#event-capture) name raises a Lua error. |
| `Game.UnregisterFunction` | Nothing to remove. |
| `Game.IsExternalRegistered` | `false`. |
| `Game.CallExternal` | Fails with `DLL_DISCONNECTED`. |

### External call size

The DLL builds `external_call` arguments in a 512 KiB ArduinoJson pool, the size of its message buffer. String values and string keys are referenced without a copy, so the pool limits the number of values (more than 15,000 fit) rather than the length of the text. Arguments that do not fit are not sent, and Lua receives `SERIALIZATION_ERROR`.

A result can be as large as the message that carries it. The DLL cannot read an `external_response` that does not fit the message buffer, or that nests more than 32 levels, counting the message itself. It logs the failure, rereads only `type`, `id`, `success` and `error.code`, and ends the call: a failure keeps its own code, and a success becomes `SERIALIZATION_ERROR`. A synchronous call returns `nil` and that code, and an async callback receives them.

The pipe thread can discard a message over about 10 MB before it is parsed ([shared client loop](#the-shared-client-loop)). For such an answer, a synchronous call returns `CALL_TIMEOUT` and an async callback never runs.

### Unreadable requests

A `lua_call` or `lua_execute` has the same limits as a result: its values and a copy of its text must fit the message buffer, and it nests at most 32 levels. When one cannot be read, the service rereads `type` and `id`, answers with `SERIALIZATION_ERROR` and the parser's reason, and runs nothing.

The reread stops at a payload nested more than 255 levels, keeping only the fields before it. The bridge therefore writes `id` and `type` first in each request it expects a reply to.

### Lua stack room

A message the DLL can read still has to fit the Lua stack, where values wait while they are handed to Lua. One Lua frame holds 8,000 slots, counting those already in use. An argument takes one slot, and each level of nonempty table takes two more while it is built. The length of a list or object adds nothing. The DLL reserves the slots before it pushes.

- A `lua_call` whose arguments do not fit runs nothing and is answered with `SERIALIZATION_ERROR`. About 8,000 separate arguments reach the limit, or fewer when nested values follow them or a waiting script already fills part of the frame.
- A synchronous `Game.CallExternal` keeps its arguments on the stack while it waits. When the result does not fit beside them, Lua gets `nil` and `SERIALIZATION_ERROR`.
- A queued async callback runs in a frame of its own, so a result the DLL can read always fits.

Lua reads a `lua_execute` script itself, so these slot rules do not apply to it.

### Oversized results

A `lua_response` is built in a second buffer of the same 512 KiB. ArduinoJson drops whatever does not fit without failing, so after converting the results the service checks whether the buffer overflowed. If it did, the partial reply is cleared and `RESULT_TOO_LARGE` is sent in its place. The Lua has run by then, so the error message warns that retrying may repeat its side effects. A Lua error keeps `LUA_EXECUTION_ERROR`.

## Game event construction

Forwarded hooks and Lua broadcasts use the same event pool and frame writer. A forwarded hook sizes its schema payload before it invokes the visibility postprocessor. The hook or broadcast takes its ID once when it uses one, and the postprocessor runs once. Conversion retries use the same arguments and rooted Lua results, preserving the original conversion rules for each source.

| Part | Starting pool | Maximum pool | Maximum escaped JSON |
| --- | --- | --- | --- |
| Base event, including payload, extraPayload and visibility | 128 KiB per event | 32 MiB | 16 MiB |
| Captured snapshot | 128 KiB initially, then last successful pool for the hook | 32 MiB | 16 MiB |

When conversion fills a pool, the DLL releases the failed document, doubles capacity and tries again up to the maximum. Both architectures use four-byte ArduinoJson slot offsets so a large nested child cannot push sibling slots out of range on Win32. The shared writer escapes literal frame delimiters (including overlapping occurrences) and raw control bytes. The limits count each part separately, after escaping and excluding the frame delimiter and snapshot field name. The relay readers have no size limit.

A refused base event logs its source, name, ID when present and the failed limit or allocation/encoding error. It queues nothing and skips the capture. Lua broadcasts also raise a Lua error. A successfully enlarged base logs its name, ID when present and final pool capacity.

## Event capture

An **event capture** lets MCP read game state at the moment of a forwarded hook. MCP registers a gameplay Lua function named `!CaptureGameEvent.<hook>`, and `ForwardGameEvent` runs it before the game continues and sends the result with the event. The contract for capture authors, including limits and error codes, is on the MCP [events page](../mcp-server/knowledge/events.md#capturing-state-with-an-event).

**Registration.** `RegisterLuaFunction` treats the `!CaptureGameEvent.` prefix as reserved. It resolves the owner as for any function and, on desktop VP64, refuses a client-state owner before replacing or announcing anything, so `Game.RegisterFunction` raises a Lua error there. On single-state builds the owner is the shared gameplay state. Each registration adds the hook to a short list under the function lock, starting at a 128 KiB pool; replacing resets the pool, and unregistering or `ReleaseResources` removes it. With the list empty, a hook does no extra work. Otherwise it compares its name in place, without allocating.

**At the hook.** Only a connected, forwarded gamecore hook with a schema can capture. In order, `ForwardGameEvent`:

1. Reads the connection counter on entry, before any Lua work, and builds the event as before, including the visibility postprocessor, using the shared growth rule described above. The escaped base frame must fit before capture runs.
2. Takes the drain section and checks that the service is still initialized and the connection still current. Otherwise it drops the event and logs `dropped: its connection ended`.
3. Keeps the encoded base in its own string with reserved space for the error suffix, and prebuilds a fixed `CAPTURE_FAILED` suffix before Lua runs. A size failure replaces only the suffix with `SNAPSHOT_TOO_LARGE`.
4. Checks that the function is still registered to the gameplay state, then takes the gameplay Lua lock and runs one `lua_cpcall`. Inside that protected call it pushes the function and its arguments, calls it, converts the result and serializes it, so a Lua error at any step, including running out of memory while pushing arguments, ends up as `CAPTURE_FAILED`. C++ failures are caught inside and never cross Lua. The result stays on the Lua stack until serialization ends, because converted strings point into Lua's memory, and the stack top is restored on every exit.
5. Converts the result with its own checked converter, not `ConvertLuaToJsonValue`, which would silently drop or coerce values. A number that is not a whole number up to 2^53 is stored as raw JSON text with the fewest of 15, 16 or 17 significant digits that reads back exactly, because ArduinoJson's own float output keeps only nine decimals. A full pool retries with a doubled pool up to 32 MiB, releasing the old one first. Each table's entries are allocated before their contents, which keeps sibling slots adjacent.
6. Writes the event and snapshot into one owned frame that ends with the delimiter, escaping delimiters and raw control bytes, and stops at 16 MiB of snapshot JSON. A `nil` result restores the original closing brace and delimiter. The separate base fallback is kept until the snapshot frame is complete, so a snapshot failure still sends the base event with `snapshotError`.
7. Queues the frame by swapping it into the outgoing queue, after checking the connection counter under the queue lock, then applies the existing 20 ms throttle when five or more messages are waiting.

Each capture logs one `Capture` line to the connection log with its event ID, hook, outcome, frame and snapshot bytes, pool use, and the milliseconds spent in Lua, conversion, serialization, queueing and throttling, and in total from lookup to the end of the throttle. Neither the DLL, the bridge nor MCP logs snapshot contents.

**Test faults.** The capture probe checks two failures that Lua cannot cause. Start the game with the environment variable `VOX_DEORUM_CAPTURE_FAULT` set to one of these words, and `Setup` logs a warning and arms the fault for each game load:

| Value | Effect on the first capture that returns a value |
| --- | --- |
| `allocation` | The first pool allocation counts as failed. |
| `serialization` | Encoding throws after the snapshot is written but before its frame is complete. |

Either way the event arrives with `CAPTURE_FAILED`, its `Capture` line shows `fault=<value>`, and later captures run normally. Captures that return `nil` leave the fault armed.

## Flow control and game pacing

Two controls pace the game for the bridge. Both are per-connection and reset when the client disconnects, on the pipe or on TCP, so a crashed bridge never leaves the game stuck.

| Control | Messages | Effect | Reset on disconnect |
| --- | --- | --- | --- |
| Paused players | `pause_player`, `unpause_player`, `clear_paused_players` | The game skips turn advancement and automoves for a paused active player. The AI also skips that player's initial ideology choice, including a queued first tenet, while the pause is in effect. If the choice is still open at turn end, the AI checks again before `PlayerDoneTurn`. The UI and bridge keep running. | The paused set is cleared. |
| Production mode | `set_production_mode` | Throttles AI turns with a 5 s cooldown (`AI_TURN_COOLDOWN_MS`) so the agents' visual capture pipeline can keep up. | Production mode turns off and an active cooldown is cancelled. |

## Where this connects next

The bridge consumes this channel and re-exposes it as a REST/SSE API for the rest of the stack. Its [connection page](../bridge-service/connection.md) and [Lua registry page](../bridge-service/lua.md) assume the same delimiter framing, the same `type`-tagged JSON, and a pipe name (or TCP port and instance name) that matches the DLL's.
