# Protocol

This page follows a message all the way across the stack: from a language model deciding a turn, down through four components into the running game, and back. It stitches the per-layer connection pages into one narrative. For the exact wire formats, see [Where the exact formats live](#where-the-exact-formats-live). For why the layers are shaped this way, see [architecture.md](architecture.md).

The chain is:

```
Vox Agents  ──MCP──▶  MCP Server  ──HTTP──▶  Bridge Service  ──named pipe──▶  DLL  ──▶  game Lua
```

The Bridge ↔ DLL hop is a Windows named pipe by default. When the game runs under Wine and the services run natively on Linux, it can be loopback TCP on `127.0.0.1` instead, carrying the same messages with the same delimiter; nothing above the bridge changes. TCP mode assumes trusted local processes, and its instance-name check prevents accidental cross-talk between games rather than authenticating anyone ([Loopback TCP](bridge-service/connection.md#loopback-tcp)).

Each hop changes protocol, and each is documented from both ends. The two sides of a link share one format and are meant to be read together:

| Link | Down side | Up side |
| --- | --- | --- |
| Agents ↔ MCP | the agent's tool calls | MCP tools and notifications |
| MCP ↔ Bridge | [mcp-server/bridge.md](mcp-server/bridge.md) | [bridge-service/lua.md](bridge-service/lua.md) |
| Bridge ↔ DLL | [bridge-service/connection.md](bridge-service/connection.md) | [civ5-dll/connection.md](civ5-dll/connection.md) |

The rest of the page walks three message journeys, then covers pacing, resilience, and where the precise formats live.

## Journey 1: an agent reads or acts on the game

A [strategist](vox-agents/agents/strategists/overview.md) is deciding a turn. To see the board and then act, it calls MCP tools: "what can this player build?", then "set this civ's grand strategy."

**1. The agent calls a tool (MCP).** The agent runs inside a `VoxContext`, connected to the [MCP server](mcp-server/overview.md) as an MCP client over stdio or HTTP. A tool call travels over that connection.

Many reads stop here. Questions about rules ("what does this unit do?") are answered from the game database, and questions about recent state are answered from the knowledge store. Both live inside the MCP server. Only a call that needs the live game continues down.

**2. The MCP server turns it into Lua (HTTP).** A live read or action means running Lua inside the game. The MCP server's `BridgeManager` has two paths ([mcp-server/bridge.md](mcp-server/bridge.md)):

- A raw script goes out immediately on a fast path.
- A named function call is **queued**. A background loop drains the queue in batches of up to fifty and sends each batch as a single HTTP request to the [bridge](bridge-service/overview.md).

Batching is the point. Refreshing knowledge fires many small Lua calls per turn, and bundling them cuts the cost of crossing into the game. If the DLL isn't connected, a queued call is rejected at once rather than hanging.

**3. The bridge frames it onto the pipe (named pipe).** The bridge's Lua manager wraps each call as a `lua_call` message (or `lua_execute` for a raw script) and hands it to the DLL connector ([bridge-service/lua.md](bridge-service/lua.md)). The connector assigns every message an id, records it in a pending-request map with a timeout of 600 seconds by default, and writes it to the Windows named pipe.

Messages are JSON, separated on the wire by the literal delimiter `!@#$%^!`. A batch is several messages joined by that delimiter in one write ([bridge-service/connection.md](bridge-service/connection.md)).

**4. The DLL runs it, but only when safe (main thread).** On the DLL side ([civ5-dll/connection.md](civ5-dll/connection.md)), a dedicated pipe thread reads the bytes off the pipe and drops the parsed messages into a thread-safe incoming queue. The pipe thread never touches game state.

At safe points in the turn loop, the gamecore calls `ProcessMessages` on the main thread. That drains the queue and routes each message by its `type` to a handler: a `lua_call` invokes a registered Lua function by name, a `lua_execute` evaluates a script. The result is packaged as a response tagged with the original id, queued outbound, and written back to the pipe by the pipe thread.

**5. The answer climbs back up.** The bridge connector matches the `lua_response` to its pending request by id, resolves it (or rejects on the response's `success` flag), and returns it through the HTTP reply. The MCP server matches each batched result to its waiting caller and hands the tool its value. The agent's `VoxContext` formats it and feeds it back to the model.

The round trip is complete, and the game was disturbed only when mutating its state was safe.

## Journey 2: the game tells the agents what happened

This direction is a continuous push, not a request/response.

**1. The game emits an event.** As turns play out, the gamecore fires events the connection service cares about, but only because the [civ5-mod](civ5-mod/overview.md) armed the `EVENTS_*` options at activation. Each becomes a `game_event` message with a unique id derived from the turn and a running sequence number, queued outbound and written to the pipe.

If MCP registered a **capture** for that hook, the game first runs it in gameplay Lua and waits for the result, then sends it in the event's `snapshot` field. The snapshot therefore describes the game at the event's moment, even when MCP reads it turns later. A capture that fails sends `snapshotError` with the original event ([capturing state with an event](mcp-server/knowledge/events.md#capturing-state-with-an-event)).

**2. The bridge fans it out.** The bridge connector sees an inbound message that matches no pending request, so it re-emits it by `type`. The event routes pick it up and broadcast it over **Server-Sent Events** to HTTP clients, over a **second outbound named pipe** to local subscribers, or both.

The event pipe separates events with the same `!@#$%^!` delimiter as the DLL pipe. SSE sends each event as its own SSE message, so its JSON data can hold the delimiter text as written. Events are batched on a short time and count window so a busy turn doesn't flood subscribers, and an event with a snapshot is sent alone, right after the events before it ([bridge-service/connection.md](bridge-service/connection.md)).

While each link stays connected, every event arrives whole and in the order the game produced it, however slowly a reader drains. A disconnect at either hop can lose the event being written. Neither hop replays it, and the next connection starts at the next complete event. This is separate from game resync, where the MCP store replaces its event log after a reload or reconnect.

**3. The MCP server consumes and stores it.** The `BridgeManager` subscribes to that feed, preferring the local event pipe and falling back to SSE ([mcp-server/bridge.md](mcp-server/bridge.md)). Each event is validated against its schema, analyzed for visibility (who could see it), and recorded in the knowledge store. Periodic state snapshots fill in the rest. See [how game events are processed](mcp-server/knowledge/events.md) and [what the knowledge store records](mcp-server/knowledge/overview.md).

**4. The agents are notified (MCP).** Render-worthy events and lifecycle changes become MCP notifications pushed to connected clients: `DLLConnected`, `DLLDisconnected`, `GameSwitched`, and per-event render notifications. An agent reacts to a turn completing as it happens instead of polling.

## Journey 3: the game calls out to an agent

A third path runs the other way at the bottom: game Lua invoking an external HTTP endpoint as if it were a local function. This is how an agent exposes a decision point that the game itself triggers mid-turn.

1. An external service registers with the bridge (`POST /external/register`), giving a function name and a URL.
2. The bridge validates it and notifies the DLL, which gains a Lua binding for that name ([bridge-service/lua.md](bridge-service/lua.md)).
3. When the game's Lua later calls it, the DLL sends an external-call message up the pipe.
4. The bridge's external manager looks up the registration, makes an HTTP POST to the URL, and sends the result (or a structured error) back down to the DLL.

The DLL forgets its bindings whenever the pipe drops, so the external manager re-registers everything the moment the connection returns. A bridge restart is invisible to the registered service.

Interactive diplomacy is the largest user of this path. [diplomacy.md](diplomacy.md) traces that specific round trip across every component.

## Pacing: pausing the game for a decision

Reads and events alone don't let an agent take a turn. For that, the game has to wait.

The bridge can pause the game for specific players. When it is an LLM-controlled player's turn, the gamecore holds at a safe point until the decision comes back down, rather than letting the built-in AI act ([civ5-dll/connection.md](civ5-dll/connection.md)).

The same mechanism applies back-pressure. If the MCP server's Lua queue backs up, it pauses the game until it drains, so the game waits for the AI side instead of work piling up ([mcp-server/bridge.md](mcp-server/bridge.md)).

Pause state is per-connection. It resets when the pipe drops, so a crashed or restarted bridge never leaves the game stuck.

## Resilience: every link reconnects

No layer assumes the one below it stays up.

- The DLL is the pipe **server** and waits patiently for a client.
- The bridge is the **sole client**. It reconnects with exponential backoff, indefinitely, replaying its external-function registrations and re-enabling production mode on every reconnect; paused players are cleared when the connection drops ([bridge-service/connection.md](bridge-service/connection.md)).
- The MCP server reconnects its event stream the same way, dropping pending Lua calls with a clear error rather than hanging when the DLL goes away.

So you can restart the game, the bridge, or the MCP server independently, and the stack heals itself.

## Where the exact formats live

This page is the narrative. The precise wire-level reference stays with the bridge service, which owns the pipe format:

- `bridge-service/docs/protocol.md` has sequence diagrams for each flow.
- `bridge-service/docs/message-types.md` covers every JSON message type on the pipe (`lua_call`, `lua_execute`, `game_event`, external calls, registry notifications).
- `bridge-service/docs/event-pipe.md` covers the event-pipe wire format, with a client example.
- `bridge-service/docs/api-reference.md` lists every bridge HTTP endpoint, with request and response shapes.
- `mcp-server/docs/events/` holds the per-event schemas.
