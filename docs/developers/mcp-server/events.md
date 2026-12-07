# mcp-server: Events

An **event** is one fact the game reports as a turn plays out: a city was founded, a unit finished building, war was declared, a player ended their turn. The MCP server records that stream and keeps its knowledge of the game current from it. A few events also mark moments when the server pulls a fresh snapshot or archives a finished game.

This page follows an event from the wire to the store for a developer new to the component. The knowledge code lives in `mcp-server/src/knowledge/`, with event consumption in `mcp-server/src/bridge/`. Event schemas sit in domain folders under `mcp-server/src/knowledge/schema/events/`, and that folder's generated `index.ts` maps each event name to its schema. Per-event reference pages stay in `mcp-server/docs/events/`.

```mermaid
flowchart TD
    A["Game event<br/>type, payload, timestamp"] --> B["Bridge service<br/>event pipe or SSE"]
    B --> C["BridgeManager<br/>re-emits gameEvent"]
    C --> D{"KnowledgeManager<br/>route by type"}
    D -->|"dll_status"| E["Connection state<br/>verify, pause, resync"]
    D -->|"Render:*"| F["RenderEvents<br/>and client notifications"]
    D -->|"ordinary"| G["Knowledge store<br/>validate, rename, store"]
    G --> H[("GameEvents<br/>per-game SQLite")]
    I["event-visibility.lua<br/>inside the game"] -.->|"visibility flags"| G
```

| Route | Recognized by | What happens | Stored in |
| --- | --- | --- | --- |
| **DLL status** | Type `dll_status` | Tracks the game connection and verifies the game before ordinary events are accepted. | Nothing |
| **Render** | Type prefixed with `Render:` | Records a presentation cue and forwards allow-listed names to clients. | `RenderEvents` |
| **Ordinary** | Any other type | Gets visibility flags, then validates, renames, and stores the event. | `GameEvents` |

## Where events come from

Events originate in the game and reach the MCP server through the [bridge-service](../bridge-service/overview.md). The server subscribes to the bridge's event feed, preferring the local named **event pipe** when `bridgeService.eventPipe.enabled` is on (off by default) and falling back to **Server-Sent Events** when the pipe is unavailable. The `BridgeManager` re-emits each one as a `gameEvent` for the rest of the server to handle.

The subscription itself is covered in [the bridge page](bridge.md); this page starts when an event arrives. Each event carries a type, a payload, and a timestamp. The knowledge manager (`knowledge/manager.ts`) listens for these events and decides what each one means.

## The pipeline

The manager sends each event to the handler for its type.

### DLL-status events

These track the game connection and never become knowledge:

