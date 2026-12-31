# Web API

The [portal](ui.md) uses the API to control sessions, run chats, and read telemetry and logs.

```
browser (Vue app, vox-agents/ui/)
   │  REST + Server-Sent Events
   ▼
Express backend (src/web/)  ── same Node process ──  agents, registries, telemetry exporter
```

The backend reads the agents' in-memory registries and telemetry exporter directly, so there is no network hop between the portal and the agents.

## The backend

`src/web/server.ts` starts Express on the configured port (5555 by default, with a Windows-assigned free port on collision under the Windows launcher and the next port for direct starts), serves the built UI from `dist-ui/`, and registers with the process manager for a clean shutdown.

The server listens on `127.0.0.1` only, and its CORS policy allows only loopback browser origins. The guard in `src/web/loopback.ts` answers 403 on `/api`, `/shutdown` and the newspaper routes unless the Host is `localhost`, `127.0.0.1` or `::1` and the Origin, when the request has one, is a loopback origin. A launcher can call `POST /shutdown` without an Origin header, but its Host must still be one of those loopback names.

Server-level endpoints:

- `GET /api/health` reports the service version, uptime, number of log stream clients, the bound port, and when the player last quit Civ V. After a quit, the portal opens in the browser if no page asked for health in the last 75 seconds.
- `GET /api/logs/stream` streams log messages over Server-Sent Events.
- `POST /shutdown` goes through the normal shutdown flow.
- When `VOX_SHUTDOWN_URL_FILE` is set, the server writes its real shutdown URL to that file after it starts, so a launcher knows the port even after a fallback.

Live data flows over Server-Sent Events. `SSEManager` (`src/web/sse-manager.ts`) carries the log stream and sends a heartbeat every 5 seconds so proxies do not close it. Chat replies and telemetry spans open their own streams.

### API groups

