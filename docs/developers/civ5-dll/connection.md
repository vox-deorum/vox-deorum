# civ5-dll: Connection Service

The connection service carries every message between the running game and the rest of Vox Deorum. It is a DLL singleton, `CvConnectionService`, and it owns one inter-process channel: the game's state and events flow out, and commands flow in.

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
| Pipe thread | Listens, frames bytes, and moves JSON between the pipe and two queues. | [The named pipe](#the-named-pipe), [Framing](#framing) |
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
| `VOX_DEORUM_PIPE_NAME` | `vox-deorum-bridge` | The DLL, in `NamedPipeServerThread` | The game process environment |
| `gamepipe.id` | `vox-deorum-bridge` | The bridge, in `dll-connector.ts` | Bridge `config.json`, or the `gamepipe_ID` environment variable |

The default full name is `\\.\pipe\tmp-app.vox-deorum-bridge`. The two settings are independent and meet only when both name the same value. Change one alone, and the bridge keeps retrying a name that no game is serving.

To run several games side by side, give each game and its matching bridge a distinct pair of names; the bridge's [configuration page](../bridge-service/configuration.md) covers the setup.

The service accepts one client at a time:

- No client: the pipe thread listens, polling every 50 ms.
- Client connects: the pipe thread marks the connection and handles it.
- Client disconnects: the pipe thread tears down per-connection state, closes the handle, and listens again, so a bridge restart never strands the game.

## Framing

A write boundary says nothing about where a message ends: one message can span several writes, and one write can carry several messages. The service frames every message itself, splitting and joining on the literal delimiter `!@#$%^!`:

| Direction | Behavior |
| --- | --- |
| Outgoing | Each serialized JSON object gets the delimiter appended and is written in chunks of at most 32 KB, so one message can span several writes. |
| Incoming | Bytes accumulate in a buffer, and every complete segment up to a delimiter is queued as one message. |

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
| `lua_execute` | Runs a Lua script string inside the game. Answered with a `lua_response` carrying the caller's `id`. |
| `lua_call` | Calls a game-registered Lua function by name with a JSON array of `args`. Answered with a `lua_response`. |
| `external_register` / `external_unregister` | Adds or drops a name in the registry of functions the **bridge** implements. `external_register` carries an `async` flag that the DLL records for the function. |
| `external_response` | The bridge's answer to an `external_call`, matched by `id`. |
| `pause_player` / `unpause_player` | Adds or removes one `playerID` in the paused set. |
| `clear_paused_players` | Empties the paused set. |
| `set_production_mode` | Turns production mode on or off. |

Outgoing, game to bridge:

| `type` | Purpose |
| --- | --- |
| `lua_response` | Result or error for a `lua_execute` or `lua_call`, tagged with the request `id`. |
| `game_event` | A game event the bridge cares about. Gamecore events carry a payload shaped by the event's schema and an `id` of turn × 1,000,000 (a million sequence slots per turn) plus a running sequence. Lua broadcasts may carry a free-form table and get an id only when they ask for it. Gamecore events on the blacklist or without a schema are dropped before sending. |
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
| Notification without a reply | `pause_player`, `unpause_player`, `clear_paused_players`, `set_production_mode`, `lua_register`, `lua_unregister`, `external_register`, `external_unregister`, `game_event` | Applied or forwarded on arrival; no reply is sent. `external_register` carries an `async` flag that the DLL records for the function. |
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

## Flow control and game pacing

Two controls pace the game for the bridge. Both are per-connection and reset when the pipe disconnects, so a crashed bridge never leaves the game stuck.

| Control | Messages | Effect | Reset on disconnect |
| --- | --- | --- | --- |
| Paused players | `pause_player`, `unpause_player`, `clear_paused_players` | Holds a player's turn while an external agent decides for that player, so the built-in AI does not act. `CvGame::update` skips turn advancement and automoves for a paused active player, while the rest of the update keeps the UI and pumps running. | The paused set is cleared. |
| Production mode | `set_production_mode` | Throttles AI turns with a 5 s cooldown (`AI_TURN_COOLDOWN_MS`) so the agents' visual capture pipeline can keep up. | Production mode turns off and an active cooldown is cancelled. |

## Where this connects next

The bridge consumes this channel and re-exposes it as a REST/SSE API for the rest of the stack. Its [connection page](../bridge-service/connection.md) and [Lua registry page](../bridge-service/lua.md) assume the same delimiter framing, the same `type`-tagged JSON, and a pipe name that matches the DLL's.
