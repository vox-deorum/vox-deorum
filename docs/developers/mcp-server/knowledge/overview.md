# mcp-server: Knowledge

The knowledge system is the MCP server's memory of a game. An agent reasoning about a turn needs more than a snapshot of the current state: it needs a record of what has happened. The system keeps a per-game database of every recorded event and the latest state of each player and city, filtered by what each player is allowed to see. Most knowledge-query tools read from it to answer questions such as "what did this civilization do over the last ten turns?". Some, including `get-options` and `get-victory-progress`, also refresh the store from the live game when they run.

This page is for a developer new to the component. It explains the system's shape and the source layout in `mcp-server/src/knowledge/`; the [event processing guide](events.md) traces events into it, and [tools.md](../tools.md) covers the tools that read it.

```mermaid
flowchart TD
    B["Bridge event stream<br/>game events and DLL status"] --> M["KnowledgeManager<br/>owns the active game"]
    M -->|"game context and events"| S["KnowledgeStore<br/>one SQLite file per game"]
    M -->|"GameSwitched and connection notices"| C["MCP clients"]
    S -->|"turn checkpoints"| G["Getters<br/>Lua reads of game state"]
    G -->|"writes with visibility"| S
    S --> T["Knowledge-query tools<br/>reads filtered per player"]
```

## The two halves

| Part | Job | Question it answers |
| --- | --- | --- |
| **Manager** (`knowledge/manager.ts`) | Watches the bridge for events and DLL-status changes, detects when the active game changes, owns the current per-game store, runs the auto-save timer, and pushes notifications to MCP clients. | Which game is in play? |
| **Store** (`knowledge/store.ts`) | Persistence layer with one SQLite database per game at `data/{gameId}.db`. It validates incoming events, writes them, holds the snapshots of player and city state, and answers queries. | What is in the game? |

The per-game lifecycle follows these rules:

| Concern | Behavior |
| --- | --- |
| Game switch | The manager detects the new game identity, saves and closes the old store, opens a new one, and notifies clients with `GameSwitched`. Each game keeps its own isolated database. |
| Schema | `knowledge/schema/setup.ts` creates missing tables. Its `ensureTextColumns` helper adds nullable text columns to existing tables while preserving their rows. |
| Storage | Kysely over SQLite in WAL mode for concurrent reads, a JSON-serialization plugin that stores complex payloads in single columns, and a write queue (PQueue at concurrency 1) that serializes writes. |
| Saving | The manager flushes pending state to disk every 30 seconds, and a final save runs on shutdown. |

