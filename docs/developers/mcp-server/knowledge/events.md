# mcp-server: Events

When a game event is missing from a report, trace it from the DLL to the bridge feed, the game database, and the tool that reads it. For example, look for a worker's completed farm under `UnitBuildCompleted`, the stored name for the DLL's `PlayerBuilt` hook. If you are adding a hook, use the [event schema generation guide](../schemas/events.md#generating-schema-outputs).

```mermaid
flowchart TD
    A["Game DLL<br/>hooks and render cues"] --> B["Bridge Service<br/>event pipe and SSE"]
    B --> C["BridgeManager<br/>emits gameEvent"]
    C --> D{"KnowledgeManager<br/>routes by type"}
    D -->|"dll_status"| E["Connection state"]
    D -->|"Render:*"| F["RenderEvents<br/>and notification request"]
    D -->|"ordinary"| G["Knowledge store<br/>validates and writes GameEvents"]
```

The Bridge Service broadcasts to pipe and Server-Sent Events (SSE) clients. The MCP server prefers the local named pipe when `bridgeService.eventPipe.enabled` is on (off by default), and uses SSE if the pipe is off or unavailable. See the [bridge integration guide](../bridge.md#consuming-the-event-stream) for configuration and retries.

The [bridge message](../../../../bridge-service/src/types/event.ts) carries `type` and `payload`. Ordinary events carry an event `id` and may include `extraPayload` and `visibility`. There is no common timestamp field. DLL status messages can omit the ID; render cues carry `time` and `turn` inside the payload.

## DLL-status events

The [knowledge manager](../../../../mcp-server/src/knowledge/manager.ts) uses `dll_status` to track the connection. It needs an open store for both ordinary events and render cues, and ordinary events also wait for verified enum mappings (the game's IDs and their names).

- **On connect**, it verifies the [enum mappings](../database/overview.md#enum-mappings) and checks or switches the game context before attempting to register the Lua postprocessor. If registration returns false, the manager logs the failure and still sends `DLLConnected`.
- **If verification fails**, the manager can retry an unsuccessful checksum fetch. If the mappings differ, it closes the game context and pauses the game. Ordinary events stay blocked until the DLL reconnects and the mappings pass.
- **On disconnect**, if the DLL was connected, the manager clears the mapping check, marks the open store for resync, and sends `DLLDisconnected`.

## Render events

A **render cue** reports presentation activity such as a player panel switch. The manager strips `Render:` from the type and writes the cue name, `time`, `turn`, and remaining payload to `RenderEvents`.

The manager then calls [`MCPServer.sendNotification`](../../../../mcp-server/src/server.ts), which forwards only allow-listed names. The notification carries the turn and remaining payload. It uses the payload's numeric `playerID`, or `-1` if absent or nonnumeric. See the [OBS recording guide](../../vox-agents/agents/strategists/recording.md#productioncontroller-cutting-segments) for how these notifications start or extend a segment.

## Ordinary game events

Before delivery, the DLL adds any extra fields and [visibility flags](overview.md#visibility-the-fog-of-war) returned by the registered [Lua postprocessor](../../../../mcp-server/lua/event-visibility.lua). The server uses those flags as received. Inside the [store](../../../../mcp-server/src/knowledge/store.ts), an ordinary event goes through these steps in order:

1. **Find the schema and advance the turn.** An unknown raw type is logged and dropped. The turn encoded as `floor(ID / 1,000,000)` advances the manager's current turn only if it is higher.
2. **Resync if needed.** A store enters resync mode on opening or a DLL disconnect. The first ordinary event with a known schema prompts the store to delete `GameEvents` rows with `ID >=` its ID across the table, then leave resync mode. Replay can replace that tail. Other tables stay intact, and the triggering event can itself be dropped by the next steps.
3. **Apply early exclusions.** Drop `TileRevealed` if `PlayerID >= MaxMajorCivs` (22) and `IdeologyAdopted` if `extraPayload.BranchLocked` is truthy. Also drop any event if `PlotX` or `PlotY` equals the sentinel `-2147483647`, or if a truthy `OldPopulation` equals `NewPopulation`.
4. **Validate the original payload.** Zod checks it against the raw type's schema. An invalid payload is logged and dropped. See the [per-event payload reference](../../../../mcp-server/docs/events/md/) for individual layouts.
5. **Write using the stored name.** Merge the extra fields into the validated payload, enrich and localize enum fields, and attempt the `GameEvents` write with the ID, stored type, and visibility flags. The row uses the manager's current turn, which may be higher than the encoded turn. The handler then updates `lastID`; an insert failure is logged and can still be followed by this update.

| Raw type | Stored type | When tracing it |
| --- | --- | --- |
| `PlayerBuilt` | `UnitBuildCompleted` | A unit completed a build action on a plot. |
| `PlayerBuilding` | `UnitBuildStart` | A unit made progress on a plot build. `IsFirstTime` marks the start. |
| `UnitSetXY` | `UnitMoved` | |
| `EspionageNotificationData` | `EspionageResult` | See the spy report rules below. |
| `CityExtendsWLTKD` | `CityExtendsWeLoveKingDay` | |
| `IdeologyAdopted` | `PlayerAdoptPolicyBranch` | The raw hook reports policy branch unlocks outside the revolution path. The DLL skips forwarding the separate `PlayerAdoptPolicyBranch` hook. |

### What event reads show

**Great Person names.** `UnitCreated`, `GreatPersonExpended`, `DiplomaticMissionCompleted`, and `CityStateEmbassyEstablished` can attach a name if the owner's unit resolves to a named Great Person. Unit removal does not record a name. The Lua postprocessor saves the visibility flags already gathered from the event's plot and participants before adding the unit's own plot visibility.

The two diplomatic hooks run before consuming the unit so a named Great Diplomat can appear in the acting civilization's newspaper. Both `get-events` formats strip the name and its visibility metadata.

**Spy reports.** Both `get-diplomatic-events` formats require recorded visibility, `SourcePlayerID` matching the requester, a different major-civ target (slots 0 through 21), and a recognized result. For example, Egypt can see its own operation in Rome if it has recorded access. Rome cannot retrieve it through this tool.

The tool reads spy notifications stored as `EspionageResult` or under the older `EspionageNotificationData` name. The native `EspionageResult` hook supplies `SpyOwnerID` and city coordinates instead of `SourcePlayerID` and `TargetPlayerID`, so it does not qualify.

## Special events that do more than get recorded

Turn events that pass the ordinary checks can refresh game state. These are the checkpoints for the [knowledge collectors](overview.md#collectors):

| Event | Condition | Work triggered |
| --- | --- | --- |
| `PlayerDoTurn` | Any player | Set the active player to `PlayerID`. |
| `PlayerDoneTurn` | A major civ (`PlayerID < 22`) | Refresh that civ's opinions, strategy, persona, and military report. |
| `PlayerDoneTurn` | Barbarian slot (`PlayerID = 63`) | Take the round snapshot by convention: national summaries for living majors and city-states, cities for living players with cities, every player's options, and victory progress. |
| `PlayerDoneTurn` | Any player | After any refresh, set the active player to `NextPlayerID` and notify clients. |

The handler waits for the refresh reads, logs individual rejections, and continues to the notification.

### Victory and archives

On `PlayerVictory`, the handler saves victory metadata, attempts to save a replay, and waits for [archiving](../../../../mcp-server/src/knowledge/helpers/archive.ts) before sending the notification. In `archive/<experiment>/`, the server copies the latest modded single-player autosave and tries to add backups of the game database and the game's Vox Agents telemetry databases, plus the DLL capture package if available. SQLite backups work while Vox Agents still has telemetry databases open and include committed changes from the write-ahead log (WAL) in self-contained files.

Check the archive or logs for the outcome. A missing autosave stops archiving, and individual database, telemetry, or capture copies can fail.

### Archiving the DLL recording

When a DLL capture is available, the server packages it at `archive/<experiment>/<game-id>.zip` relative to its working directory. Without an override or stored experiment, the experiment is `none`. The ZIP has one game-ID root folder, excludes `tactical-training/`, and stores `stream.bin` without compression.

To package a finalized recording by hand, run from the repository root:

```sh
npm run archive:raw -- SOURCE_ROOT OUTPUT_DIRECTORY
```

Both paths use the [same ZIP script](../../../../scripts/maintenance/archive-raw.mjs). It replaces a previous ZIP only after the temporary ZIP is complete. Publication failure preserves the source and any earlier ZIP.

The manual command leaves the source in place. After successful publication, the server moves the source aside to a `.removing` folder and deletes it. Once the process stops, leftover `.partial` files and `.removing` folders can be cleaned up by hand.

## Injecting events

A **synthetic event** comes from a tool rather than a DLL hook. [`DynamicEventTool`](../../../../mcp-server/src/tools/abstract/dynamic-event.ts) assigns visibility from an explicit `VisibleTo` array if supplied, or from `PlayerID` otherwise. Its only registered subclass, [`relay-message`](../../../../mcp-server/src/tools/actions/relay-message.ts), exposes only the receiving `PlayerID` for access.

If an analyst relays a report from Egypt about Rome to Greece, the `RelayedMessage` gives Greece level 2 and every other slot level 0. Naming the source and subject grants neither access.

The tool has its own input schema. The [synthetic event helper](../../../../mcp-server/src/knowledge/helpers/dynamic-event.ts) uses IDs starting at offset 900,000 in the current turn's ID space, with a process-local counter that resets when the turn changes. It writes directly through the store, skipping the ordinary handler's schema validation, renaming, and `lastID` update.