| Group | Code | What it does |
| --- | --- | --- |
| Session control | `src/web/routes/session.ts` | List, save, and delete session configs; report [what a new game can use](ui.md#starting-a-game) (`GET /api/session/options`), which never starts a build; start a [game session](agents/strategists/game-session.md) in the background from a saved setup, asking first [when Civ V is already open](#starting-while-civ-v-is-open); [switch the running game](#saving-and-switching-setups) to another setup; report its status; pause, resume, or stop it; list the players and their AI assignments; [list the leaders the player can talk to](#leaders-without-spoilers). |
| Agent chat | `src/web/chat/` | List agents, create threads, and run `POST /api/agents/message`, which streams the agent's reply over SSE. |
| Telemetry | `src/web/routes/telemetry.ts` | Find telemetry databases, accept uploads, list live contexts, stream new spans, page through stored traces, and [export a seat's workspace](workspace/store.md#reading-the-store-from-outside). |
| Config | `src/web/routes/config.ts` | Read and write `config.json` (saved as the difference from the defaults) and the API keys in `.env`, and reload both on save. A save returns a 400 naming the key, and writes nothing, when `.env` cannot hold its value as entered. Also reports whether setup is done, discovers models from providers, and starts Codex and Claude Code sign-in. |
| Debug | `src/web/routes/debug.ts` | Log files, the Civ 5 logging switch, and the log bundle. See [Debug routes](#debug-routes) and [Debug page](ui.md#debug-page). |
| Newspaper | `src/newspaper/` | Mounted by `server.ts`: the reader at `/newspaper` and `POST /api/newspaper/export` ([reader and renderer](newspaper/reader/renderer.md#service-and-cache)), `/api/newspaper/game` and `/api/newspaper/past` ([papers of the running game and of past games](#newspapers-without-spoilers)), `/api/newspaper/replay` ([replay](newspaper/editorial/replay.md#source-storage-and-api)), `/api/newspaper/desk` ([Writing Desk](newspaper/editorial/writing-desk.md)), and `POST /api/debug/newspaper/show`. |

### Starting while Civ V is open

`POST /api/session/start` takes a saved setup's `name`, a `gameMode` (`start` for a new game, or `wait` to open Civ V and follow the player), and the player's answer about an open Civ V as `openGame`. Without an answer, it looks at the game first:

| Civ V | `start` | `wait` |
| --- | --- | --- |
| Closed | Starts | Starts |
| In a game with VD's mods, or opened by VD | 409, `reason: "open"` | Joins it |
| Open otherwise, for example from Steam | 409, `reason: "open"` | 409, `reason: "openWithoutMods"` |

An unknown setup gets a 404. A setup whose settings, seats, seeds or repetition cannot be played gets a 400 before any of this, and so does `wait` with a setup that only watches. `wait` plays one session, so it ignores `repetition` and the per-player `difficulty` and `tacticalInference`, which only new games can use. Models and prompts are checked only once the session starts, after Civ V has closed. A 409 with a `reason` starts nothing. Ask the player, then repeat the request with one of these:

- `openGame: "close"` asks Civ V to close and waits up to 30 seconds, never forcing it. Send the refusal's `pid` back as `openGamePid`. If another Civ V has opened since, the player is asked again. If it stays open, the answer is a 409 without a `reason`.
- `openGame: "join"` keeps it open. A `start` cannot join, so it gets a 400.

A successful start answers with `joined`, which is true when it joined an open Civ V, and `inGame`, which is true when a game was already loaded there. When another portal controls the game, the 409 names that portal. A second start gets a 400 until the first one's last game ends.

### Saving and switching setups

`POST /api/session/save` writes a setup and answers with its `name`. With `automatic: true`, which the **New setup** questions use, it returns the saved setup with the same content if there is one. Otherwise it saves a new one under the first free name, such as "3 LLM leaders 2", and never overwrites a setup.

`POST /api/session/setup` takes `{ "gameID": "...", "name": "Weekend" }` and records that setup for the running game. The session keeps its current setup until the game is opened again, and the status reports the new one's ID as `nextSetup`. It answers 409 when that game is not the one running and ready, so an outdated page cannot change another game, and 400 for a setup that `wait` would refuse. `POST /api/session/stop` takes an optional `gameID` for the same reason.

`POST /api/session/stop` ends the current game and the ones that would follow it. It also stops a start in progress and the next game between two of them, and answers 404 only when nothing is running. A game of a rotating setup stopped before Civ V launches counts as no failed attempt. While a started game has no session yet, `/api/session/status` reports `starting: true`, and Play shows that it waits, with a **Stop** button.

In a rotating setup, other VD processes can hold every remaining game. The console waits for one, and a start from this route fails at once with that reason as `failure` in `/api/session/status`. It first takes back games held by a VD process on this computer that no longer exists, without counting a failed attempt.

### Leaders without spoilers

`GET /api/session/leaders` lists the other living major civilizations for the Chat page, with the running `gameID` and `turn`. The person's own civilization comes separately as `you`. That is the human strategist's seat, or player 0 in a game the person plays. When they only watch, there is no `you` and every leader is named.

```json
{ "playerID": 1, "met": true, "name": "Polynesia", "leader": "Kamehameha", "contextId": "...-player-1", "lastTurn": 118 }
{ "playerID": 5, "met": false, "contextId": "...-player-5" }
```

A civilization the player has not met has no name, so the page cannot reveal it by accident. The page asks `GET /api/session/players-summary?everyone=true` only after the player chooses to see a name. `contextId` is missing when no agent can answer for the leader. `lastTurn` is the turn of the last saved message with the player.

`GET /api/session/players-summary` serves the **Players** window on Play. It returns the data of each major civilization in `players`, and the IDs of those the player has not met in `unmet`. Unmet ones are missing from `players` unless the request has `everyone=true`. The data of a met civilization is complete, so its relationships can still name an unmet one. The window does not show those. When the person only watches, `unmet` is empty.

Both routes answer 404 without a session, and 409 until a game is loaded and its first turn is recorded. They also answer 409 while the session switches to another game, because the player's seat is not known until then.

### Newspapers without spoilers

`src/newspaper/library/` serves the portal's Newspaper page. `<papers>` below stands for `/api/newspaper/game/papers/:playerID` in the running game, or `/api/newspaper/past/:gameID/papers/:playerID` in a past one.

| Route | Returns |
| --- | --- |
| `GET /api/newspaper/game` | The running `gameID` and `turn`, the person's civilization as `you`, and each living civilization's paper. |
| `GET /api/newspaper/past` | The recorded games except the running one, last played first. They come from the MCP server's `data/` and `archive/` folders. |
| `GET /api/newspaper/past/:gameID` | One past game and its papers. |
| `GET <papers>` | One paper's issues, newest first. |
| `GET <papers>/issues/:issueId` | One issue document. The issue ID contains slashes, so encode it. |
| `POST <papers>/build` | Past games only. Starts building a paper from the recording and answers 202. Read the game again to follow `build.progress`, from 0 to 1. |

```json
{ "playerID": 0, "met": true, "readable": true, "name": "Greece", "latest": { "issueId": "...", "turn": 119, "title": "The Gathering Place", "headline": "Brazil enters Golden Age" } }
{ "playerID": 5, "met": true, "readable": false, "name": "China" }
{ "playerID": 1, "met": false, "readable": false }
```

A paper is `readable` under the same [rules as in the game](newspaper/reader/in-game.md). The server leaves out the headline of any other paper, and the name of an unmet civilization. Such a paper answers 403 unless the request has `reveal=true`, which the page sends only after the person chooses to see it. A person who only watches can read everything.

A past game is finished once it has a recorded victory, and then hides nothing. Any other past game keeps the rules it had on its last turn. The running game answers 409 under `/past`, so its secrets stay with the rules of play.

A paper with `build` was not saved during the game. `PaperBuilds` replays the recording into `temp/newspaper/past-games-v<schema version>.sqlite`, one paper at a time. A build that was interrupted by a shutdown continues from its last check when it is asked for again. A paper with neither `build` nor `latest` has nothing to read. That holds for a hidden paper only after `reveal=true`, because its `latest` is left out.

### Checking the Main AI

`GET /api/config/check` answers with `configured`, which is true once a Main AI (`llms.default`) has been chosen. None is shipped. Then it also looks the Main AI up at its provider, and `problem` says why it cannot work: refused or missing credentials, a provider that cannot be reached, a model that is no longer offered, a Codex proxy that cannot start, or a Codex sign-in that waits for the player. There is no `problem` when the check cannot tell, such as after a server error or five seconds without an answer. A model is only called missing when its provider lists no other version of it. Claude Code models, Google models on Vertex AI and local models described in `config.json` are never called missing. Models that a setup names for one leader are not checked. Starting the game reports those.

### Signing in to Codex and Claude Code

Both sign-ins run in the background. The `POST` answers 202 with `{ state }`, and the portal then polls the status route. Response types are in `src/types/api.ts`.

| Route | Does |
| --- | --- |
| `POST /api/config/codex/login` | Starts the [Codex proxy](models/codex.md). |
| `GET /api/config/codex/status` | Returns `state` (`stopped`, `starting` or `ready`), `phase` (`preparing`, `signing-in` or null), the `login` link and code, and `error`. |
| `POST /api/config/claude-code/login` | Downloads the [Claude Code program](models/configuration.md#claude-code-program) if missing, then opens the browser sign-in if the player has none. A repeated call joins the running download, or opens the sign-in page again if it is waiting for the player. |
| `GET /api/config/claude-code/status` | Returns `state` (`stopped`, `preparing`, `signing-in` or `ready`) and `error`. |

### Listing models

`GET /api/config/models` feeds every model list in the portal, and `src/agents/models/catalog.ts` keeps the lists it needs. The answer leaves out the services' credentials:

| Field | Meaning |
| --- | --- |
| `models` | The definitions in `llms`, then the models of every connected service. A saved one has `saved: true`, its config key as `id` and its own options. For example, `careful` can be `openai/gpt-main` with low reasoning. Names that assign a model, such as `default` or `diplomat.small`, are left out. The answer includes embedding and evaluation models, which the UI filters. |
| `defaultModel` | The model LLM leaders use without one of their own. Absent without a Main AI. |
| `connected` | Services with complete credentials that were not refused. ChatGPT, Claude and AWS need no key here, so they count once `llms` uses a model of theirs. |
| `loading` | Services being asked for their list now: a first lookup that takes longer than 5 seconds, or a refresh of the list in this answer. Ask again to wait for them. |
| `failures` | Why a list is missing, one sentence each. |

Each list stays in memory and in `cache/model-catalogs.json`, which holds model names and recommended options. A kept list is returned at once and refreshed in the background when it is over an hour old, or a minute for a local server. A failed refresh keeps it for as long again, unless the service refused the key. The portal also refreshes the lists of all connected services when it starts. Codex is left out of that unless its proxy already runs, because starting the proxy can open a sign-in page. Refreshing a connected Claude Code downloads its program if it is missing, for example after an update.

`POST /api/config` answers 409 when `config.json` exists but cannot be read, because saving would replace it. A new `OPENAI_COMPATIBLE_URL` without a key clears the saved `OPENAI_COMPATIBLE_API_KEY`. When a save changes a service's credentials, its list, any lookup with the old key, and the models verified for game starts are dropped.

`POST /api/config/models` looks up one service with the credentials in the request, for the Setup wizard.

### Agent chat

`src/web/server.ts` mounts the three chat routers from `src/web/chat/`, so start in `src/web/chat/` when working on chat:

| File | Role |
| --- | --- |
| `factory.ts` | Opens two kinds of thread. A **diplomacy thread** is an [envoy](agents/diplomacy/envoys.md) conversation, one per pair of players within a game: opening the same pair again in the same game returns the same thread. Its voice is the agent named in the request's `agentName`, else the target seat's assigned diplomat, else the default diplomat. Whichever agent is chosen must speak only through the send-message tool, or opening the thread fails with HTTP 400. An **ordinary chat** runs against exactly one of a live context or a telemetry database path. The database case is a [telepathist](agents/diplomacy/telepathist.md) session, with a read-only source connection and its own context. |
| `turn.ts` | Runs one chat turn end to end, and guarantees exactly one closing event, `done` or `error`, for each committed turn. It does not depend on the transport. |
| `message.ts` | Connects `turn.ts` to SSE. |
| `discovery.ts` | Lists agents and manages thread lifecycle. |
| `deal.ts` | Closing conversations, and deal inspection and actions. |
| `store.ts` | The in-memory thread cache. Reading a diplomacy thread refreshes its messages from the saved transcript; ordinary chats exist only in the cache. |
| `enrichment.ts` | Fills in participant identity: civilization, leader, human seat, current turn. `ownChat` marks the diplomacy thread the player also sees in Civ V, where the portal hides the AI's reasoning as the game does. |

### Debug routes

`GET /api/debug/launch` reports the bound portal, game, service states and recovery options without scanning log folders. Send its `target` back with `POST /api/debug/retry` and the offered `service`.

`GET /api/debug/exit` reports what an exit can close: a `game` that can be saved, `civ` outside a game, a `headless` game, or `nothing`. Civ V counts only when this portal controls it and Vox Deorum opened it or a game with the mods is in. Send its `launch` and `game` back with `POST /api/debug/exit` and `closeDesktop`. With `closeDesktop`, Civ V saves the game (`src/game/save-game.ts`), then the launch shuts down and ends the Civ V process. Outside a game it only asks Civ V to close. HTTP 202 comes before shutdown drains the web server and gives the `saveName`. When the game cannot be saved, HTTP 409 with `reason: 'saveFailed'` means that nothing was closed, and `withoutSaving` skips the save.

The routes under `/api/debug` in `src/web/routes/debug.ts` report the log files of each source and whether Civ 5 logging is on, turn Civ 5 logging on or off in its `config.ini`, return the last 512 KB of one log file, and stream the log bundle as a zip. A log file request accepts only filenames from the folder listing. Discovery and zip creation live in `src/utils/debug/log-sources.ts` and `log-bundle.ts`, and the `config.ini` updates in `src/game/civ5-ini.ts`.
