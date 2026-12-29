# Protocol

This page follows a message all the way across the stack: from a language model deciding a turn, down through four components into the running game, and back. It stitches the per-layer connection pages into one narrative. For the exact wire formats, see [Where the exact formats live](#where-the-exact-formats-live). For why the layers are shaped this way, see [architecture.md](architecture.md).

The chain is:

```mermaid
flowchart LR
    A["Vox Agents<br/>runs the model"] <-->|"MCP"| S["MCP Server<br/>game as tools"]
    S <-->|"HTTP and events"| B["Bridge Service<br/>pipe to HTTP"]
    B <-->|"named pipe"| D["DLL<br/>connection service"]
    D <--> G["Game Lua<br/>runs in the game"]
```

The Bridge ↔ DLL hop is a Windows named pipe by default. For a game under Wine with the services running natively on Linux, and for isolated Windows checks, it is loopback TCP on `127.0.0.1` instead, carrying the same messages with the same delimiter; nothing above the bridge changes. TCP mode assumes trusted local processes, and its instance-name check prevents accidental cross-talk between games rather than authenticating anyone ([Loopback TCP](bridge-service/connection.md#loopback-tcp)).

Each hop changes protocol, and each is documented from both ends. The two ends of a link share one format and are meant to be read together:

| Link | Upper end | Lower end |
| --- | --- | --- |
| Agents ↔ MCP | [the agent's tool calls](vox-agents/overview.md) | [MCP tools and notifications](mcp-server/tools.md) |
| MCP ↔ Bridge | [mcp-server/bridge.md](mcp-server/bridge.md) | [bridge-service/lua.md](bridge-service/lua.md) |
| Bridge ↔ DLL | [bridge-service/connection.md](bridge-service/connection.md) | [civ5-dll/connection.md](civ5-dll/connection.md) |

The rest of the page walks three message journeys, then covers pacing, resilience, and where the precise formats live.

## Journey 1: an agent reads or acts on the game

A [strategist](vox-agents/agents/strategists/overview.md) is deciding a turn. To see the board and then act, it calls MCP tools: "what can this player research?", then "set this civ's grand strategy."

**1. The agent calls a tool (MCP).** The agent runs inside a `VoxContext`, connected to the [MCP server](mcp-server/overview.md) as an MCP client over stdio or HTTP. A tool call travels over that connection.

Many reads stop here. Questions about rules ("what does this unit do?") are answered from the game database, and questions about recorded state are answered from the knowledge store. Both live inside the MCP server. Only a call that needs the live game continues down.

**2. The MCP server turns it into Lua (HTTP).** A live read or action means running Lua inside the game. The MCP server's `BridgeManager` has two paths ([mcp-server/bridge.md](mcp-server/bridge.md)):

- A raw script goes out immediately on a fast path.
- A named function call is **queued**. A background loop drains the queue in batches of up to fifty and sends each batch as a single HTTP request to the [bridge](bridge-service/overview.md).

Batching is the point. Refreshing knowledge fires many small Lua calls per turn, and bundling them cuts the cost of crossing into the game. If the DLL isn't connected, a queued call is rejected at once rather than hanging.

**3. The bridge frames it onto the pipe (named pipe).** The bridge's Lua manager wraps each call as a `lua_call` message (or `lua_execute` for a raw script) and hands it to the DLL connector ([bridge-service/lua.md](bridge-service/lua.md)). The connector assigns every message an id, records it in a pending-request map with a timeout of 600 seconds by default, and writes it to the pipe.

Messages are JSON, separated on the wire by the literal delimiter `!@#$%^!`. A batch is several messages joined by that delimiter in one write ([bridge-service/connection.md](bridge-service/connection.md)).

**4. The DLL runs it, but only when safe (main thread).** On the DLL side ([civ5-dll/connection.md](civ5-dll/connection.md)), a dedicated pipe thread reads the bytes, splits them on the delimiter and puts each message, still as text, into a thread-safe incoming queue. The pipe thread never touches game state.

At safe points in the turn loop, the gamecore calls `ProcessMessages` on the main thread. That drains the queue, parses each message and routes it by its `type` to a handler: a `lua_call` invokes a registered Lua function by name, a `lua_execute` evaluates a script. The result is packaged as a response tagged with the original id, queued outbound, and written back to the pipe by the pipe thread. While a leader scene stops the turn loop, [a UI drain](civ5-dll/connection.md#the-ui-thread-drain) takes over.

**5. The answer climbs back up.** The bridge connector matches the `lua_response` to its pending request by id, settles it with the response's `success` flag, and returns it through the HTTP reply. The MCP server matches each batched result to its waiting caller and hands the tool its value. The agent's `VoxContext` formats it and feeds it back to the model.

The round trip is complete, and the game ran the Lua only at a safe point.

## Journey 2: the game tells the agents what happened

This direction is a continuous push, not a request/response.

**1. The game emits an event.** As turns play out, the gamecore fires events the connection service cares about, but only because the [civ5-mod](civ5-mod/overview.md) armed the `EVENTS_*` options at activation. Each becomes a `game_event` message with a unique id derived from the turn and a running sequence number, queued outbound and written to the pipe.

If MCP registered a **capture** for that hook, the game first runs it in gameplay Lua and waits for the result, then sends it in the event's `snapshot` field. The snapshot therefore describes the game at the event's moment, even when MCP reads it turns later. A capture that fails sends `snapshotError` with the original event ([capturing state with an event](mcp-server/knowledge/events.md#capturing-state-with-an-event)).

**2. The bridge fans it out.** The bridge connector re-emits every message that is not a response, by `type`. The event routes pick up game events and broadcast them over **Server-Sent Events** to HTTP clients, over a **second outbound named pipe** to local subscribers, or both.

Events are batched on a short time and count window so a busy turn doesn't flood subscribers, and an event with a snapshot is sent alone, right after the events before it ([the event pipe](bridge-service/connection.md#the-event-pipe)).

While each link stays connected, every event arrives whole and in the order the game produced it. A disconnect at either hop can lose the event in flight, and nothing replays it ([when an event never arrives](bridge-service/connection.md#when-an-event-never-arrives), [delivery to subscribers](../../bridge-service/docs/event-pipe.md#delivery)).

**3. The MCP server consumes and stores it.** The `BridgeManager` subscribes to that feed, preferring the local event pipe when it is enabled and falling back to SSE ([mcp-server/bridge.md](mcp-server/bridge.md)). Apart from a few no-op events it drops, each event is validated against its schema, analyzed for visibility (who could see it), and recorded in the knowledge store. State snapshots that the game captures at turn ends fill in the rest. See [how game events are processed](mcp-server/knowledge/events.md) and [what the knowledge store records](mcp-server/knowledge/overview.md).

**4. The agents are notified (MCP).** A fixed list of events becomes MCP notifications pushed to connected clients: finished turns and victory; `DLLConnected`, `DLLDisconnected`, `PlayerLeftGame` and `GameSwitched`; human-decision, diplomacy and newspaper requests; and render cues. An agent reacts to a turn completing as it happens instead of polling.

## Journey 3: the game calls out to a service

A third path runs the other way at the bottom: game Lua invoking an external HTTP endpoint through `Game.CallExternal`. An outside service can use it to offer a decision point that the game itself triggers mid-turn. No shipped component uses it today. [Interactive diplomacy](diplomacy.md) uses broadcast events and registered Lua functions instead, so the game never blocks on a model run.

1. The service registers with the bridge (`POST /external/register`), giving a function name, a URL and an `async` flag.
2. The bridge validates it and notifies the DLL, which adds the name to those `Game.CallExternal` can reach ([bridge-service/lua.md](bridge-service/lua.md)).
3. When the game's Lua later calls it, the DLL sends an external-call message up the pipe.
4. The bridge's external manager looks up the registration, makes an HTTP POST to the URL, and sends the result (or a structured error) back down to the DLL.

A restarted game has no names registered, so the external manager re-registers everything each time the connection returns. A restarted bridge loses its registrations, which live in memory, so the service must register again.

## Pacing: pausing the game for a decision

Reads and events alone don't let an agent take a turn. For that, the game has to wait.

The bridge can pause the game for specific players. When an LLM-controlled player's turn ends, the agent framework registers a pause for that player, refreshes the game state and checks whether a decision is due ([player loop](vox-agents/agents/strategists/player-loop.md)). If none is, it keeps the current settings and releases the pause; otherwise the strategist decides first. If the pause is still active when the player's next turn begins, the gamecore holds off turn advancement and automoves until it is released. Bridge messages are still processed, so reads and actions keep working ([civ5-dll/connection.md](civ5-dll/connection.md#flow-control-and-game-pacing)).

A second, whole-game pause applies back-pressure. If the MCP server's Lua queue backs up, it has the bridge hold a named Windows mutex that the game watches until the queue drains, so the game waits for the AI side instead of work piling up ([mcp-server/bridge.md](mcp-server/bridge.md#pacing-the-game-under-load)). A native Linux bridge [cannot hold that mutex](bridge-service/connection.md#manual-pause-on-linux).

Per-player pause and the AI-turn cooldown (production mode) reset when the pipe drops, so a crashed bridge never leaves a player stuck. The whole-game pause belongs to the bridge process, so a dropped pipe alone does not release it. The MCP server asks for a resume when its queue drains, and again when it starts.

## Resilience: every link reconnects

No layer assumes the one below it stays up.

- The DLL is the pipe **server** and waits patiently for a client.
- The bridge is the **sole client**. It reconnects with exponential backoff, indefinitely, replaying its external-function registrations and re-enabling production mode on every reconnect; paused players are cleared when the connection drops ([bridge-service/connection.md](bridge-service/connection.md#reconnection)).
- The MCP server retries its event stream every second, and drops pending Lua calls with a clear error rather than hanging when the DLL goes away ([staying connected](mcp-server/bridge.md#staying-connected)).

So you can restart the game, the bridge, or the MCP server independently, and the stack reconnects itself. The exception is an external service's registration, which it repeats after a bridge restart.

## Where the exact formats live

This page is the narrative. The precise wire-level reference stays with the bridge service, which owns the pipe format:

- [Protocol flows](../../bridge-service/docs/protocol.md) has sequence diagrams for each flow.
- [Message types](../../bridge-service/docs/message-types.md) covers every JSON message type on the pipe (`lua_call`, `lua_execute`, `game_event`, external calls, registry notifications).
- [Event pipe](../../bridge-service/docs/event-pipe.md) covers the event-pipe wire format, with a client example.
- [API reference](../../bridge-service/docs/api-reference.md) lists every bridge HTTP endpoint, with request and response shapes.
- [Per-event pages](../../mcp-server/docs/events/md/) describe each game event and are written from the DLL's hook calls. The [event schemas](mcp-server/schemas/events.md) define the payloads the server accepts.
