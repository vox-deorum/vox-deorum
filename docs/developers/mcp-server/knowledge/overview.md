# mcp-server: Knowledge

To add or debug a fact in the MCP server's memory of a game, trace where it is collected, how it is stored, and which read decides who may see it. Suppose `get-cities` shows a rival's wonders but not its production. The game captured the city list at a turn end, and the city collector's processing recorded it as versioned rows with an access level for each major-civ slot. The tool selects the newest recorded city list at its read bound and projects only the fields the access level allows. This page covers that path. [events.md](events.md) follows the event stream, and [tools.md](../tools.md) covers the tools that read the store.

```mermaid
flowchart TD
    B["Bridge event stream<br/>game events with checkpoint snapshots, DLL status"] --> M["KnowledgeManager<br/>owns the active game and its timeline"]
    M -->|"ordinary events, in order"| S["KnowledgeStore<br/>one SQLite file per game"]
    S -->|"checkpoint snapshots"| G["Collectors<br/>Lua readers and result processing"]
    G -->|"writes with visibility and checkpoint links"| S
    S -->|"recorded sections and events at a read bound"| T["Report tools"]
    L["Live tools such as get-opinions"] -->|"live reads"| G
    M -->|"GameSwitched and connection notices, with Timeline"| C["MCP clients"]
```

The **knowledge** is what the server has recorded about one game: ordinary events the store accepted, snapshots of player and city state that the game captures at turn checkpoints, and metadata. An event that fails validation or storage is missing, and a snapshot covers only the players or cities that apply. Rows carry visibility levels, and queries or report projections apply access when the row is read. For example, `readEvents` with no `PlayerID` skips the visibility filter but still applies any `Type`, `Turn`, or ID bounds; passing `Type: 'ResolutionResult'` returns only that event type.

## Manager and store lifecycle

The **manager** ([`knowledge/manager.ts`](../../../../mcp-server/src/knowledge/manager.ts)) watches the bridge for game events and DLL-status changes. When the game identity changes, it saves and closes the old store, opens or resumes `data/{gameId}.db` for the new identity, and notifies clients with `GameSwitched`, whose data carries the `gameID` and the game's `startTurn` (past 0 for a later start era). When the same game loads again, only clients that have not been told about it get `GameSwitched`, such as one that connected while no game was loaded. A DLL status change sends a `DLLConnected` or `DLLDisconnected` notice. On each DLL connection the manager also registers the turn checkpoint capture in the game, and it records ordinary events one at a time in arrival order; [events.md](events.md#dll-status-events) covers both.

When a connection's context check first verifies its game, the manager gives the connection a **timeline**, a random opaque name. Every later notice from that connection carries it as `Timeline`, and [recorded reports](#recorded-reports) refuse a bound from another timeline. A reconnect, a reload or an MCP restart starts a new timeline, even for the same game, so a client never mixes a bound from before a reload with the game after it. The manager also keeps the instructions each action sets on that connection, such as a research choice and its rationale, until a turn end freezes them with the options it captured; [the directive rules](#directives) cover them. The path is relative to the server process's working directory, and each game keeps its own file. On shutdown the manager makes a final save and closes the store.

The **store** ([`knowledge/store.ts`](../../../../mcp-server/src/knowledge/store.ts)) owns that file: Kysely over SQLite in WAL mode, a JSON plugin that stores complex payloads in single columns, and a PQueue at concurrency 1 that serializes writes. Writable setup creates missing tables and runs targeted migrations, including nullable text columns and integer columns with defaults, so an existing game database keeps its rows. A 30-second timer updates the `turn` and `lastSave` metadata and requests a WAL checkpoint; events and snapshots are written through the store as the game plays rather than held for the timer.

