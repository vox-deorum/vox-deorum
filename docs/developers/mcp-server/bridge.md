# mcp-server: Bridge Integration

The MCP server has no direct connection to the game. Every exchange with the live game, whether reading state with Lua, listening for events or pausing a turn, goes through the [bridge-service](../bridge-service/overview.md) over ordinary HTTP and a local event stream.

This page is for a developer new to the MCP server code who needs to understand the server's side of that link. `BridgeManager` (`mcp-server/src/bridge/manager.ts`) owns it, and nothing else in the server makes HTTP calls to the bridge.

```mermaid
flowchart TD
    A["Tools and knowledge getters"] --> M["BridgeManager<br/>the server's only bridge client"]
    M --> Q["Lua queue<br/>named function calls, batches of up to 50"]
    M --> S["Raw scripts<br/>one request on the fast path"]
    M --> C["Pause, resume and registration<br/>5-socket fast pool"]
    Q --> B["bridge-service<br/>HTTP API and event feed"]
    S --> B
    C --> B
    B --> D["Game DLL<br/>named pipe"]
    B --> E["Event feed<br/>pipe first, then SSE"]
    E --> M
    M --> K["gameEvent<br/>knowledge manager"]
```

| Job | What the manager does | Section |
| --- | --- | --- |
| Run Lua | Sends a one-off script directly, or queues named calls and drains them in batches. | [Two ways to run Lua](#two-ways-to-run-lua) |
| Keep the game from outrunning the server | Pauses the game when the Lua queue backs up and resumes it when the queue drains. | [Pacing the game under load](#pacing-the-game-under-load) |
| Hold a turn for an agent | Registers a player for auto-pause and toggles production mode. | [Pausing specific players](#pausing-specific-players) |
| Receive game events | Follows the bridge's event feed over the named event pipe or Server-Sent Events (SSE). | [Consuming the event stream](#consuming-the-event-stream) |
| Survive restarts | Reconnects, drops pending calls with a clear error, and reports health. | [Staying connected](#staying-connected) |

## Two ways to run Lua

Reading game state means running Lua inside the game. The manager offers two paths: one for a single script, one for many small named calls.

| Path | Method | How it travels | Used by |
| --- | --- | --- | --- |
| **Raw script** | `executeLuaScript` | One request to the bridge's execute endpoint on the **fast path** (5 sockets); the result comes back with the call. An optional target selects `gameplay` (default) or `client`. | The `lua-executor` tool and any one-off script. |
| **Named function call** | `callLuaFunction` | Queued; the call returns a promise, and a background loop drains the queue in **batches of up to 50 calls** to the bridge's batch endpoint, with each result matched back to its waiting caller. | The getters that refresh knowledge, and the `call-lua-function` tool. |

The queued path is the important one: knowledge getters fire many small Lua calls per turn, and bundling them cuts the per-message overhead of crossing into the game. When the DLL (the C++ game core) is disconnected, a queued call returns a `DLL_DISCONNECTED` failure at once, so callers fail fast instead of hanging.

`LuaFunction` stores the script target chosen at construction or through `fromFile` (default `gameplay`) and sends it when registering and again when re-registering after `INVALID_FUNCTION`, so a failed registration is not retried on another target. It logs registration failures and warns on call failures, except for `DLL_DISCONNECTED` during reloads. The game identity and pregame seed getters return without a second warning on a failed call. A successful reply with no game identity still raises an error, and a successful reply with invalid seed data still produces a warning.

### Choosing a target

Pick the smallest context the script needs. Use `client` when it calls UI or engine services that the client exposes, or when it registers a function those calls must reach. Use the `gameplay` default for scripts that only read or write gameplay state. A script that mixes both takes `client` as a whole, so one operation stays one call.

| Client-targeted script | Reason |
| --- | --- |
| `registerAction`, `setPlayerInfo` and `presentHumanDecision` | The functions fire `LuaEvents` for UI addins. |
| `syncGameIdentity` | The function reads `Modding.OpenSaveData`. |
| `include("VoxDeorumReference")` and `LuaEvents.VoxDeorumNewspaperRegister` | The reference tooltip script and the mod's newspaper screen register UI-side functions. |
| Game transitions and shutdown events, including `Events.LoadScreenClose` and `Events.UserRequestClose` | The scripts reach engine and UI services. |
| Strategic-view entry with `ToggleStrategicView` | The toggle belongs to the client. |

Notifications that only write gameplay state, reports, deals, random seeds, event visibility and `Game.SaveReplay` keep the `gameplay` default.

## Pacing the game under load

The queue also protects the server from getting overwhelmed through **back-pressure**: when the AI side is busy, the game waits for it, so the server never has to drop work or grow memory without bound.

| Mechanism | Value | Effect |
| --- | --- | --- |
| Lua batch | 50 calls | The largest group sent to the bridge in one request. |
| Pause threshold | 25 or more calls still waiting after a batch is pulled | The manager **pauses the game** before sending that batch, so the server can catch up. |
| Resume threshold | Fewer than 25 calls waiting | The manager **resumes** the game. |
| Overflow state | One flag | Pause and resume are tracked together, so the server does not toggle between them on every batch. |
| Fast path | A separate pool of 5 sockets | Carries pause, resume, per-player registration, the production-mode toggle and raw scripts, so a control action does not queue behind pending reads. |
| Standard pool | 50 sockets | Carries everything else, including Lua batches and health checks. |

These mechanisms live in `mcp-server/src/bridge/manager.ts` and `mcp-server/src/bridge/http-client.ts`; [configuration.md](configuration.md#settings-that-are-not-configurable) lists the fixed limits and their source files.

## Pausing specific players

Beyond the queue-driven pause, the manager exposes the bridge's finer pacing controls, which the agent framework uses to take a turn.

| Control | What it does | Tools |
| --- | --- | --- |
| Per-player auto-pause | Registers a player so the game halts whenever that player's turn begins, giving an agent time to decide. Unregistering releases the turn. | `pause-game`, `resume-game` |
| Production mode | Toggles a DLL-side throttle on AI turns. | `set-production-mode` |

Both controls map onto the bridge's pause manager. Their game-side semantics are in [connection.md](../bridge-service/connection.md), and their tool parameters are in [tools.md](tools.md).

## Consuming the event stream

The manager also receives game events. It subscribes to the bridge's event feed, **preferring the local named event pipe** and **falling back to Server-Sent Events**.

| Feed | When it is used | Notes |
| --- | --- | --- |
| Event pipe | First, when `bridgeService.eventPipe.enabled` is on (off by default) | A local named pipe. The setting must match the bridge's own `eventpipe.enabled`; see [configuration.md](configuration.md). |
| SSE | When the pipe errors or is disabled | Served from the bridge's `/events` endpoint. The manager switches to SSE on any pipe error and leaves a working pipe in place. |

Only one feed emits events at a time. When the pipe fails, the manager retires that socket, opens SSE unless it is already open, and keeps retrying the pipe every second. When the pipe connects again, it closes SSE before reading pipe data. A late message, error or close from a retired socket or SSE stream is ignored. Events are not deduplicated by ID, because a reload or replay can reuse IDs.

The manager then handles each message in three steps:

1. **Frame.** Messages on the pipe are separated by a delimiter. One read can carry several events or part of one, and an event with a snapshot can be many megabytes. Each socket's frame reader (`bridge/frame-reader.ts`) scans only new text for the delimiter and joins a message once it is complete. A message left unfinished by a dropped socket is discarded with it.
2. **Parse and handle DLL status.** Each complete message is parsed. A message that fails to parse, or whose handler throws, is logged with its size and skipped without affecting the next one. A `dll_status` message also updates the manager's view of the connection; on disconnect it resets the registered Lua functions, so stale registrations are not reused when the game comes back.
3. **Re-emit.** Every message is emitted as a `gameEvent` for the rest of the server, including any `snapshot` or `snapshotError`. Receipt of an event with either field is logged at info level with its ID, type, outcome and size, never its contents.

What happens to a `gameEvent` next, including validation, visibility analysis and storage, is covered in the [event processing guide](knowledge/events.md).

## Staying connected

The link is expected to drop and recover: the game restarts, a save reloads, the bridge bounces. Recovery is automatic, and the table covers startup, disconnects, health checks and shutdown.

| Situation | What the manager does |
| --- | --- |
| Startup | Sends a resume request in case an earlier run left the game paused. |
| The event stream drops | Schedules a reconnect one second later, trying the event pipe first when it is enabled, then SSE. While SSE stands in for the pipe, the pipe retry repeats every second. The delay is a fixed constant in `bridge/manager.ts`. |
| The DLL disconnects | Drops pending Lua calls with a `QUEUE_DROPPED` error and resumes draining once the connection returns. |
| A health check is requested | Checks the bridge's health endpoint, which reports the bridge's state and whether the DLL behind it is connected. |
| The server shuts down | Stops the queue loop, drops anything still pending, cancels the reconnect timer, disconnects both event streams and releases the HTTP client. |

## Where this sits

Below the MCP server, the bridge is the sole client of the DLL's pipe and the translator between that pipe and HTTP. Its side of the link, including the wire protocol, message types and event-pipe format, is documented in the [bridge-service](../bridge-service/overview.md) folder. [connection.md](../bridge-service/connection.md) and [lua.md](../bridge-service/lua.md) are the direct counterparts to this page, describing the bridge end of the same link. Keep the two sides consistent when you change either one.

The full path, from a tool call here down to the DLL and back, is assembled in [protocol.md](../protocol.md).
