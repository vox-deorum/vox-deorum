# MCP Server Tool Reference

Tools are organized by category and registered in `src/tools/index.ts`.

## Architecture

- All tools extend abstract base classes (`DatabaseQueryTool`, `LuaFunctionTool`, `ActionTool`, `DynamicEventTool`) or `ToolBase` directly
- Factory pattern with lazy loading -- tools instantiated on first server init, cached afterward
- Zod schemas for input/output validation with `.describe()` on each field
- PlayerID constraints vary by tool. Most major-civ tools accept 0-21 (`MaxMajorCivs - 1`). Transcript IDs are integers at least `-1`, the observer sentinel; archival writes also validate major civilizations and real observer slots. `set-relationship` accepts nonnegative IDs with no schema upper bound. `post-notification` accepts recipients 0-63 (`MaxPlayers - 1`), including observer slots.

## General Tools (3)

| Tool | Description | Key Input |
| --- | --- | --- |
| `lua-executor` | Executes raw Lua scripts in game context via Bridge Service | `Script`: string, `Description?`: string |
| `call-lua-function` | Calls a Lua function registered by the game mod with structured arguments | `Name`: string, `Args`: array, `ExpectedGameID?` |
| `search-database` | Fuzzy search across all database tools (techs, policies, buildings, projects, civs, units, flavors) with reciprocal rank fusion reranking | `Keywords`: string[], `MaxResults?`: number (default: 10) |

## Database Query Tools (9)

All extend `DatabaseQueryTool`. Common input: `Search?`: string (fuzzy match), `MaxResults?`: number (default: 20), `Detailed?`: boolean (default: false; return full details for every result). Returns full details automatically when search narrows to a single result.

| Tool | Description |
| --- | --- |
| `get-technology` | Technology info with prerequisites and unlocks, including projects |
| `get-policy` | Policy details, branch information, and any projects the policy unlocks |
| `get-building` | Building specifications and requirements |
| `get-project` | Project cost, prerequisites (technology, policy, finished policy branches, and other projects), era, unique civilization, victory, repeatability, and instance limits |
| `get-civilization` | Civilization traits and leader abilities |
| `get-unit` | Unit statistics, promotions, upgrades |
| `get-economic-strategies` | AI economic strategy info with production/overall flavors |
| `get-military-strategies` | AI military strategy info with production/overall flavors |
| `get-flavors` | Flavor descriptions for AI preference tuning, including the five combat flavors when the game enables them |

## Knowledge Query Tools (14)