[`knowledge/history.ts`](../../../../mcp-server/src/knowledge/history.ts) reads events, current versions, historical versions, snapshots at or across turns, and the recorded sections of turn checkpoints through a caller-supplied Kysely connection. The store owns its connection and refresh callbacks. The helpers can also read a [newspaper replay](../../vox-agents/newspaper/editorial/replay.md#source-storage-and-api) by opening the source recording read-only, not a copy, so a missing row stays missing instead of triggering a live refresh.

The source map is `knowledge/manager.ts` for lifecycle, `knowledge/store.ts` for writes and event handling, `knowledge/schema/` for tables and migrations, `knowledge/getters/` for collectors, `knowledge/helpers/` for visibility and projection, `knowledge/history.ts` for reads, and `tools/knowledge/` for the tool surface.

## Tiers and versioning

Different kinds of data need different storage, so the store keeps four tiers. They are declared in [`knowledge/schema/base.ts`](../../../../mcp-server/src/knowledge/schema/base.ts) and created in [`knowledge/schema/setup.ts`](../../../../mcp-server/src/knowledge/schema/setup.ts).

| Tier | Storage | Example tables |
| --- | --- | --- |
| **Metadata** | Plain key-value, no visibility. | `GameMetadata` |
| **Public** | Keyed, one current row per key, visible to everyone. | `PlayerInformations` |
| **Timed** | One row per item with its turn and a visibility level per major civ. | `GameEvents`, `DiplomaticMessages`, `RelationshipChanges` |
| **Mutable** | Timed plus `Key`, `Version`, `IsLatest`, and the fields that changed. | `PlayerSummaries`, `PlayerOpinions`, `CityInformations` |

The tiers describe general-purpose storage. `RenderEvents` is a separate presentation log. `PlayerInformations` holds public identities and is upserted by key, so its rows change in place. Its `ReportFromEventID` limits which recorded reports can use an identity: initial and legacy identities have `-1`, and an identity added later becomes available at the first summary checkpoint that names it. Null means the identity has yet to appear in a recorded picture. Resync clears this link for replaced checkpoints, leaving the public identity available to live tools. A `Changes` suffix does not determine the tier: `RelationshipChanges` is Timed with no version chain, while `StrategyChanges`, `PolicyChanges`, `ResearchChanges`, `IdeologyChanges`, `PersonaChanges` and `FlavorChanges` are Mutable. Check `setup.ts` for a table's tier. The [diplomacy guide](../../diplomacy.md) covers `DiplomaticMessages`, and [influence.md](../influence.md) covers the modifiers in `RelationshipChanges`.

Mutable rows keep their history. When a game starts or resumes, writable setup indexes each mutable table by `(Key, IsLatest)`. Each observation can then find the current row for its key and compare the supplied fields without scanning earlier versions. The comparison skips metadata fields and any fields the caller names as ignored, and treats `null` and `undefined` alike. A first observation inserts version 1. A later unchanged observation makes no new version, except from a [turn checkpoint](#checkpoint-provenance). A changed observation marks the old row `IsLatest = 0` and inserts the next version with a `Changes` list naming the changed fields, so the latest row is the current state and earlier rows show how it changed. Timed rows have no version chain; each row stands alone at its turn.

Writable setup also indexes timed rows for three common reads: events by type and turn, relationship changes by player, target and turn, and the last directives for a player before a checkpoint. The `PlayerOptions` index covers only rows with non-null `Directives`.

### Checkpoint provenance

The nine tables a [turn checkpoint](events.md#turn-checkpoints) writes (`PlayerOpinions`, `StrategyChanges`, `PersonaChanges`, `TacticalZones`, `MilitaryUnits`, `PlayerSummaries`, `CityInformations`, `PlayerOptions` and `VictoryProgress`) have a nullable `CheckpointEventID` column. A row written by a checkpoint holds the ID of its `PlayerDoneTurn` event, that event's turn and the visibility of that capture. For example, player 3's opinions at the end of their turn 81 are the `PlayerOpinions` row with player 3's key and the ID of player 3's turn 81 `PlayerDoneTurn`.

| Rule | Why |
| --- | --- |
| A checkpoint writes a row for every observation it captured, with the capture's own visibility. The Timed tables (`TacticalZones`, `MilitaryUnits` and `PlayerOptions`) add rows as usual. In the Mutable tables, an unchanged observation still takes the next `Version` and becomes the latest. | A reader by turn, such as `readSnapshotsAtCutoff`, finds a row dated at the checkpoint even when a newer live read with the same content was written first. |
| A checkpoint's `Changes` names gameplay fields only, so it is `[]` when the gameplay is unchanged, even if the visibility changed. Other writes still list visibility columns among the changes. | A city becoming visible to a newly met player is not a change to the city. |
| An unchanged strategy or persona checkpoint keeps the previous row's `Rationale`. | It would otherwise gain a false "Tweaked by In-Game AI" rationale. |
| Other writes leave `CheckpointEventID` null, including live tool reads and an action that copies a captured row. Rows written before the column existed are null too. | Null means unknown provenance. Do not infer it from `Turn` or `Version`. |
| `Version` follows write order, and `IsLatest` marks the last write. | Checkpoints are written in game order, but a live read or an action can write a later version. Select a checkpoint by its event ID. |
| Resync clears `CheckpointEventID` on rows linked to replaced events, those with `CheckpointEventID >=` the first replayed ID. The rows and their versions stay. | A replayed event ID then finds only what its new capture recorded, or nothing if it had none. |
| The column is metadata: change detection, `Changes` lists and tool projections leave it out. | Tool output keeps its existing fields. |

Writable setup adds the column and an index to an existing game database without losing rows. A read-only recording without the column still opens, and its rows have unknown provenance.

### Completion records

A link says which checkpoint wrote a row, but not whether that checkpoint wrote all of its section. Once every section of a checkpoint has finished, the store writes its **completion record** in one transaction:

| Table | Holds |
| --- | --- |
| `TurnCheckpoints` | One row per `PlayerDoneTurn`: its `EventID`, `Turn`, `PlayerID` and `Kind`. |
| `CheckpointSections` | One row per section that recorded successfully: `EventID`, `Section` (such as `CityInformations` or `MilitaryReport`) and `Subject`, the player it describes or `-1` for a world section about every player. |

| Kind | When |
| --- | --- |
| `steered` | A major whose strategist mark was set at its turn end. |
| `major` | Any other major. |
| `round` | Slot 63, which ends the round. |
| `other` | A city-state, which records nothing. |
| `failed` | A major or round end whose capture was missing or not a table. |

A valid empty section, such as a round with no cities or a report with no zones, is a success and is listed. A section that is missing, malformed or fails to write is not, even when some of its rows were written. A military report counts only when both its unit map and its zones were written. Resync deletes the records of the events it drops, together with their links.

Writable setup creates both tables. The first time it creates them in a game database that already has linked checkpoint rows, it lists only the sections it can prove from those links: summaries, cities and victory as world sections, options per player, and opinions, strategy and persona for the turn's player. It never lists a military report, an empty section or a steered capture, and a turn end with no linked rows becomes `failed`. Rows written before links existed never serve a report. A read-only recording without the tables still opens.

### Directives

A player's own instructions are kept apart from what the game was observed doing. Each successful action records its instruction on the current connection: the research and the policy or branch it queued, the first tenet, the strategy, persona values, custom flavors, and the relationship per target, each with its rationale and turn. `unset-flavors` records a clear, and `keep-status-quo` records the strategy or flavors it reapplied with its new rationale.

When a turn end captures options, the store freezes each player's instructions into the `Directives` column of that player's `PlayerOptions` row. It starts from the player's last linked snapshot before that event, then applies the instructions received before the event arrived, field by field and per relationship target. An action records the instruction as soon as the game confirms success, before writing action history. An instruction applied after the turn end was received waits for the next capture. A new connection starts without pending instructions; after a resync, the snapshots of the kept turn ends are the only source. Instruction order is never inferred from a decision turn, `IsLatest` or an unlinked row.

## Visibility, the fog of war

**Visibility** is the recorded access level that says who may see a row. An agent that could read every rival's hidden plans would be cheating. Each applicable table has 22 visibility columns, one per major-civ slot (`Player0` through `Player21`):

| Level | Meaning |
| --- | --- |
| `0` | None. The player has no access to the row. |
| `1` | Basic. The thing exists, with rough location or basic stats. |
| `2` | Detailed. Production, yields, buildings and other close observation. |

Collectors supply these flags for snapshots, and the store persists them with the row. Real game events get their flags from the game's Lua; synthetic events injected through a tool get them from `VisibleTo` or `PlayerID` through `composeVisibility`, and [events.md](events.md#injecting-events) covers that path. Fields are report-specific rather than fixed payload tiers for every row: a basic city report already includes wonders. Optional read filters and field projections are separate steps. `readEvents` in `knowledge/history.ts` applies the filters when supplied:

| Filter | Rows returned |
| --- | --- |
| `Type` | Events of exactly this type. |
| `Turn` | Events recorded on that turn. |
| `After` | Events with IDs greater than this ID. |
| `Before` | Events with IDs at or below this ID. |
| `FromTurn`, `ToTurn` | Inclusive turn bounds. |
| `PlayerID` | Events with at least basic visibility for the player, plus `ResolutionResult` outcomes, which are public regardless of the flags. |

Results are ordered by event ID. With no filter, the reader returns every stored row.

In `knowledge/helpers/`, `report-projection.ts` selects the fields a report may include, `event-redaction.ts` removes resource details the player has not revealed, and `event-subjects.ts` names the players and teams an event is about. Generic field selection lives in `utils/fields.ts`. A read filter chooses rows; a projection chooses fields within those rows.

City projections differ by level. `get-cities` at basic access already returns wonders, position, population and status. Detailed access adds production, yields, `BuildingCount`, `ImportantBuildings`, `GreatWorkCount` and `HappinessDelta`. `UnhappinessSources` is stored for newspaper evidence and is not returned by the tool: an empty object records zero for every cause, while SQL `NULL` means the cause list was not recorded.

National projections apply the field rules and diplomat points. At basic access, `get-players` requires 200 diplomat points for policy names, 500 for military units and 800 for deal lists. The collector resolves each diplomat's host from the city at the spy's coordinates and keys the network points by that host's major player, so a diplomat stationed in a vassal's capital counts for the vassal. Each viewer's gates use that viewer's own diplomat points. Basic access also strips war weariness from each relationship while keeping the score, so `War (Our Score: -38%; Our War Weariness: 71%)` becomes `War (Our Score: -38%)`. The older bare `; War Weariness: 10%` form is stripped too. A player's own and team's detailed views retain the weariness.

City-state quests are read by [`get-player-summary.lua`](../../../../mcp-server/lua/get-player-summary.lua) in the same call as the summaries, straight from the game's player bindings and with no UI helper, so the script needs neither EUI's `Mouse` nor `EUI` globals. The bindings and quest text keys were checked against the desktop DLL source only; a standalone Vox Populi 64-bit build has not been checked in a live game. A city-state's `Quests` column holds `{ Player<N>: [...] }`, one entry list per living viewing major with only the entries that viewer's city-state screen shows, in screen order: global quests, personal quests, then events and notices. Each entry has:

| Field | When present |
| --- | --- |
| `Type` | Always: the `MinorCivQuestTypes` name, or an `EVENT_`/`NOTICE_` entry. |
| `Text` | Always: the readable entry with countdown and rewards. |
| `EndTurn` | Timed quests: the engine turn the quest ends. |
| `Rewards` | Quests with rewards: one localized line each, such as `44 Influence`. |
| `Target` | Targeted quests: `Kind` (such as `Building` or `Player`) and `Name`. |

For example:

```json
{ "Type": "MINOR_CIV_QUEST_CONSTRUCT_WONDER",
  "Target": { "Kind": "Building", "Name": "Pyramids" },
  "EndTurn": 105, "Rewards": ["44 Influence", "220 Gold"],
  "Text": "They want you to build Pyramids. (Turns remaining: 6)\nPotential Quest Reward:\n44 Influence\n220 Gold" }
```

`get-players` shows a viewer only their own seat, as the list of `Text` lines, and omits quests without a viewer. An empty seat means the game confirmed no quests, and `get-players` returns `Quests: []`. A missing seat means the quest list could not be read for that viewer, and `get-players` omits `Quests`. When the build lacks a required quest binding or answers a visibility check with something other than true or false, the script leaves that seat out; when `MinorCivQuestTypes` is missing or defines none of the known quest types, it leaves out the whole `Quests` map. A seat with any malformed entry, such as a wonder quest whose target is a player, is treated as unknown as a whole. [`city-state-quests.ts`](../../../../mcp-server/src/knowledge/helpers/city-state-quests.ts) is the shared reader. Rows recorded before the entries existed hold tooltip text per seat. They still open and keep that text, but the text has no reliable owner (older helpers could copy the active player's tooltip into every seat), so `get-players` and the newspaper treat those quests as unknown. An older empty list has the same shape as a confirmed empty seat and reads as no quests.

## Collectors

Events say that something happened. **Collectors**, also called getters, pull the live state of a player or city. Most run a Lua script through the bridge, post-process names and lists, and store the result in the tier that fits, with visibility flags computed in Lua or supplied by the caller. Some only return data to the tool that called them.

| Collector | Reads live | Stores |
| --- | --- | --- |
| `game-identity` | Game ID, turn and active player. | Nothing; returns to the caller. |
| `random-seeds` | Pregame random seeds. | `GameMetadata` when the store opens. |
| `player-information` | Civilization, leader, team, human or AI status. | `PlayerInformations` (Public), upserted by key. |
| `player-summary` | Score, economy, military, diplomacy, relationships, quests. Only the owner sees the highest awarded monopoly tier and controlled/map copies for revealed monopoly resources. Reports omit resources with no map copies. Each checkpoint also saves GameCore's one-copy preview in `Monopolies[resource].OneCopyTarget` for the newspaper alone. `None` means no opportunity; older snapshots omit the preview. | `PlayerSummaries` (Mutable). |
| `city-information` | Population, production, buildings, wonders, happiness. Only the recorded major owner sees the capital link and full blockade status. A missing or outdated route origin leaves the link unknown. The capital itself has no link reading in reports. | `CityInformations` (Mutable). |
| `player-options` | Technologies, policies, first tenets and strategist state. A round end lists eligible policies and branches in ID order for every living major. A steered turn end and live `getOptions` rank them for one player. | `PlayerOptions` (Timed) without the live strategist flag. A checkpoint row also keeps the first-tenet window, the player's frozen [directives](#directives) and, at a steered turn end, the choices the game held (`Waiting`). Stored order alone does not indicate AI preference. |

[`knowledge/getters/`](../../../../mcp-server/src/knowledge/getters/) also holds opinions, strategy, persona, flavors, military report, victory progress and relationship reads. `military-report` stores the unit map in `MilitaryUnits` and the zones in `TacticalZones`; `player-relationships` reads existing relationship rows and may refresh public identities, while `diplomatic-messages` only reads existing rows. `knowledge/schema/setup.ts` lists every table.

Turn checkpoints use the same collectors without a live read. On `PlayerDoneTurn`, the game runs the collectors' Lua readers in a [capture](events.md#capturing-state-with-an-event), and the store passes each result through the same processing as a live read, recording it under the event's turn. A major civ's checkpoint records that player's opinions, strategy, persona and military report. When the major's strategist mark is set, its checkpoint also records the world: player summaries, city information and victory progress, and the options ranked for that player. The checkpoint of slot 63, the barbarian slot that by convention ends the round, records the world and the options of every living major, so they are kept even when no seat calls a tool. National summaries cover living majors and city-states; city collection covers cities of living players. Public identities are read when the store opens, and again once for a player a recorded summary names without one. [events.md](events.md#turn-checkpoints) has the exact trigger matrix and failure handling, and [its injection section](events.md#injecting-events) explains where synthetic visibility comes from.

### Limits of the recorded data

- A captured city gets a new ID, because Civ V replaces the city object. Link the two records by plot position.
- Razed cities get no tombstone. Their last row in `CityInformations` stays `IsLatest`, so that flag does not give the current city list. Use the rows linked to a [checkpoint](#checkpoint-provenance).
- In a summary's trade routes, a yield of zero or less is stored as `-1`. Drop those values before adding yields.
- Route endpoints are recorded as city and civilization names, with no city or route IDs.
- The game ID stored in a save does not separate two branches of that save. Both write to the same database, and rows from the abandoned branch can remain.

## Knowledge query tools

The tools reach the store through different paths. The [tool schemas](../../../../mcp-server/src/tools/knowledge/) list every input, and [tools.md](../tools.md) covers how tools are built and grouped. [diplomacy.md](../../diplomacy.md) covers the transcript and deal tools.

| Read path | Tools | Where the data comes from |
| --- | --- | --- |
| Recorded report | `get-players`, `get-cities`, `get-options`, `get-military-report`, `get-victory-progress`, `get-events`, `get-diplomatic-events`, `get-report-context` | Recorded checkpoint sections, events and identities at a [read bound](#recorded-reports). They never read the live game or write. |
| Stored metadata | `get-metadata` | `GameMetadata`. |
| Live report | `summarize-units`, `get-opinions` | The live game. `get-opinions` fetches opinions with saving disabled and decides who was met from the recorded summaries; `summarize-units` is a live Lua read. |
| Specialized | `get-game-settings` | Live identity and stored metadata. |

### Recorded reports

A report resolves an internal **read bound**: an inclusive event ID on the current verified [timeline](#manager-and-store-lifecycle). Ordinary reports read up to the newest safe point when each call starts, the newer of the most recent fully processed turn end and the newest stored ordinary event. Events being written and turns undone by a reload never count. For an active strategist, `get-decision-reports` chooses the newest own completion below the safe checkpoint head and applies its ID to every report in the bundle. Even an unsteered or failed completion can be selected, with individual sections falling back as described below. [tools.md](../tools.md#recorded-reports) has the inputs, errors and output labels.

Each report picks its sections on its own, from the [completion records](#completion-records):

1. For each section it needs, take the newest successful one at or before the bound for that section's subject.
2. Read only the rows linked to exactly that checkpoint event, never a newer or unlinked version.
3. Apply each row's recorded visibility for the viewer.

| Report | Sections |
| --- | --- |
| `get-players` | The world's summaries, plus the viewer's own recorded opinions of each player, which fall back separately. |
| `get-cities` | The world's city list. |
| `get-victory-progress` | Victory progress and summaries from the same turn end, since each filters the other. |
| `get-military-report` | The player's military report, unit map and zones together. |
| `get-options` | The player's options, then strategy and persona chosen independently. |

When a section is missing at a turn end, that report falls back to the last turn end that recorded it, and `_Turn` names the oldest turn the report used. For example, if Rome's steered turn 100 recorded no cities, `get-cities` at that bound shows the round 99 list with `_Turn: 99` while `get-players` shows turn 100. A report with no usable section fails with `NO_PICTURE`. Names come from the stored identities, and nothing is fetched on a miss.

The event tools intersect the internal limit with every other filter. Ordinary reads also keep [synthetic messages](events.md#injecting-events) below the reload ceiling, since they never advance the ordinary head. A decision refresh includes only events after its `After` cursor through the selected completion, excluding synthetic rows beyond that end. `get-events` redacts resources by the viewer's own summary in the selected summaries; without one it hides every tracked resource. `get-diplomatic-events` names a city only if the viewer could see it in the city list selected at the bound, and otherwise says `a city`. Deal terms count down from the bound's turn.

`get-events` has no implicit recent-turn cutoff: omitted filters query every matching event up to the bound. `Original` bypasses consolidation but not the visibility filter or resource redaction. `get-cities.Owner` matches the exact name stored in `Owner`: a civilization's display name for a major, `City-States` for minors, and `Barbarians` for that slot. It is not a leader-name search. A valid `PlayerID` for a slot that was never used returns only `_Turn`.

`get-options` defaults `Mode` to `Strategy`. Its choices are the ones the game had queued at the selected turn end, never the ones an action asked for afterwards. `Technology.Next` and `Policy.Next` show `None` when nothing was queued; a policy is labeled `(Policy)` and a new branch `(New Branch)`. First tenets are collected only while the first-tenet choice window is open, and a first-tenet option appears in `Options.Policies` labelled with its branch, such as `Hero of the People (First Tenet of Ideology Order)`. The `Ideology` block appears when the choice window was open, a first tenet was queued, or an ideology was adopted. Before adoption it reports `Current: None` and `FirstTenet` as the queued tenet or `None`; after adoption `Current` is the adopted ideology. The choice rules live in [forced choices](../../../../mcp-server/docs/influence/forced-choices.md#first-tenet).

Reasons and instructions come from the player's [directives](#directives) frozen with the selected options:

| Field | Shown |
| --- | --- |
| `Technology.Rationale`, `Policy.Rationale`, `Ideology.Rationale` | Only when the directive names the same nonempty choice, including whether it was a policy or a branch. |
| `Strategy.Rationale` (Strategy mode) | Only when every strategy value the directive set matches the captured strategy. |
| `Persona.Rationale` | Only when every persona value the directive set matches the captured persona. |
| `Strategy.Flavors` and its rationale (Flavor mode) | The directive's custom flavors, without hidden tactical ones unless enabled. The setting is read during connection verification, so every report on that timeline uses the same value. With no flavor history, or after `unset-flavors`, an empty map and no rationale. The rationale also requires a matching captured grand strategy. |
| `Relationships` | The directive's modifiers per civilization, with the turn each was set as `UpdatedTurn`. |

`IsStrategist` and `Waiting` appear only in decision refreshes. `IsStrategist` is true when the selected own turn end was steered. `Waiting` lists the choices the game held then, drawn from `Research`, `Policy`, and `Ideology`, only from that completion's own options and only when any was held. A fallback section cannot supply held choices. A steered turn end whose options failed still proves the mark, with no `Waiting`.

`get-victory-progress` with a `PlayerID` keeps the requester's own row whenever a public identity maps that civilization, even with no summary. A mapped rival appears only when its own summary records positive access for the requester. For example, Greece can have a victory row without a summary while Rome asks for its own report: Rome's report omits Greece, including as an influence target or contender, and no replacement contender is chosen. Shared totals and status stay, and a report without `PlayerID` is complete.

`get-game-settings` returns general metadata when `PlayerID` is omitted or negative. A nonnegative `PlayerID` also requests that player's `YouAre` identity: `Name` and `Leader` are the live display names, including custom civilization names and multiplayer nicknames. The stable civilization `Type` matches optional catalog `Uniques` and is removed from the returned identity. `PermanentTeammates` comes from cached public player information and refreshes when that cache is empty, so it lists other majors on the team only when the data is available. Missing catalog or teammate data preserves the basic identity; an unavailable requested identity returns an explicit tool error.

`GameSpeedMultiplier` is optional and is the game speed's positive `TrainPercent / 100`. Agents use it to scale briefing lookback and can keep the numeric value in situation recordings. The briefing lookup falls back from the numeric value to a recognized English speed name and then `1.0`. The store saves `gameSpeed` by name; [newspaper replay](../../vox-agents/newspaper/editorial/replay.md#source-storage-and-api) reads that name and uses an override or an assumed Standard multiplier when the name is unrecognized. Map grid dimensions and wrapping are stored internally for distance calculations; `get-game-settings` and `get-metadata` do not expose them, while `MapSize` remains public.
