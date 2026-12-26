# mcp-server: Tools

Tools are the only part of the MCP server an agent ever sees. Each tool is a named, schema-validated capability: it declares what it takes in, what it returns, and a description the agent reads to decide when to use it.

## The categories

The registry in `mcp-server/src/tools/index.ts` holds the MCP tool factories. Each group answers a different kind of question and reaches a different subsystem.

| Category | Answers | Reaches |
| --- | --- | --- |
| **General** | utilities that don't fit elsewhere | varies |
| **Database-query** | "what does this game thing do?" | the [game database](database/overview.md) |
| **Knowledge-query** | "what is happening in _this_ game right now?" | the per-game [knowledge store](knowledge/overview.md) |
| **Action** | changes the game rather than reads it | the AI, the knowledge store, or the game itself |
| **Direct control** | shows what a human player sees | the game ([direct-control.md](direct-control.md)) |
| **Newspaper publication** | stores and retrieves issues and checkpoints | the [newspaper archive](../vox-agents/newspaper/editorial/live.md#newspaper-publication-tools) |
| **Game control** | paces the game | the bridge's pause controls ([bridge.md](bridge.md)) |

**General tools** are the three utilities: `search-database`, which fuzzy-searches the game-database tools and reranks the combined results; `call-lua-function`, which calls a Lua function the game mod has registered, passing structured arguments; and `lua-executor`, which runs a raw Lua script in the game. `lua-executor` is the escape hatch when no purpose-built tool exists. Because it can run anything, it is a trust boundary, discussed in [influence.md](influence.md).

See [database queries](database/overview.md#database-query-tools) for the searchable catalogues and the full-report contract.

**Knowledge-query tools** read the per-game knowledge store: recent events, player summaries, diplomatic opinions, cities, victory progress, available strategic options, and diplomatic transcripts and draft deals. Their answers are already filtered by what the asking player can see. The state reports and the two event tools read only what the store recorded, at a [read bound](#recorded-reports).

**Action tools** divide into four kinds:

- Some steer the AI: set strategies, flavors, personas, diplomatic relationships, next research, next policy. These are the subject of [influence.md](influence.md).
- Some record agent decisions into the knowledge store: `set-metadata`, `relay-message`, `keep-status-quo`.
- The **deal tools** (`append-message`, `enact-agent-deal`, `reject-agent-deal`, and their read-side counterparts `read-transcript` and `inspect-deal`) carry agent-to-agent negotiation and turn an agreed draft into a real in-game deal. `inspect-deal` also reports the pair's war status as a field pair, `atWar` and `warLockTurns` (the turns peace stays locked out between them). The full round trip is [diplomacy.md](../diplomacy.md).
- Two push content at a human watching the game: `post-notification` raises a native in-game notification, and `present-decision`, used by the [human-control mode](../vox-agents/agents/strategists/human-control.md), pushes the current option landscape into the in-game decision panel.

**Game-control tools** (`pause-game`, `resume-game`, `set-production-mode`) do not change the game world at all. They change when it runs, which is how an agent buys itself time to think. `set-strategist` marks a player as run by a strategist. The mark is not saved with the game and counts only while the client that set it stays connected.

**Direct-control tools** show what a player could see on screen. [direct-control.md](direct-control.md) lists them and their rules.

## Recorded reports

The five state reports (`get-players`, `get-cities`, `get-options`, `get-military-report` and `get-victory-progress`) and the two event tools (`get-events` and `get-diplomatic-events`) read the newest safe recorded point when each call starts. They never ask the game for observations and never write. Successive calls can see newer data. Their ordinary filters, such as player visibility and event ranges, remain available. [The knowledge guide](knowledge/overview.md#recorded-reports) explains how each report picks its sections.

`get-decision-reports` is a read-only refresh for active strategists. It takes `PlayerID`, `Mode` (as in `get-options`) and `After` (exclusive event ID). It selects the player's latest completed own turn end, even if another seat or the round finished later. It returns `{ GameID, Timeline, CheckpointID, Reports }`, with the five state reports and consolidated `get-events` keyed by tool name. Events end at that completion. The strategist checks the returned identity against its turn notice before using the picture. Only this refresh supplies the own-turn control flags in options. Vox Agents keeps this tool out of model tool lists.

`get-report-context` takes no input and reports `{ GameID, Timeline, CheckpointID, EventID }` for connection verification and the current recorded heads. `Timeline` identifies the verified game connection, new for every connection, including after an MCP restart. `CheckpointID` is the newest fully processed `PlayerDoneTurn` of any player, even one whose capture failed. `EventID` is the newest fully processed and stored ordinary event. Either is `-1` when there is none, and synthetic messages never count. Both stay below a reload's turn until replayed events arrive. These identities describe data returned by MCP; report calls do not accept them as selectors.

A report that cannot be served returns a tool error whose text starts with a code:

| Code | When |
| --- | --- |
| `NO_PICTURE` | No verified game is connected, a decision refresh has no own completion, or there is no usable required recorded section. Ordinary event tools can answer before the first turn end. |
| `TIMELINE_MISMATCH` | The game connection changed or an earlier reload lowered the readable ceiling during the call. Verify the current connection before continuing. |

Each successful state report carries a required integer `_Turn`, the turn of the oldest recorded section it used. A report that fell back to an earlier turn end for one section is labeled with that earlier turn. `get-players`, `get-cities` and `get-military-report` keep their player, owner and zone keys beside it, so a consumer splits `_Turn` off before reading the keys. Each tool module exports its clean report type, such as `PlayersReport`, and the wire type with `_Turn`, such as `PlayersWireReport`. `splitReportTurn` in [`report-wire.ts`](../../../mcp-server/src/tools/knowledge/report-wire.ts) separates them and accepts older recordings without `_Turn`. Event tools keep their existing shape.

## How a tool is built

Every tool extends the abstract class `ToolBase` (`mcp-server/src/tools/base.ts`), directly or through one of the specialized bases below. A tool declares four things (a name, a description, an input schema, and an output schema) plus an `execute()` method that does the work.

The schemas are written with [Zod](https://zod.dev), so they serve double duty. They validate inputs and outputs at runtime, _and_ they generate the TypeScript types and the MCP protocol documentation the agent reads. Every schema field carries a `.describe()` string for exactly this reason.

Tools without a shared shape extend `ToolBase` directly. Four abstract bases also live in `mcp-server/src/tools/abstract/`, each capturing a recurring pattern:

| Base class | What it provides |
| --- | --- |
| `DatabaseQueryTool` | fuzzy matching over cached summaries |
| `ActionTool` | the shared shape of a Lua-backed state change |
| `LuaFunctionTool` | loading and running a Lua script through the bridge |
| `DynamicEventTool` | injecting a synthetic event into the knowledge store |

- **`DatabaseQueryTool`** backs the database-query tools. A subclass implements two methods: one returns a cached summary list of all items, the other fetches the full detail of a single item. The base class handles fuzzy matching over the summaries and automatically returns full detail when a search narrows to exactly one result. So the agent gets a list when browsing and a complete answer when specific. A `Detailed` input returns the full report for every result instead of summaries, and fails with an `Error` if any of them can't be fetched. Tools that name a tooltip kind (`get-unit`, `get-building`, `get-technology`, `get-project`) put the in-game tooltip in `Help` on full reports, fetched from the game through the bridge; see the [game database guide](database/overview.md). A `formatItem` hook lets a subclass clean an item after localization, and `get-policy` uses it with `formatPolicyHelp`.
- **`LuaFunctionTool`** backs tools that run Lua in the game. The subclass points at an inline script, or at one or more `.lua` files in `mcp-server/lua/` that are joined, and declares the arguments that script expects. The base class handles loading and executing it through the bridge. See [bridge.md](bridge.md).
- **`ActionTool`** extends `LuaFunctionTool` and is the shared base for the whole steering family: `set-strategy`, `set-persona`, `set-relationship`, `set-flavors`, `unset-flavors`, `set-research`, `set-policy`, and `keep-status-quo`. On top of the Lua plumbing it adds what every state change needs, including the recorded source turn. This is the base [influence.md](influence.md) is built around.
- **`DynamicEventTool`** backs tools that write a synthetic event into the knowledge store. The subclass names the event type and builds its payload. The base class then computes visibility itself, in TypeScript, rather than asking the game: it grants full visibility to the tool's explicit `PlayerID` or `VisibleTo` argument and none to anyone else. That is not the same analysis real events get, and the difference matters; see [event processing](knowledge/events.md). `relay-message` is currently the only tool on this base.

The framework covers tools and nothing else: the server defines no MCP resources, and nothing in `mcp-server/src` registers any, despite a stale comment in `server.ts` that mentions resource registration.

## Registration and lifecycle

Tools are not instantiated eagerly. `mcp-server/src/tools/index.ts` holds a registry of factory functions, one per tool. The server constructs each tool lazily on first initialization, then caches the instance and shares it across every client connection.

Adding a tool therefore means two steps:

1. Write its class in the right `src/tools/` subdirectory.
2. Add its factory to the registry in `src/tools/index.ts`.

From there it is exposed automatically to every connecting agent. See the [MCP test tiers](../testing.md#mcp-server-both-transports) for testing its contract through a client.

Because tool instances are shared across connections, they hold no per-client state. Anything game-specific lives in the managers (database, knowledge, bridge) they call into, which keeps every agent looking at the same consistent game.

PlayerID constraints vary by tool. Most major-civ tools accept 0-21 (`MaxMajorCivs - 1`). Transcript IDs are integers at least `-1`, the observer sentinel; archival writes also validate major civilizations and real observer slots. `set-relationship` accepts nonnegative IDs with no schema upper bound. `post-notification` accepts recipients 0-63 (`MaxPlayers - 1`), including observer slots.

## General tools

| Tool | Description | Key Input |
| --- | --- | --- |
| `lua-executor` | Executes raw Lua scripts in game context via Bridge Service | `Script`: string, `Description?`: string, `Target?`: `"gameplay"` or `"client"` (default `"gameplay"`) |
| `call-lua-function` | Calls a Lua function registered by the game mod with structured arguments | `Name`: string, `Args`: array, `ExpectedGameID?` |

## Action tools

Lua-backed steering tools and `post-notification` return `Success`, optional `Result`, and optional `Error` (`Code`, `Message`, optional `Details`). The eight steering tools share `Turn?`, defaulting to `-1` for the current turn. `set-metadata` and `present-decision` return plain booleans.

| Tool | Purpose | Key inputs |
| --- | --- | --- |
| `set-strategy` | Set grand, economic, and military strategies by name | `PlayerID`, `GrandStrategy?`, `EconomicStrategies?`: string[], `MilitaryStrategies?`: string[], `Rationale` |
| `set-persona` | Set any of 26 diplomatic personality fields, clamped to 1-10 | `PlayerID`, optional persona fields, `Rationale` |
| `set-relationship` | Set additive modifiers toward another major civ; positive values mean friendlier intent | `PlayerID`, `TargetID`, `Public?`, `Private?`, `Rationale` |
| `set-flavors` | Set [advertised flavor names](influence.md#flavor-catalog), clamped to 0-100, and optional grand strategy | `PlayerID`, `GrandStrategy?`, `Flavors?`: record, `Rationale` |
| `unset-flavors` | Clear custom flavors and revert to defaults | `PlayerID` |
| `set-metadata` | Set a metadata key-value pair | `Key`, `Value`: strings |
| `set-research` | Set the next technology by name; `None` clears it | `PlayerID`, `Technology`, `Rationale` |
| [`set-policy`](#set-policy) | Queue a policy, branch, or tenet by name. A first tenet chooses an ideology through a separate queue. | `PlayerID`, `Policy`, `Rationale` |
| `keep-status-quo` | Reapply strategy or flavors with a rationale | `PlayerID`, `Mode?`: "Flavor" or "Strategy" (default), `Rationale` |
| [`relay-message`](#relay-message) | Store a report for a leader | Source, recipient, report, memo |
| [`append-message`](#append-message) | Archive a transcript message | Endpoints, speaker, type, content |
| [`enact-agent-deal`](#enact-agent-deal) | Enact a proposal and record its outcome | Proposal ID, optional acceptance details |
| [`reject-agent-deal`](#reject-agent-deal) | Reject or retract a proposal | Endpoints, proposal ID, speaker |
| [`post-notification`](#post-notification) | Post a native notification | Recipient, headline, body, optional counterpart |
| [`present-decision`](#present-decision) | Deliver options to the human-control panel | Player, optional turn |

`Public` and `Private` default to zero. Their documented range is -100 to 100; the tool accepts numbers without enforcing that range. See [diplomatic influence](../../../mcp-server/docs/influence/diplomacy.md) for persona fields and their DLL fields.

The five combat flavors (`Risk`, `Occupation`, `Attrition`, `HoldCity`, `HoldGround`) use the same 0-100 scale. When either the Vox Deorum Tactical Search game option or the `VOX_TACTICAL_FLAVORS` row enables them, `get-flavors` and Flavor mode `get-options` list them and `set-flavors` accepts them.

### set-policy

Pass a name from `get-options` as `Policy`. A first-tenet pick selects its ideology when the game unlocks it and leaves the next policy queued. `None` clears the normal policy slot. To replace a queued first tenet, choose a different one. Once the player has an ideology, submit its tenets as normal policy choices using the current options.

### relay-message

Stores a report visible to the receiving leader. Returns `Success` with `EventID`, or an `Error`.

| Input | Contract |
| --- | --- |
| `PlayerID`, `FromPlayerID` | Recipient and source, 0-21. |
| `AboutPlayerIDs?` | Subject IDs, 0-21; omitted or empty means no subjects. |
| `Message` | `Diplomatic`, `Intelligence`, or `Rumor`. |
| `Content` | 1-4000 characters. |
| `Confidence` | 0-9. |
| `Importance` | 0-9; 7+ interrupts important-event pacing. |
| `Categories` | Array containing any of `Diplomacy`, `Military`, `Economy`, `Others`; may be empty. |
| `Memo` | 1-500 characters. |
| `MemoBy?` | `analyst` (default) or `diplomat`; sets memo attribution. |

Subject IDs are stored separately and resolved to names in formatted diplomatic history.

### append-message

Appends an archival transcript message and returns its canonical stored fields. Terminal answers (`deal-accept`, `deal-enacted`, `deal-reject`) must use the transactional tools below.

| Input | Contract |
| --- | --- |
| `PlayerAID`, `PlayerBID`, `SpeakerID` | Endpoints must differ; the speaker belongs to the pair. Supports observer endpoints. |
| `PlayerARole?`, `PlayerBRole?` | Endpoint roles; required except for the -1 observer sentinel. |
| `MessageType`, `Content` | Message type and free-text body. |
| `Payload?` | Metadata; proposals and counters require `Deal`. |
| `Turn?`, `ExpectedGameID?` | Optional turn and active-game identity guard. |

### enact-agent-deal

Enacts a stored proposal and records acceptance and enactment in one serialized store transaction.

| Input | Contract |
| --- | --- |
| `ProposalMessageID` | Proposal or counter to enact. |
| `Deal?` | Optional complete deal; its terms must match the stored proposal. |
| `AccepterID?` | Defaults to the proposal's recipient. |
| `Content?` | Optional acceptance line. |

Returns record IDs, full `AcceptRow`/`EnactedRow` projections, and `AlreadyEnacted`/`Enacted` status. A repeat returns the existing enactment without new writes. A moved proposal state returns `Conflict` with reason `superseded`, `answered`, or `wrong-recipient`; enactment does not run.

### reject-agent-deal

Rejects or retracts an open proposal transactionally. Either endpoint may reject; the proposer doing so retracts it.

| Input | Contract |
| --- | --- |
| `PlayerAID`, `PlayerBID` | Expected conversation endpoints. |
| `ProposalMessageID`, `SpeakerID` | Proposal to reject and the endpoint speaking. |
| `Content?`, `ExpectedGameID?` | Optional rejection line and active-game identity guard. |

Returns `rejected` or `already-rejected` with the exact durable `Row`; a repeated rejection by the same speaker creates no second row. A `conflict` has reason `not-found`, `not-a-proposal`, `superseded`, `rejected-by-other`, or `answered`.

### post-notification

Posts a native in-game notification. Its bridge envelope's `Result` is `true` when Civ V creates it and `false` when Civ V rejects it.

| Input | Contract |
| --- | --- |
| `PlayerID` | Integer recipient, 0-63, including observer slots. |
| `CounterpartID?` | Integer major civ, 0-21, different from `PlayerID`. |
| `Summary` | Nonblank, 1-200 characters; uses the highlighted headline style. |
| `Message` | Nonblank, 1-2000 characters; truncated to 400 including `...`. |

With a counterpart, clicking opens the conversation; otherwise it shows the message in a dialog. Notifications for a seat currently controlled by a pinned observer are redirected to that observer, since Civ V displays notifications for the active player.

### present-decision

Presents the newest recorded Flavor-mode options, as `get-options` reads them without a bound, to the in-game human-control panel. The panel receives the clean report without `_Turn`. Returns whether delivery succeeded.

| Input      | Contract                         |
| ---------- | -------------------------------- |
| `PlayerID` | Human strategist's player, 0-21. |
| `Turn?`    | Defaults to the current turn.    |

## Game control tools

| Tool | Description | Key Input |
| --- | --- | --- |
| `pause-game` | Pause the game during a specific player's turn | `PlayerID` (0-21) |
| `resume-game` | Resume the game during a specific player's turn | `PlayerID` (0-21) |
| `set-strategist` | Set or clear the player's strategist mark in the DLL. Returns whether the update succeeded. The mark is live and does not persist in saves. | `PlayerID` (0-21), `Active`: boolean |
| `set-production-mode` | Enable or disable the DLL's production mode (AI turn cooldown); returns whether the bridge update succeeded | `enabled`: boolean |


## Diplomacy queries

| Tool | Description | Key Input |
| --- | --- | --- |
| `read-transcript` | Read the durable, append-ID-ordered conversation between two endpoints, optionally filtered by message type or speaker role, with optional older-page cursors | `PlayerAID`, `PlayerBID`, `MessageType?`, `Role?`, `BeforeID?`, `Limit?` |
| `inspect-deal` | Inspect a draft deal against live game state: per-item and per-promise legality with reasons, advisory values, advisory promise agreeability factors, each side's tradable range, and the pair's war status (`atWar`, `warLockTurns`) | `PlayerAID`, `PlayerBID`, `ProposedDeal?` |

For paged `read-transcript` calls, `hasMore` and `NextBeforeID` describe the raw ID scan before the optional `Role` filter. A filtered page can therefore contain no messages while `hasMore` is `true`.
