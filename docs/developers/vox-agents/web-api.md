# Web API

The [Agents UI](ui.md) uses the API to control sessions, run chats, and read telemetry and logs.

```
browser (Vue app, vox-agents/ui/)
   │  REST + Server-Sent Events
   ▼
Express backend (src/web/)  ── same Node process ──  agents, registries, telemetry exporter
```

The backend runs **in the same Node process as the agents**. It reads the same in-memory registries and telemetry exporter they use, so there is no network hop between the dashboard and the agents.

## The backend

`src/web/server.ts` starts Express on the configured port (5555 by default, or 5556 if that is taken), serves the built UI from `dist-ui/`, and registers with the process manager for a clean shutdown.

For launchers:

- `POST /shutdown` goes through the normal shutdown flow.
- When `VOX_SHUTDOWN_URL_FILE` is set, the server writes its real shutdown URL to that file after it starts, so a launcher knows the port even after a fallback.

Live data flows over Server-Sent Events. `SSEManager` (`src/web/sse-manager.ts`) tracks connected clients and sends heartbeats so proxies do not close idle streams.

### API groups

| Group | Code | What it does |
| --- | --- | --- |
| Session control | `src/web/routes/session.ts` | List, save, and delete session configs; start a [game session](agents/strategists/game-session.md) in the background; report its status; stop it; list the players and their AI assignments. |
| Agent chat | `src/web/chat/` | List agents, create threads, and run `POST /api/agents/message`, which streams the agent's reply over SSE. |
| Telemetry | `src/web/routes/telemetry.ts` | Find telemetry databases, accept uploads, list live contexts, stream new spans, page through stored traces, and [export a seat's workspace](workspace/store.md#reading-the-store-from-outside). |
| Config | `src/web/routes/config.ts` | Read and write `config.json` and the API keys in `.env`, compare against the defaults, and reload the environment on save. |
| Debug | `src/web/routes/debug.ts` | Log files and the log bundle. See [Debug page](ui.md#debug-page). |

### Agent chat

`src/web/server.ts` mounts the three chat routers from `src/web/chat/`, so start in `src/web/chat/` when working on chat:

| File | Role |
| --- | --- |
| `factory.ts` | Opens a thread against either a live context (an in-game [envoy](agents/diplomacy/envoys.md) chat) or a database path (a [telepathist](agents/diplomacy/telepathist.md) session, with a read-only source connection and its own context). |
| `turn.ts` | Runs one chat turn end to end, and guarantees exactly one final event per saved turn. It does not depend on the transport. |
| `message.ts` | Connects `turn.ts` to SSE. |
| `discovery.ts` | Lists agents and manages thread lifecycle. |
| `deal.ts` | Closing conversations, and deal inspection and actions. |
| `store.ts` | The in-memory thread cache. |
| `enrichment.ts` | Fills in participant identity: civilization, leader, human seat, current turn. |

### Debug routes

Log routes live under `/api/debug` in `src/web/routes/debug.ts` and accept only filenames from the folder listing. Discovery and zip creation live in `src/utils/debug/log-sources.ts` and `log-bundle.ts`, and ini updates in `src/game/civ5-ini.ts`.