| Tool | Description | Key Input |
| --- | --- | --- |
| `get-events` | Recent game events, consolidated by turn with smart grouping | `Turn?`, `Type?`, `After?`, `Before?`, `PlayerID?`, `Original?` |
| `get-diplomatic-events` | Diplomatic events grouped by turn, including relayed reports. `OtherPlayerID` matches report sources, recipients, and subjects; formatted reports include subject names | `PlayerID`, `OtherPlayerID?`, `FromTurn?`, `ToTurn?`, `Formatted?` |
| `get-newspaper-evidence` | [Recorded newspaper evidence](../../docs/developers/vox-agents/newspaper/triggers/facts.md#evidence-the-facts-rely-on) for one receiver. Requires a cutoff before the current turn. | `PlayerID` (0-21), `previousCheckTurn`, `cutoffTurn`, `historyFromTurn?`, `comparisonRange?`: `fromTurn`, `toTurn` |
| `read-transcript` | Read the durable, append-ID-ordered conversation between two endpoints, optionally filtered by message type or speaker role, with optional older-page cursors | `PlayerAID`, `PlayerBID`, `MessageType?`, `Role?`, `BeforeID?`, `Limit?` |
| `inspect-deal` | Inspect a draft deal against live game state: per-item and per-promise legality with reasons, advisory values, advisory promise agreeability factors, each side's tradable range, and the pair's war status (`atWar`, `warLockTurns`) | `PlayerAID`, `PlayerBID`, `ProposedDeal?` |
| `get-players` | Player summary with scores, era, resources, military, and diplomatic opinions | `PlayerID?` (0-21) |
| `get-opinions` | Diplomatic opinions to/from a player with all alive major civilizations | `PlayerID` (0-21), `RevealAll?` |
| `get-cities` | City info from a player's perspective with visibility filtering | `PlayerID?` (0-21), `Owner?` |
| `get-game-settings` | Static game settings (speed, map, difficulty, victory types, etc.). A nonnegative `PlayerID` also requests that player's `YouAre` identity | `PlayerID?` |
| `get-metadata` | Read a metadata value by key from the knowledge store | `Key`: string |
| [`get-options`](#get-options) | Available strategic options, current selections, and live strategist state | `PlayerID` (0-21), `Mode?`: "Flavor" or "Strategy" |
| `summarize-units` | Unit overview grouped by civilization and AI type, with military stats | `PlayerID` |
| `get-military-report` | Military report with units by AI type and tactical zones. Counts nukes and support units (generals, admirals, siege towers) alongside combat units | `PlayerID` (0-21) |
| `get-victory-progress` | Victory progress for all players, filtered by diplomatic visibility | `PlayerID?` (0-21) |

For paged `read-transcript` calls, `hasMore` and `NextBeforeID` describe the raw ID scan before the optional `Role` filter. A filtered page can therefore contain no messages while `hasMore` is `true`.

`get-game-settings` returns general metadata when `PlayerID` is omitted or negative. For a requested player, `YouAre.Name` and `Leader` use the live game's display names, including custom civilization names and multiplayer nicknames, and `YouAre.PlayerID` identifies the player. The civilization's stable `Type` matches optional catalog `Uniques` enrichment and is removed from the returned identity. `PermanentTeammates` comes from cached player information when available. Missing catalog or teammate data preserves the basic identity; an unavailable requested identity returns an explicit tool error.

The optional numeric `GameSpeedMultiplier` is the current game speed's `TrainPercent` divided by 100. Agents use it to scale past-briefing lookback and retain it in recordings for replay. Older metadata without a valid positive multiplier uses the English speed-name lookup, then `1.0`.

Map grid dimensions and wrapping are stored internally for distance calculations. Neither `get-game-settings` nor `get-metadata` exposes them; `MapSize` remains public.

### get-options

`IsStrategist` reports the live strategist mark. `Waiting` lists the choices the game is holding, drawn from `Research`, `Policy`, and `Ideology`. The report omits `Waiting` when no choice is held.

Before the ideology unlock, available first tenets appear in `Options.Policies` with labels such as `Hero of the People (First Tenet of Ideology Order)`. The `Ideology` block appears when the [choice window](influence/forced-choices.md#first-tenet) opens or a first tenet is queued, and after the player adopts an ideology.

| Field | When shown | Value |
| --- | --- | --- |
| `Current` | Whenever `Ideology` is present | The adopted ideology, or `None` before adoption. |
| `FirstTenet` | Before adoption | The tenet queued in the game, or `None`. |
| `Rationale` | Before adoption, when the recorded choice matches the game's queued first tenet | The reason given when the matching tenet was queued. |

## Newspaper Publication Tools (4)

These tools use the active game's knowledge database. A pure observer can read every living major civilization's paper. Other readers can open their own paper and any living major's paper they can access as its master or through a diplomat with at least 800 network points in its recorded capital. The tools check which civilizations are alive in the loaded game and use recorded snapshots through the current turn to check diplomatic access. Only issues with a cutoff before the current turn can be listed or opened.

| Tool | Input | Result |
| --- | --- | --- |
| `save-newspaper-check` | Required `ExpectedGameID`, `PlayerID`, `CutoffTurn`, and `Checkpoint`; optional `Issue` with `IssueID`, `Title`, `ItemCount`, optional `LeadHeadline`, and `Document` | `Saved` is true after one transaction saves the checkpoint and optional issue. The tool rejects a game ID that no longer matches the active game or a second issue for the same paper and cutoff. |
| `get-newspaper-checkpoint` | `PlayerID` | `Checkpoint` and `LastCheckTurn` for the last saved check, even if the check skipped publication or the game has loaded an earlier save. Both are null when there is no saved check. |
| `list-newspaper-issues` | `ReaderID`, optional `AsObserver` and `PaperID` | `Papers` lists each offered paper's `PlayerID`, `Name`, and `Own`, with the reader's paper first. `PaperID` selects the requested paper when offered, or the first offered paper, or null. `Issues` lists `IssueID`, `CutoffTurn`, `Title`, `ItemCount`, and `LeadHeadline`, the headline of the first story on the front page, newest first. `LeadHeadline` is null for issues saved before the headline was stored. |
| `get-newspaper-issue` | `ReaderID`, `PaperID`, `IssueID`, optional `AsObserver` | `PaperID`, `IssueID`, `CutoffTurn`, and `Document`. An unreadable, hidden, or missing issue returns a tool error. |

Paper and receiver IDs are major civilization slots, from 0 through 21. `ReaderID` can also be an observer slot. Only a pure observer supplies `AsObserver`, with the value true. MCP stores the checkpoint, issue document, and issue index, including the lead headline sent with the issue at save time. Vox Agents validates the editorial data.

## Action Tools (15)

Lua-backed steering tools and `post-notification` return `Success`, optional `Result`, and optional `Error` (`Code`, `Message`, optional `Details`). The eight steering tools share `Turn?`, defaulting to `-1` for the current turn. `set-metadata` and `present-decision` return plain booleans.

| Tool | Purpose | Key inputs |
| --- | --- | --- |
| `set-strategy` | Set grand, economic, and military strategies by name | `PlayerID`, `GrandStrategy?`, `EconomicStrategies?`: string[], `MilitaryStrategies?`: string[], `Rationale` |
| `set-persona` | Set any of 26 diplomatic personality fields, clamped to 1-10 | `PlayerID`, optional persona fields, `Rationale` |
| `set-relationship` | Set additive modifiers toward another major civ; positive values mean friendlier intent | `PlayerID`, `TargetID`, `Public?`, `Private?`, `Rationale` |
| `set-flavors` | Set tactical AI preferences, clamped to 0-100, and optional grand strategy | `PlayerID`, `GrandStrategy?`, `Flavors?`: record, `Rationale` |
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

`Public` and `Private` default to zero. Their documented range is -100 to 100; the tool accepts numbers without enforcing that range. See [diplomatic influence](influence/diplomacy.md) for persona fields and the current `DiplomaticBalance` setter mismatch.

`set-flavors`, `get-flavors` and `get-options` (Flavor mode) list the five combat flavors (Risk, Occupation, Attrition, HoldCity, HoldGround) only while the Vox Deorum Tactical Search game option or the `VOX_TACTICAL_FLAVORS` row enables them. Those five use the same 0-100 scale as the other flavors.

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

Presents current Flavor-mode options to the in-game human-control panel. Returns whether delivery succeeded.

| Input      | Contract                         |
| ---------- | -------------------------------- |
| `PlayerID` | Human strategist's player, 0-21. |
| `Turn?`    | Defaults to the current turn.    |

## Game Control Tools (4)

| Tool | Description | Key Input |
| --- | --- | --- |
| `pause-game` | Pause the game during a specific player's turn | `PlayerID` (0-21) |
| `resume-game` | Resume the game during a specific player's turn | `PlayerID` (0-21) |
| `set-strategist` | Set or clear the player's strategist mark in the DLL. Returns whether the update succeeded. The mark is live and does not persist in saves. | `PlayerID` (0-21), `Active`: boolean |
| `set-production-mode` | Enable or disable the DLL's production mode (AI turn cooldown); returns whether the bridge update succeeded | `enabled`: boolean |

## Tool Development

### Creating a New Tool

1. Choose base class: `DatabaseQueryTool` (DB queries), `LuaFunctionTool` (game scripts), `DynamicEventTool` (custom events), or `ToolBase`
2. Create file in the appropriate `src/tools/` subdirectory
3. Use factory function pattern (export default function creating tool instance)
4. Define Zod schemas with `.describe()` on each field
5. Register in `src/tools/index.ts`

### Base Class Quick Guide

**DatabaseQueryTool\<TSummary, TFull\>** -- For querying Civ5 databases

- Implement `fetchSummaries()`: cached list of all items
- Implement `fetchFullInfo(identifier)`: detailed single item
- Automatic fuzzy matching via fast-fuzzy and caching
- Returns full details when search resolves to a single result

**LuaFunctionTool\<TResult\>** -- For executing Lua in game

- Set `scriptFile` for file-based scripts (in `lua/` directory) or `script` for inline
- Define `arguments` array matching Lua function parameters
- Access results via the `call()` method

**DynamicEventTool** -- For creating custom game events

- Set `eventType` for the event type stored in GameEvents
- Implement `buildPayload()` to construct enriched event data
- Events stored with visibility analysis via `composeVisibility()`
- Override `getVisiblePlayerIds()` for custom visibility rules