- **On connect**, the manager checks its ID-to-name mappings against the live game (see [the enum mapping check](database.md#enum-mappings)). Only when they match does it confirm the game context, register the Lua function used for visibility analysis, and notify clients with `DLLConnected`.
- **On a mismatch**, it closes the open game context, pauses the game, and drops game events until the DLL reconnects.
- **On disconnect**, it puts the store into a resyncing state and notifies clients with `DLLDisconnected`.

### Render events

Types that begin with `Render:` are presentation cues for downstream consumers such as session recording. The manager strips the prefix and writes the cue to `RenderEvents`. For names on the notification allow-list in `server.ts`, it also forwards the cue to MCP clients as a notification carrying the player, turn, and payload. The segment controller in [media and recording](../vox-agents/platform/media.md) uses these cues to start and extend an OBS recording segment.

### Ordinary game events

These are the bulk of the stream and go to the store's event handler. A stored event passes through four steps; the first happens inside the game before delivery.

| Step | Where | What happens |
| --- | --- | --- |
| 1. Visibility analysis | In the game, `mcp-server/lua/event-visibility.lua` | The game decides which players could have witnessed the event and writes the per-player visibility flags (0 none, 1 basic, 2 detailed). Only the game knows who can see what, so the function is registered when the DLL connects. The recorded flags make an event respect fog of war when an agent queries it; see [the knowledge system](knowledge.md). |
| 2. Validation | `knowledge/store.ts` | The payload is checked against the event's Zod schema (in `knowledge/schema/events/`), the server's contract for the event's shape. An unknown type, or a payload that fails its schema, is logged and dropped. |
| 3. Name remapping | `knowledge/store.ts` | A few raw names are stored under a clearer name, so related signals land under consistent terms. |
| 4. Storage | `knowledge/store.ts` | The event is written to `GameEvents` with its ID, turn (advanced from `floor(ID / 1,000,000)`), type, payload, and visibility flags. Enum values are turned into readable names first, and the `lastID` metadata advances. |

Step 3 renames a handful of raw types.

| Raw type | Stored type | Why |
| --- | --- | --- |
| `PlayerBuilt` | `UnitBuildCompleted` | The build finished. |
| `PlayerBuilding` | `UnitBuildStart` | Fires on every work turn; the `IsFirstTime` flag marks the start. |
| `UnitSetXY` | `UnitMoved` | A unit changed plot. |
| `EspionageNotificationData` | `EspionageResult` | The notification is a spying outcome. |
| `CityExtendsWLTKD` | `CityExtendsWeLoveKingDay` | Spells out the abbreviation. |
| `IdeologyAdopted` | `PlayerAdoptPolicyBranch` | Fires on each branch unlock; the DLL skips the game's own event of that name. |

The handler also drops events that carry no new information: a `TileRevealed` from a player outside the major civs, a `PlotX` or `PlotY` value of `-2147483647` (a sentinel coordinate), unchanged population, and an `IdeologyAdopted` whose branch is locked.

`DiplomaticMissionCompleted` records the unit, city-state, and influence awarded by a successful mission. `CityStateEmbassyEstablished` records the embassy builder and host. Both hooks run before the unit is consumed so the visibility pass can record a named Great Diplomat. The newspaper reports these actions from the acting civilization’s records.

## Special events that do more than get recorded

Some ordinary events trigger extra work beyond storage, because they mark moments when the server should pull fresh state or archive a finished game. The getters behind the refreshes are described in [the knowledge system](knowledge.md).

| Event | Condition | Work triggered |
| --- | --- | --- |
| `PlayerDoneTurn` | `PlayerID` below 22 (`MaxMajorCivs`, the number of major-civ slots) | Refresh that civ's opinions, strategy, persona, and military report. One snapshot set per major civ turn, so normally at most 22 per round. |
| `PlayerDoneTurn` | `PlayerID` 63, the barbarian slot | Refresh player summaries and city information for everyone at once. The barbarian turn always ends last, so treating it as a sentinel runs the expensive whole-world snapshot once per round. |
| `PlayerDoTurn` | Every occurrence | Set the active player to `PlayerID`. |
| `PlayerDoneTurn` | Every occurrence | Set the active player to `NextPlayerID`. |
| `PlayerVictory` | At game end | Save a replay, archive the game's data, then notify clients. |

The victory archive holds the save, the game database, the telemetry databases, and, when present, the capture recording. Vox Agents may still have its telemetry databases open at that point, which is why `archiveGameData` copies the game database and each telemetry database through SQLite's backup rather than as raw files. Each archived database is one closed file that includes rows still waiting in the source's write-ahead log.

Doing the heavy work only at these checkpoints keeps it bounded.

The in-game newspaper panel sends `NewspaperRequest` with a generated event ID, like the diplomacy panel requests. Each request includes the reading seat, game turn, and request ID. A list request can select a paper; an open request identifies the paper and issue and can name an article. A pure observer identifies itself with `AsObserver`. MCP validates the payload and forwards it to Vox Agents on `vox-deorum/game-event`.

## Resync after a reconnect

The connection can drop and return, for example when a save is reloaded or the bridge restarts. Events recorded before the drop may then be replayed.

The store enters a resyncing state on disconnect. The first ordinary event after the reconnect deletes stored events with an ID at or after its own ID, then records from there. A replay therefore replaces history instead of double-counting it. The per-game database, keyed by game identity, keeps the server's knowledge of the game intact across interruptions.

## Injecting events

Events also flow inward from tools. A tool built on `DynamicEventTool` (see [the tools guide](tools.md)) writes a synthetic event straight into the store. `relay-message`, which records an analyst's relayed report (a diplomatic message, intelligence, or a rumor) as a game event, is currently the only one.

| Event source | Visibility computed by | Flags come from |
| --- | --- | --- |
| Real game event | `event-visibility.lua` inside the game | Who witnessed the event. |
| Injected event | `composeVisibility` in `knowledge/helpers/visibility.ts`, a pure TypeScript function with no view of the game | Full visibility (2) to the player IDs named in the tool's `VisibleTo` argument, or to its `PlayerID` when that is omitted; 0 to everyone else. |

**Injected events carry only the visibility you give them.** Nothing in the game adjusts that list, so their visibility is entirely your responsibility. The base class also stores the event under a synthetic ID from the turn's reserved 900,000 block and skips the schema validation and renaming that ordinary events pass through.

## Generating schema outputs

Run the generators when you add or change an event schema.

| Script | Regenerates |
| --- | --- |
| `node mcp-server/scripts/events/generate-index.js` | The schema map, `mcp-server/src/knowledge/schema/events/index.ts`. |
| `node mcp-server/scripts/events/generate-event-hpp.js` | `CvConnectionSchema.h` and `CvConnectionSchema.cpp` in the same folder. |

Both scripts discover schemas recursively and sort by event name, so folder grouping does not change map ordering. They resolve paths from their own location, so they work from any working directory.

The schema file name becomes the native schema key, and `ForwardGameEvent` drops any hook whose name has no key. Name a schema after the string the hook fires under in `CustomMods.h`, not after its `GAMEEVENT_` macro. For example, `GAMEEVENT_PlayerAnarchy` fires as `PlayerAnarchyBegins`, so its schema is `politics/PlayerAnarchyBegins.ts`.

The native outputs land in `mcp-server/src/knowledge/schema/events/`. The DLL keeps committed copies in `civ5-dll/CvGameCoreDLL_Expansion2/`, so copy the regenerated header and source there by hand, keep the DLL copies identical to the generated files, and rebuild the DLL.

### Refresh the game hook inventory

Regenerate the inventory whenever the DLL adds or changes hooks, changes the blacklist, or changes the native schema map. Run from the repository root:

```sh
node mcp-server/docs/events/extract-cpp-callhooks.js --summary-only
```

The extractor scans GameCore for `GAMEEVENTINVOKE_HOOK`, named `LuaSupport::CallHook` calls, and direct named `ForwardGameEvent` calls. It resolves hook names through `CustomMods.h` and uses the blacklist and native schema map to tell which hooks can reach the bridge. The coverage test checks the inventory against the MCP schema index and, when the DLL sources are available, compares it with a fresh scan. The scan does not evaluate game settings or filters such as the `TileRevealed` unit owner check.

The coverage test fails when a hook that is not blacklisted has no native schema. To stop the DLL from sending a hook, add it to the blacklist in `ForwardGameEvent` instead of deleting its schema. `PietyChange` and `PietyRateChange` are blacklisted this way.

## Where the details live

The per-event schemas and descriptions are reference data and stay in the component.

| Path | Contents |
| --- | --- |
| `mcp-server/docs/events/md/` | Human-readable per-event pages. |
| `mcp-server/docs/events/json/` | Machine-readable per-event schemas. |
| `mcp-server/docs/events/game-events-summary.json` | Current native hook inventory and forwarding status. |
| `mcp-server/docs/strategies/event-categories.json` | Category tags. |
| `mcp-server/docs/tools.md` | The event-query tools, `get-events` and `get-diplomatic-events`. |