`knowledge/history.ts` reads events, current versions, historical versions, and snapshots at or across turns through a caller-supplied Kysely connection. The store still owns its connection and any refresh callbacks; the read helpers can also serve [newspaper replay](../../vox-agents/newspaper/editorial/replay.md#source-storage-and-api) without refreshing against a live game.

## The four kinds of knowledge

Different kinds of game data need different handling, so the store keeps four tiers, each with its own storage strategy. The tiers are declared in `knowledge/schema/base.ts` and their tables are created in `knowledge/schema/setup.ts`.

| Tier | Storage strategy | Example tables |
| --- | --- | --- |
| **Metadata** | Plain key-value, no visibility. | `GameMetadata` |
| **Public** | Keyed, one current row per key, visible to everyone. | `PlayerInformations` |
| **Timed** | One row per item, recording its turn and a visibility flag per player. | `GameEvents`, `DiplomaticMessages`, `RelationshipChanges` |
| **Mutable** | Timed plus versioning: a key, a version number, an `IsLatest` flag, and the list of fields that changed. | `PlayerSummaries`, `PlayerOpinions`, `CityInformations` |

The [table reference](#tables) lists more examples; `knowledge/schema/setup.ts` is the authority for the schema. Two tables are covered elsewhere in the developer docs: `DiplomaticMessages` carries the durable agent-to-agent negotiation transcripts described in [diplomacy.md](../../diplomacy.md), and `RelationshipChanges` records the diplomatic modifiers that [influence.md](../influence.md) covers.

The `*Changes` suffix does not determine the tier: `RelationshipChanges` is a Timed table of plain time-stamped rows with no versioning, while `StrategyChanges`, `PolicyChanges`, `ResearchChanges`, `IdeologyChanges`, `PersonaChanges`, and `FlavorChanges` are Mutable. Check `setup.ts` for a table's tier.

### How versioning works

Mutable knowledge is never overwritten. Each new record is compared with the current version:

| Step | Action |
| --- | --- |
| 1 | Fetch the key's latest row (`IsLatest = 1`). |
| 2 | Compare the new data field by field. |
| 3 | Stop if no field changes. |

When a field changes, the store marks the old row as no longer latest and inserts a new row with an incremented `Version` and a `Changes` list naming the fields that changed.

The result is an audit trail: the latest row holds current state, and earlier rows show how and when it changed. A Timed table keeps every row with no version chain, so each row stands alone at the turn it was written.

## Visibility, the fog of war

Knowledge must respect what a civilization can see. An agent that could read every rival's hidden plans would be cheating. Visibility is tracked per player, with one flag for each of up to 22 major civilizations (`Player0` through `Player21`):

| Flag | Level | What the player knows |
| --- | --- | --- |
| `0` | **none** | Nothing about the thing. |
| `1` | **basic** | It exists, with its rough location or basic stats. |
| `2` | **detailed** | Production, yields, buildings. |

The flags are set when the data is stored. Inside the game, Lua computes them for real game events; a tool that injects an event sets them in TypeScript through `composeVisibility`, from its `PlayerID` or `VisibleTo` arguments, so the caller decides who sees the event (see [injecting events](events.md#injecting-events)).

`readEvents` in `knowledge/history.ts` applies these filters when supplied:

| Filter | Rows returned |
| --- | --- |
| `PlayerID` | Events with at least basic visibility for the requested player, plus public World Congress results regardless of the visibility flag. |
| `Turn` | Events recorded on that exact turn. |
| `After` | Events with IDs greater than this ID. |
| `Before` | Events with IDs at or below this ID. |

`FromTurn` and `ToTurn` set inclusive turn bounds. Results are ordered by event ID.

In `knowledge/helpers/`, `report-projection.ts` selects visible report fields, `event-redaction.ts` removes hidden resource details, and `event-subjects.ts` identifies the players and teams named by events. Generic field selection lives in `utils/fields.ts`.

## Getters: pulling state from the game

Events tell the store that something happened. The full state of a player or city is pulled from the live game by the **getters** in `knowledge/getters/`. Most run a Lua script through the bridge, post-process the result (numeric IDs become names, buildings are filtered, and so on), and store it in the appropriate tier with the right visibility.

| Getter | Collects | Stores as |
| --- | --- | --- |
| `game-identity` | Game ID, turn, and active player. | Nothing; returns to the caller. |
| `random-seeds` | Pregame random seeds. | Nothing; the getter returns the values to the caller and the store saves them as metadata at startup. |
| `player-information` | Civilization, leader, team, and human or AI status. | `PlayerInformations` (Public). |
| `player-summary` | Score, economy, military, and diplomacy. | `PlayerSummaries` (Mutable). |
| `player-opinions` | `getAllPlayerOpinions(firstPlayer)` reads opinions in both directions with other living major civilizations in one Lua call. For a specific pair, use that civilization's entry in the result. | `PlayerOpinions` (Mutable). |
| `player-strategy` | AI strategy selections. | `StrategyChanges` (Mutable). |
| `player-persona` | Personality traits. | `PersonaChanges` (Mutable). |
| `city-information` | Population, production, buildings, wonders, and happiness. | `CityInformations` (Mutable). |
| `military-report` | Units by AI type and unit type, and tactical zones with their units. | `TacticalZones` (Timed); units are returned to the caller. |
| `victory-progress` | Progress toward each victory type. | `VictoryProgress` (Mutable). |
| `player-options` | Available technologies, policies, and strategies. | `PlayerOptions` (Timed). |
| `player-flavors` | Flavor preferences. | `FlavorChanges` (Mutable). |
| `player-relationships` | Latest diplomatic modifiers. | Nothing; reads `RelationshipChanges`. |
| `diplomatic-messages` | Negotiation transcript. | Nothing; reads `DiplomaticMessages`. |

The turn-driven getters run at turn checkpoints, because doing this work on every event would hammer the game. The store's event handler refreshes knowledge at two kinds of checkpoint:

| Checkpoint | Event sign | Refreshed knowledge |
| --- | --- | --- |
| A **major civ finishes its turn** | `PlayerDoneTurn` with a `PlayerID` below 22 (`MaxMajorCivs`). | That player's opinions, strategy, persona, and military report. |
| The **round ends** | `PlayerDoneTurn` with `PlayerID` 63, the barbarian slot, which always ends last. | Player summaries and city information for every player. |

Running the whole-world snapshot once per round instead of once per civilization keeps the cost bounded. The [event processing guide](events.md) explains how the store tells the two cases apart.

## Tables

| Table               | Type             | Description                  |
| ------------------- | ---------------- | ---------------------------- |
| GameMetadata        | KV Store         | Turn, timestamps, config     |
| GameEvents          | TimedKnowledge   | All game events              |
| PlayerOptions       | TimedKnowledge   | Available choices per player |
| TacticalZones       | TimedKnowledge   | AI tactical zone analysis    |
| PlayerSummaries     | MutableKnowledge | Player state snapshots       |
| PlayerOpinions      | MutableKnowledge | Diplomatic opinions matrix   |
| CityInformations    | MutableKnowledge | Detailed city data           |
| StrategyChanges     | MutableKnowledge | Strategy decisions           |
| PolicyChanges       | MutableKnowledge | Policy selections            |
| ResearchChanges     | MutableKnowledge | Research decisions           |
| IdeologyChanges     | MutableKnowledge | First-tenet picks            |
| PersonaChanges      | MutableKnowledge | Personality trait changes    |
| FlavorChanges       | MutableKnowledge | Flavor preference changes    |
| RelationshipChanges | TimedKnowledge   | Diplomatic modifier changes  |
| VictoryProgress     | MutableKnowledge | Victory condition progress   |
| PlayerInformations  | PublicKnowledge  | Immutable player data        |

- **PlayerSummaries**: Score, economy, military and diplomacy. The city-state quest list follows tooltip order, and each entry keeps its quest text together with the reward heading and reward lines that follow it, so a reward stays with the quest it belongs to. For players with basic visibility, the `get-players` filter requires 200 diplomat points for policy names, 500 for military units and 800 for deal lists. The filter currently receives zero points because `get-player-summary.lua` reads `spy.CityOwner`, a field `CvLuaPlayer::lGetEspionageSpies` does not return. At basic visibility it also hides war weariness in each relationship and keeps the war score: `War (Our Score: -38%; Our War Weariness: 71%)` becomes `War (Our Score: -38%)`. The older `; War Weariness: 10%` wording is stripped from stored rows as well. A player's own and team's relationships keep their weariness.
- `CityInformations.UnhappinessSources` records nonzero city cause readings as JSON. An empty object records zero for every cause; `NULL` means it was not recorded. `get-cities` retains `HappinessDelta`.

## Knowledge query tools

| Tool | Description | Key Input |
| --- | --- | --- |
| `get-events` | Recent game events, consolidated by turn with smart grouping | `Turn?`, `Type?`, `After?`, `Before?`, `PlayerID?`, `Original?` |
| `get-diplomatic-events` | Diplomatic events grouped by turn, including relayed reports. `OtherPlayerID` matches report sources, recipients, and subjects; formatted reports include subject names | `PlayerID`, `OtherPlayerID?`, `FromTurn?`, `ToTurn?`, `Formatted?` |
| `get-players` | Player summary with scores, era, resources, military, and diplomatic opinions | `PlayerID?` (0-21) |
| `get-opinions` | Diplomatic opinions to/from a player with all alive major civilizations | `PlayerID` (0-21), `RevealAll?` |
| `get-cities` | City info from a player's perspective with visibility filtering. A valid `PlayerID` for a slot that was never used returns an empty object | `PlayerID?` (0-21), `Owner?` |
| `get-game-settings` | Static game settings (speed, map, difficulty, victory types, etc.). A nonnegative `PlayerID` also requests that player's `YouAre` identity | `PlayerID?` |
| `get-metadata` | Read a metadata value by key from the knowledge store | `Key`: string |
| [`get-options`](#get-options) | Available strategic options, current selections, and live strategist state | `PlayerID` (0-21), `Mode?`: "Flavor" or "Strategy" |
| `summarize-units` | Unit overview grouped by civilization and AI type, with military stats | `PlayerID` |
| `get-military-report` | Military report with units by AI type and tactical zones. Counts nukes and support units (generals, admirals, siege towers) alongside combat units | `PlayerID` (0-21) |
| `get-victory-progress` | Victory progress for all players, filtered by diplomatic visibility | `PlayerID?` (0-21) |

`get-game-settings` returns general metadata when `PlayerID` is omitted or negative. For a requested player, `YouAre.Name` and `Leader` use the live game's display names, including custom civilization names and multiplayer nicknames, and `YouAre.PlayerID` identifies the player. The civilization's stable `Type` matches optional catalog `Uniques` enrichment and is removed from the returned identity. `PermanentTeammates` comes from cached player information when available. Missing catalog or teammate data preserves the basic identity; an unavailable requested identity returns an explicit tool error.

The optional numeric `GameSpeedMultiplier` is the current game speed's `TrainPercent` divided by 100. Agents use it to scale past-briefing lookback and retain it in recordings for replay. Older metadata without a valid positive multiplier uses the English speed-name lookup, then `1.0`.

Map grid dimensions and wrapping are stored internally for distance calculations. Neither `get-game-settings` nor `get-metadata` exposes them; `MapSize` remains public.

### get-options

`IsStrategist` reports the live strategist mark. `Waiting` lists the choices the game is holding, drawn from `Research`, `Policy`, and `Ideology`. The report omits `Waiting` when no choice is held.

Before the ideology unlock, available first tenets appear in `Options.Policies` with labels such as `Hero of the People (First Tenet of Ideology Order)`. The `Ideology` block appears when the [choice window](../../../../mcp-server/docs/influence/forced-choices.md#first-tenet) opens or a first tenet is queued, and after the player adopts an ideology.

| Field | When shown | Value |
| --- | --- | --- |
| `Current` | Whenever `Ideology` is present | The adopted ideology, or `None` before adoption. |
| `FirstTenet` | Before adoption | The tenet queued in the game, or `None`. |
| `Rationale` | Before adoption, when the recorded choice matches the game's queued first tenet | The reason given when the matching tenet was queued. |

### get-victory-progress

With `PlayerID`, the report keeps the requested player's own progress when a public player identity names that civilization. It shows a rival's progress only when the civilization maps to a player and that player's own summary records positive visibility for the requester. A civilization with no public identity, or a rival with no summary, is withheld even when its victory row exists. The same rule filters civilization names in cultural `Influences` and the `Contender` field; a contender that cannot be placed is omitted and no replacement is chosen. Shared totals and status, such as `CapitalsNeeded`, `PartsNeeded` and the World Congress status, stay in the report.

For example, Greece can have a victory row without a summary while Rome asks for its own report: Rome's report omits Greece, including as an influence target or contender.

Without `PlayerID`, the report is complete and includes the rows, influences and contender a scoped report withholds.
