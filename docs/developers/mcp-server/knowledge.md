# mcp-server: Knowledge

The knowledge system is the MCP server's memory of a game. An agent reasoning about a turn needs more than a snapshot of the current state: it needs a record of what has happened. The system keeps a per-game database of every recorded event and the latest state of each player and city, filtered by what each player is allowed to see. Most knowledge-query tools read from it to answer questions such as "what did this civilization do over the last ten turns?". Some, including `get-options` and `get-victory-progress`, also refresh the store from the live game when they run.

This page is for a developer new to the component. It explains the system's shape and the source layout in `mcp-server/src/knowledge/`; [events.md](events.md) traces events into it, and [tools.md](tools.md) covers the tools that read it.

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
| Schema | `knowledge/schema/setup.ts` creates tables when they are missing and runs no migration chain, because the data is ephemeral and rebuilt from the game. Its one repair to an existing file adds the `CityInformations.UnhappinessSources` column. |
| Storage | Kysely over SQLite in WAL mode for concurrent reads, a JSON-serialization plugin that stores complex payloads in single columns, and a write queue (PQueue at concurrency 1) that serializes writes. |
| Saving | The manager flushes pending state to disk every 30 seconds, and a final save runs on shutdown. |

## The four kinds of knowledge

Different kinds of game data need different handling, so the store keeps four tiers, each with its own storage strategy. The tiers are declared in `knowledge/schema/base.ts` and their tables are created in `knowledge/schema/setup.ts`.

| Tier | Storage strategy | Example tables |
| --- | --- | --- |
| **Metadata** | Plain key-value, no visibility. | `GameMetadata` |
| **Public** | Keyed, one current row per key, visible to everyone. | `PlayerInformations` |
| **Timed** | One row per item, recording its turn and a visibility flag per player. | `GameEvents`, `DiplomaticMessages`, `RelationshipChanges` |
| **Mutable** | Timed plus versioning: a key, a version number, an `IsLatest` flag, and the list of fields that changed. | `PlayerSummaries`, `PlayerOpinions`, `CityInformations` |

The example tables are representative. `mcp-server/docs/knowledge.md` summarizes the tables and their tiers, and `knowledge/schema/setup.ts` is the authority for the schema. Two tables are covered elsewhere in the developer docs: `DiplomaticMessages` carries the durable agent-to-agent negotiation transcripts described in [diplomacy.md](../diplomacy.md), and `RelationshipChanges` records the diplomatic modifiers that [influence.md](influence.md) covers.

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

Query helpers in `knowledge/expressions.ts` are Kysely expressions that tools use to filter stored knowledge:

| Helper | Filters by |
| --- | --- |
| `isVisible(playerID, level)` | Rows visible to that player at or above the level (basic by default). |
| `isAtTurn(turn)` | Rows recorded at that turn. |
| `isAfter(ID)` | Rows recorded after that event ID. |
| `isBeforeOrAt(ID)` | Rows recorded at or before that event ID. |

A tool that asks for player N's view through these helpers gets only the rows player N can see.

## Getters: pulling state from the game

Events tell the store that something happened. The full state of a player or city is pulled from the live game by the **getters** in `knowledge/getters/`. Most run a Lua script through the bridge, post-process the result (numeric IDs become names, buildings are filtered, and so on), and store it in the appropriate tier with the right visibility.

| Getter | Collects | Stores as |
| --- | --- | --- |
| `game-identity` | Game ID, turn, and active player. | Nothing; returns to the caller. |
| `random-seeds` | Pregame random seeds. | Nothing; the getter returns the values to the caller and the store saves them as metadata at startup. |
| `player-information` | Civilization, leader, team, and human or AI status. | `PlayerInformations` (Public). |
| `player-summary` | Score, economy, military, and diplomacy. | `PlayerSummaries` (Mutable). |
| `player-opinions` | Diplomatic opinions toward and from each player. | `PlayerOpinions` (Mutable). |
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

Running the whole-world snapshot once per round instead of once per civilization keeps the cost bounded. [events.md](events.md) explains how the store tells the two cases apart.

## Live newspaper archive

Live checks store the editorial checkpoint and any published issue in the game database. The save tool checks the expected game ID on the write queue and saves both records in one transaction, only when the cutoff advances. Listing or opening an issue reads the alive flags for major civilizations directly from the loaded game in one Lua call. Foreign paper access uses the same dated snapshots and diplomat checks as newspaper evidence. Replay keeps its evidence and coverage in a separate output file.

## Where the details live

| Detail | Home |
| --- | --- |
| Table summary and tier assignments | `mcp-server/docs/knowledge.md` |
| Exact columns | `knowledge/schema/setup.ts` |
| Knowledge-query tools | Listed in `mcp-server/docs/tools.md`, described in [tools.md](tools.md) |
