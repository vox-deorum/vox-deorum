# mcp-server: Events

When a game event is missing from a report, trace it from the DLL to the bridge feed, the game database, and the tool that reads it. For example, look for a worker's completed farm under `UnitBuildCompleted`, the stored name for the DLL's `PlayerBuilt` hook. If you are adding a hook, use the [event schema generation guide](../schemas/events.md#generating-schema-outputs).

```mermaid
flowchart TD
    A["Game DLL<br/>hooks and render cues"] --> B["Bridge Service<br/>event pipe and SSE"]
    B --> C["BridgeManager<br/>emits gameEvent"]
    C --> D{"KnowledgeManager<br/>routes by type"}
    D -->|"dll_status"| E["Connection state"]
    D -->|"PlayerLeftGame"| H["Immediate notification<br/>not stored"]
    D -->|"Render:*"| F["RenderEvents<br/>and notification request"]
    D -->|"ordinary, one at a time"| G["Knowledge store<br/>validates and writes GameEvents<br/>and turn checkpoints"]
```

The Bridge Service broadcasts to pipe and Server-Sent Events (SSE) clients. The MCP server prefers the local named pipe when `bridgeService.eventPipe.enabled` is on (off by default), and uses SSE if the pipe is off or unavailable. See the [bridge integration guide](../bridge.md#consuming-the-event-stream) for configuration and retries.

The [bridge message](../../../../bridge-service/src/types/event.ts) carries `type` and `payload`. Ordinary events carry an event `id` and may include `extraPayload` and `visibility`, and an event from a hook with a [registered capture](#capturing-state-with-an-event) also carries `snapshot` or `snapshotError`. There is no common timestamp field. DLL status messages can omit the ID; render cues carry `time` and `turn` inside the payload.

## DLL-status events

The [knowledge manager](../../../../mcp-server/src/knowledge/manager.ts) uses `dll_status` to track the connection. It needs an open store for both ordinary events and render cues, and ordinary events also wait for the connection's context check, which verifies the enum mappings (the game's IDs and their names) and the game.

- **On connect**, it verifies the [enum mappings](../database/overview.md#enum-mappings), checks or switches the game context, and registers two gameplay Lua hooks: the [visibility postprocessor](#ordinary-game-events) and the [turn checkpoint capture](#turn-checkpoints). It tries both even if one fails and logs each outcome. Once the check has verified the game and its store is open, it sends `DLLConnected` with the connection's new [`Timeline`](overview.md#manager-and-store-lifecycle); a client that has not been told about the game gets `GameSwitched` with the same `Timeline` just before it. Both wait for the connection's latest check, so a client is not told about a game while a later check is running or after one fails. Loading a save starts a new connection, so both hooks are registered again, even for the same game.
- **When the event stream connects** without a `dll_status`, the bridge does not replay the earlier one. This happens when MCP starts with a game already running, when the event pipe takes over from SSE, or when the event stream reconnects. After a real feed drop the manager refreshes DLL status through the Bridge health check before checking the game. A newer status event takes precedence over the health reply. A real feed drop retires the connection and marks its store for resync behind received events. The reconnect gets a new timeline, reads the headless host again with game data snapshots, verifies the mappings and registers both hooks again, even for the same game. A check on a connection that is still open, such as an SSE-to-pipe takeover, keeps its mappings and registrations if it finds the same game on the same or a later turn. A different game or an earlier turn shows that the DLL loaded a save unseen, so the manager starts a new timeline and verifies and registers again. A new connection starts from the reported turn and active player, or newer turns received during its check, and missing-capture warnings start over. These checks do not send `DLLConnected`, but they do send `GameSwitched` to a client that has not been told about the game. MCP makes the same announcement one second after a client can receive notices, which over HTTP is when it opens its event stream.
- **Reports after a reload.** While verification is pending or fails, report requests return `NO_PICTURE` without waiting for the check to close the old store. A store waiting to resync still holds the turns a reload may undo. When a check verifies the game, [recorded reports](overview.md#recorded-reports) of that store stop below the first event of the turn the game reports, or of an earlier turn received during the check. A reload to turn 90 therefore hides turns 90 and later from every report, `get-report-context` and both event tools, even before the replayed events arrive and the resync deletes them. The cap only lowers until resync publishes both retained heads together and lifts it. A report reading across a timeline change or newly lowered cap fails with `TIMELINE_MISMATCH`.
- **If verification fails**, the manager can retry an unsuccessful checksum fetch. If the mappings differ, it closes the game context and pauses the game. Ordinary events stay blocked until the DLL reconnects and the mappings pass.
- **On disconnect**, if the DLL was connected, the manager forgets the mapping check and registrations and sends `DLLDisconnected` at once. With game data snapshots, it stops new external reads at once. It closes the snapshot and marks the open store for resync only after the events received before the disconnect are recorded.
- **When the player leaves the game**, VD's mod broadcasts `PlayerLeftGame` with a `Reason`: `menu` (main menu), `load` (another save) or `quit` (desktop). The manager sends it to clients on arrival and does not store it. Like `DLLDisconnected`, it skips the event queue, so it goes out before the disconnect even while MCP works through a backlog. It needs a connection but no open store, so it also goes out while a new connection is being checked. An event without a connection or with another reason is logged and dropped. The notification has player ID `-1`, the event's turn and ID, and `Reason` and the connection's `Timeline` as data. `Timeline` is null while the connection's first check runs. Turn ends queued earlier can arrive after it, with a smaller `latestID`; after `load`, a turn end on the same `Timeline` with a larger one shows that the save failed to load and the game goes on.
- **On shutdown**, the manager stops taking events, waits for the queued ones, removes the capture with `Game.UnregisterFunction` while the bridge is still running, and closes the store. A failure to remove it is logged. A disconnected DLL clears its registrations when it loads a save anyway.

## Render events

A **render cue** reports presentation activity such as a player panel switch. The manager strips `Render:` from the type and writes the cue name, `time`, `turn`, and remaining payload to `RenderEvents`. Render cues are handled on arrival, without waiting for ordinary events queued before them.

The manager then calls [`MCPServer.sendNotification`](../../../../mcp-server/src/server.ts), which forwards only allow-listed names. The notification carries the turn and remaining payload. It uses the payload's numeric `playerID`, or `-1` if absent or nonnumeric. See the [OBS recording guide](../../vox-agents/agents/strategists/recording.md#productioncontroller-cutting-segments) for how these notifications start or extend a segment.

## Ordinary game events

Before delivery, the DLL adds any extra fields and [visibility flags](overview.md#visibility-the-fog-of-war) returned by the registered [Lua postprocessor](../../../../mcp-server/lua/event-visibility.lua). The server uses those flags as received.

Every ordinary event belongs to a turn, encoded in its ID as `floor(ID / 1,000,000)`. Event `81000412` belongs to turn 81. The manager records ordinary events **one at a time in arrival order**, which is the game's order, so a slow event holds back the ones after it instead of finishing after them. On arrival, it does three things before the event waits its turn:

- It binds the event to the store that is open, the current DLL connection and that connection's latest context check. The event is recorded only in the store that this check verified for the connection's game, so an event received during the check waits for it. It is dropped if the check fails or never finishes, for example when the game reports no identity or the DLL disconnects during the check, if the check finds a different game, or if another store has opened by the time its turn comes. Events received before a later check still go to the store verified before it. An event never moves to a game loaded later, and an event of a newly loaded game never reaches, or resyncs, the previous game's store.
- If the event type is known, its turn advances the manager's **live turn** when it is higher, even if no store is open to take the event. Tools that read the live game, actions and [synthetic events](#injecting-events) use the live turn, so they stay current while MCP works through a backlog. While the connection's latest context check has not yet found which game the connection runs, the turns received wait with that check. They count once it finds the game and are dropped with their events if it fails, so a turn of a newly loaded game never reaches the previous game's live turn or the turn saved with its store. A new connection, including one that loads an earlier save or reconnects the event feed after a feed drop, starts from the turn the game reports, or a newer turn received during its check, then follows later events. A later check of the same connection that finds the same game, such as when the event pipe takes over from SSE, keeps the live turn and active player and adds only newer turns received during the check, so neither moves back.
- Game context checks and switches queue in the same order, so a check waits for the events received before it, and a reload of the enum mappings never changes the names of an event already received.

Inside the [store](../../../../mcp-server/src/knowledge/store.ts), an ordinary event goes through these steps in order. The next event starts only after this one's writes:

1. **Find the schema.** An unknown raw type is logged and dropped.
2. **Resync if needed.** A store enters resync mode on opening or a DLL disconnect. The first ordinary event with a known schema prompts the store to delete `GameEvents` rows with `ID >=` its ID across the table, then leave resync mode. Replay can replace that tail. In the same transaction it deletes the [completion records](overview.md#completion-records) of those events and removes the [checkpoint links](overview.md#checkpoint-provenance) of observations from them. The observation rows themselves stay, as do other tables, and the triggering event can itself be dropped by the next steps. If the transaction fails, nothing changes, the event is still recorded, reports stay capped, and the next event retries the resync from the same ID.
3. **Apply early exclusions.** Drop `TileRevealed` if `PlayerID >= MaxMajorCivs` (22) and `IdeologyAdopted` if `extraPayload.BranchLocked` is truthy. Also drop any event if `PlotX` or `PlotY` equals the sentinel `-2147483647`, or if a truthy `OldPopulation` equals `NewPopulation`.
4. **Validate the original payload.** Zod checks it against the raw type's schema. An invalid payload is logged and dropped. See the [per-event payload reference](../../../../mcp-server/docs/events/md/) for individual layouts.
5. **Write using the stored name.** Merge the extra fields into the validated payload, enrich and localize enum fields, and attempt the `GameEvents` write with the ID, stored type, and visibility flags. The row uses the event's own turn, even when MCP records it many turns later. The handler then updates `lastID`; an insert failure is logged and can still be followed by this update.
6. **Record the turn checkpoint and notify.** `PlayerDoTurn` and `PlayerDoneTurn` update the active player, and `PlayerDoneTurn` first stores its [turn checkpoint](#turn-checkpoints) and completion record. Then the store sends the event's notification, labeled with the event's turn. A client that reacts to a notification therefore finds that event, its checkpoint, and every earlier event stored.

Reports see an event once it is fully processed: an ordinary event after its write, and a `PlayerDoneTurn` after its checkpoint and completion record, even when its capture failed. [`get-report-context`](../tools.md#recorded-reports) reports these heads and the verified connection. Ordinary report calls read the newest safe data; the active seat's decision refresh selects its latest own completion and reads events through that ID.

Each notification's `data` carries the event's payload and `Timeline`, the timeline of the connection the event arrived on, which can be older than the current one by the time the notice is sent. A `PlayerDoneTurn` notice also carries `Steered`: `true` when the game captured that major's turn end with its strategist mark set, and `false` otherwise, including when the capture was missing or failed. A seat can restore its mark from this alone, whether or not its reports succeed.

| Raw type | Stored type | When tracing it |
| --- | --- | --- |
| `PlayerBuilt` | `UnitBuildCompleted` | A unit completed a build action on a plot. |
| `PlayerBuilding` | `UnitBuildStart` | A unit made progress on a plot build. `IsFirstTime` marks the start. |
| `UnitSetXY` | `UnitMoved` | |
| `EspionageNotificationData` | `EspionageResult` | See the spy report rules below. |
| `CityExtendsWLTKD` | `CityExtendsWeLoveKingDay` | |
| `IdeologyAdopted` | `PlayerAdoptPolicyBranch` | The raw hook reports policy branch unlocks outside the revolution path. The DLL skips forwarding the separate `PlayerAdoptPolicyBranch` hook. |

### What event reads show

**Ancient ruins.** `GoodyHutReceivedBonus` stores the localized notification in `GoodyType` and the reward's `GoodyHuts.Type` in `GoodyKey`. For example, a map always has the key `GOODY_MAP`, regardless of the game's language.

**Great Person names.** `UnitCreated`, `GreatPersonExpended`, `DiplomaticMissionCompleted`, and `CityStateEmbassyEstablished` can attach a name if the owner's unit resolves to a named Great Person. Unit removal does not record a name. The Lua postprocessor saves the visibility flags already gathered from the event's plot and participants before adding the unit's own plot visibility.

The two diplomatic hooks run before consuming the unit so a named Great Diplomat can appear in the acting civilization's newspaper. Every format of `get-events` and `get-diplomatic-events` strips the name and its visibility metadata, and the stored event keeps them.

**City-state missions and embassies.** `DiplomaticMissionCompleted` and `CityStateEmbassyEstablished` belong to the Diplomacy report, and `get-diplomatic-events` returns them to viewers with recorded access. Filtering by `OtherPlayerID` keeps the ones that civilization sent. The formatted history says, for example, that Egypt completed a Great Diplomat mission to Geneva (+90 influence) or established an embassy there.

**Unique luxury placements.** `PlaceResource` belongs to the Economy report and is left out of diplomatic history. `get-events` hides its resource from a viewer who has not revealed it. Vox Populi places Indonesia's luxury copies without sending this event, so its reports do not show them. The only sender is the Community Patch version of the ability with `EVENTS_AREA_RESOURCES` on. It asks a mod to place the resource, so the event does not confirm that anything was placed.

When Vox Agents [trims a long event report](../../../../vox-agents/src/knowledge/events/event-importance.ts), missions and embassies rank with diplomatic shifts and placements with progress, so all three outlast the noise cut.

**Capital links, blockades and monopolies.** `CityCapitalConnectionChanged`, `CityBlockadeChanged` and `ResourceMonopolyChanged` belong to their owner alone. The Lua postprocessor still adds the player and city names, then replaces the flags: the major civ named by `PlayerID` gets full access and everyone else gets none, including teammates and civs that can see the city. Without the postprocessor, no one has access. Consolidated `get-events` output leaves out `false` values but keeps a blockade's `Status: false`, which says the full blockade ended. For example, York's owner reads `Status: false` when York's blockade is lifted. All three belong to the Economy report, and blockades to Military too. Trimming ranks blockades with force changes and the other two with progress.

**Spy reports.** Both `get-diplomatic-events` formats require recorded visibility, `SourcePlayerID` matching the requester, a different major-civ target (slots 0 through 21), and a recognized result. For example, Egypt can see its own operation in Rome if it has recorded access. Rome cannot retrieve it through this tool.

The tool reads spy notifications stored as `EspionageResult` or under the older `EspionageNotificationData` name. The native `EspionageResult` hook supplies `SpyOwnerID` and city coordinates instead of `SourcePlayerID` and `TargetPlayerID`, so it does not qualify.

## Capturing state with an event

A **capture** is a gameplay Lua function that MCP registers for one hook. The game runs it while it is still handling that hook, waits for the result, and sends the result in the event's `snapshot` field. The snapshot therefore describes the game at the moment of the event, even when MCP handles the event turns later. A separate Lua read requested after the event would wait in the game's queue and could describe a later turn.

```mermaid
sequenceDiagram
    participant M as MCP server
    participant D as Game DLL
    participant B as Bridge
    M->>D: Register !CaptureGameEvent.PlayerDoneTurn in gameplay Lua
    Note over D: PlayerDoneTurn fires on turn 81
    D->>D: Visibility postprocessor, then the capture
    D->>B: game_event 81000412 with snapshot of turn 81
    B->>M: The same event at its place in the stream
```

MCP registers one capture, for `PlayerDoneTurn`, to record [turn checkpoints](#turn-checkpoints). The manual [capture probe](../../../../scripts/tests/event-capture-probe.mjs) shares four of its Lua readers but registers its own round-only capture under the same name, which replaces MCP's capture, and removes it when it exits. Run the probe only on a separate test game and bridge with no normal MCP attached, or that game records no checkpoints.

### Registering a capture

Name the function with `eventCaptureName(eventType)` from [`bridge/protocol.ts`](../../../../mcp-server/src/bridge/protocol.ts), for example `!CaptureGameEvent.PlayerDoneTurn`, and register it through `executeLuaScript(script, "gameplay")`. The function receives the hook name and the event's payload and returns the snapshot, or `nil` to send the event without one:

```lua
Game.RegisterFunction("!CaptureGameEvent.PlayerDoneTurn", function(eventType, payload)
  if payload.PlayerID ~= 63 then return nil end  -- Only the barbarian slot, which ends the round
  return { Turn = Game.GetGameTurn(), Players = readPlayers() }
end)
```

| Rule | Reason |
| --- | --- |
| Register in gameplay Lua. | The capture runs where the visibility postprocessor runs. On desktop VP64, registering the name from client Lua raises a Lua error and leaves an existing gameplay registration in place. 32-bit and standalone VP64 have one Lua state, so either target works there. |
| Register again on every new DLL connection and after loading a save, and unregister with `Game.UnregisterFunction` when done. | Loading a save restarts the connection service and clears every registration. A bridge or MCP reconnect without a load keeps the old registration, so the new one replaces it. |
| Read game state only, through gameplay bindings. Do not change state, fire events, or wait on anything outside the game, including `Game.CallExternal` and `Game.ProcessConnectionMessages`. | The game waits for the capture. Work it starts could overtake the event it describes. |
| Return `nil` for events that need no snapshot. | An event whose capture returns `nil` is sent exactly as it would be without a capture. |
| Keep it fast. | Every selected hook holds the game for the whole capture. Each one adds a `Capture` line with its timings to the DLL's connection log. |

Hooks fired inside a city capture or a city's destruction are held until that operation ends, so their captures see the state after it. `PlayerDoneTurn` is never held back.

### What a snapshot can hold

The DLL converts the result without calling metamethods or coercing values:

| Lua value | JSON |
| --- | --- |
| `true`, `false`, a finite number, a UTF-8 string | The same value. Whole numbers up to 2^53 stay integers. Other numbers keep up to 17 significant digits, so `0.1` stays `0.1` and the largest finite double stays finite. `false`, `0` and `""` are snapshots like any other. |
| A table whose keys are exactly 1 to N | An array. |
| Any other table with string or whole-number keys, including `{}` | An object. A whole-number key becomes its decimal string, so `{ [8192] = x }` becomes `{ "8192": x }`. |
| A function, userdata, thread, NaN or infinity, a string that is not UTF-8 or holds a NUL byte, a table key that is not a string or whole number such as `{ [1.5] = true }`, a table with a metatable, a table that contains itself, more than 32 nested tables, or keys that collide in JSON such as `1` and `"1"` | The event is sent with a `CAPTURE_FAILED` error. The same table may appear in several places. |

| Limit | Value | What happens beyond it |
| --- | --- | --- |
| Snapshot JSON | 16 MiB, counted after escaping, without the rest of the event | `SNAPSHOT_TOO_LARGE` |
| Conversion memory | 32 MiB of ArduinoJson pool. Each hook starts from the pool size of its last success, 128 KiB at first, and doubles it until the snapshot fits. | `SNAPSHOT_TOO_LARGE` |

The snapshot limits are independent of the base event limits. The base event also grows from 128 KiB to a 32 MiB conversion pool and can contain up to 16 MiB of escaped JSON. If the base fits and a selected snapshot does not, the base still arrives with `snapshotError`.

For scale, the [capture probe](../../../../scripts/tests/event-capture-probe.mjs) took the player summaries, cities, every major civilization's options and victory progress at the end of four rounds of a late-game Standard map game on VP64 headless (turns 378 to 381, 21 or 22 living players, 92 cities). Each snapshot was 276 to 280 KB of JSON and used about 545 KB of pool, so both limits leave a margin of more than 50 times. It held the game for 80 to 135 ms, almost all of it in the Lua reads. Large maps and the 32-bit build have not been measured yet.

### When a capture fails

The event is still sent with its original `id`, `payload`, `extraPayload` and `visibility`, and play continues. In place of `snapshot` it carries a `snapshotError`, whose message has at most 256 UTF-8 bytes:

```json
"snapshotError": { "code": "CAPTURE_FAILED", "message": "attempt to index a nil value" }
```

| Code | When |
| --- | --- |
| `CAPTURE_FAILED` | The function raised an error or is missing from gameplay Lua, the result is not plain data as described above, or snapshot memory could not be allocated. The message names the cause, such as the Lua error or `Snapshot contains a table that contains itself`. |
| `SNAPSHOT_TOO_LARGE` | The snapshot passed one of the limits above. |

### Delivery

| Situation | Result |
| --- | --- |
| The bridge or MCP reads slowly but stays connected | Every event arrives whole and in order. The DLL finishes a partly sent event before starting the next, and the bridge sends each event with a snapshot right after the events before it. Each snapshot still describes its own event's turn. |
| A capture fails | The original event with `snapshotError`, as above. |
| The DLL-to-bridge or bridge-to-MCP link drops mid-event | That event can be lost. The DLL discards output queued for the old connection and any capture that finishes after it ended, and neither hop replays or substitutes anything. The new connection starts at its next complete event, and the knowledge manager registers the capture again. |

A transport reconnect is separate from game resync: after a disconnect the [store](#ordinary-game-events) replaces its event log from the next event it sees, which the game's own replay can supply. MCP does not deduplicate by event ID, because a reload or replay can reuse IDs.

## Special events that do more than get recorded

Turn events that pass the ordinary checks also set the active player, and `PlayerDoneTurn` records a turn checkpoint. `PlayerVictory` starts the [archive](#victory-and-archives).

| Event | Condition | Work triggered |
| --- | --- | --- |
| `PlayerDoTurn` | Any player | Set the active player to `PlayerID`. |
| `PlayerDoneTurn` | A major civ (`PlayerID < 22`) whose strategist mark is not set | Record that civ's [turn checkpoint](#turn-checkpoints): opinions, strategy, persona and military report (unit map and tactical zones). |
| `PlayerDoneTurn` | A major civ whose strategist mark is set (`IsVoxStrategist()`) | The same, plus the world as the round end records it (national summaries, cities and victory progress), and the options ranked for that civ with the choices the game holds for it and whether the first-tenet window is open. |
| `PlayerDoneTurn` | A city-state (`PlayerID` 22 to 62) | Nothing. The capture returns `nil` before reading anything. |
| `PlayerDoneTurn` | Barbarian slot (`PlayerID = 63`), which ends the round by convention | Record the round checkpoint: national summaries for living majors and city-states, cities of living players, options of every living major, and victory progress. |
| `PlayerDoneTurn` | Any player | After the checkpoint, write its [completion record](overview.md#completion-records), set the active player to `NextPlayerID` and notify clients. |

### Turn checkpoints

A **turn checkpoint** records what the game looked like when a civilization finished its turn, so the history exists even when no seat asks for reports. The [capture](#capturing-state-with-an-event) `!CaptureGameEvent.PlayerDoneTurn` takes it inside the game while the game handles the event. The store records it under the event's turn when that event's turn to be recorded comes, however late that is.

The [capture script](../../../../mcp-server/src/knowledge/turn-checkpoint-capture.ts) is assembled from the same Lua readers the [collectors](overview.md#collectors) call for live reads, and returns one section per collector, such as `PlayerOpinions` or `MilitaryReport`. Each section goes through that collector's own result processing, so a checkpoint stores the same tables, fields and visibility as a live read, without live-only fields such as the strategist flag in options. Each stored observation carries the event's turn and its [checkpoint link](overview.md#checkpoint-provenance). MCP sends no further Lua requests for the captured sections. When a recorded summary names a player with no recorded identity, such as one that appeared mid-game, MCP asks the game for identities once per player and store and waits for the result before publishing the checkpoint. A response from a switched connection is discarded. To add a collector to the checkpoint, add its reader and section to the capture script and its result processor to `recordTurnCheckpoint` in the same file.

**Steered turn ends.** A major whose strategist mark is set (`IsVoxStrategist()`) at its turn end is steered. Its capture also reads the world sections a round end records, `PlayerSummaries`, `CityInformations` and `VictoryProgress`, each about every player, and `PlayerOptions` for that major alone, read with `readPlayerOptions(playerID)` so the options are ranked for it. The snapshot carries `Steered = true` to say so. Only this capture reads the mark, so round ends and unmarked majors capture the same sections either way. Options rows add three columns:

| Column | Steered turn end | Round end |
| --- | --- | --- |
| `Waiting` | The choices the game holds for the player at its turn end, a list of `Research`, `Policy` and `Ideology`, or `[]` when it holds none. | Null, because the game only holds choices for a marked player. |
| `FirstTenetWindowOpen` | `1` when the player can pick its first ideology tenet, otherwise `0`. | The same. |
| `Directives` | The player's own instructions, [frozen](overview.md#directives) at this event. | The same, for every living major. |

**Completion.** After the sections, the store writes the turn end's [completion record](overview.md#completion-records), even when the capture failed or recorded nothing, and only then notifies clients. Its kind is `steered`, `major`, `round`, `other` or `failed`, and it lists each section that recorded successfully. [Recorded reports](overview.md#recorded-reports) select their sections from these records, so a section that failed is never mistaken for one that was empty.

A failure records less, never data from another turn:

| Situation | Result |
| --- | --- |
| The event has no snapshot, for example because the capture was not registered yet, or it carries a `snapshotError` (`CAPTURE_FAILED` or `SNAPSHOT_TOO_LARGE`) | Nothing is recorded for that checkpoint, its completion record has kind `failed` and no sections, and its notice carries `Steered: false`. The event and its notification still go through. The log warns once per reason on each DLL connection, with the event ID, player and reason, and logs repeats at debug level. MCP does not read the live game instead, because that read would describe a later turn. |
| One section is missing, malformed or fails to save | That section is skipped with a warning naming it and the checkpoint, and its completion record leaves it out. The other sections and later events are recorded. A section is malformed when a container its processing reads has the wrong shape, for example a military report without its zone table or an opinion that is not a list. An empty container, such as a round with no cities or a report with no zones, is valid, records nothing and is listed as a success. |
| The completion record fails to save | The error is logged and the notification still goes out. Reports find no sections from that turn end and use earlier ones. |

Each capture holds the game while it runs, and the DLL logs how long in a `Capture` line of its connection log. In a late-game Standard self-play run with 8 living majors and 92 cities, a major's capture spent about 1.3 to 3.3 ms in Lua, a round-end capture 69 to 110 ms, and a city-state capture under 0.1 ms. A whole round held the game about 200 to 240 ms, including the DLL's existing [20 ms throttle](../../civ5-dll/connection.md#event-capture) when five or more messages wait to be sent.

Steered turn ends cost more. On the same save (79 by 53 plots, 8 living majors, 14 city-states, 92 cities, turns 378 to 384) with every major marked:

| Measure | Every major steered | No major steered |
| --- | --- | --- |
| Hold per major's turn end | 75 to 135 ms, median 95 ms, almost all in Lua | 1.4 to 2.6 ms in Lua |
| Snapshot per major's turn end | 282 to 315 KB | 14 to 45 KB |
| Hold per round, all captures | 895 to 948 ms (4 rounds) | 220 ms (1 round) |
| Game time per turn | 10.7 to 11.7 s | 10.6 s |
| Database growth per round, after vacuum | 4.4 to 4.8 MB | 2.7 MB |

Each steered major therefore adds about 85 ms of hold and about 240 KB of database per turn in the late game. The round end's capture is unchanged at 76 to 98 ms.

### Victory and archives

The victory event is recorded in order under its own turn. Its archive work then runs alongside later events, which keep being recorded, and the `PlayerVictory` notification carries the event's turn.

On `PlayerVictory`, the handler saves victory metadata, attempts to save a replay, waits about 15 seconds for the last writes, and then [archives](../../../../mcp-server/src/knowledge/helpers/archive.ts) the game. In `archive/<experiment>/`, the server copies the latest modded single-player autosave and tries to add backups of the game database (`<gameId>_<time>.db`) and the game's Vox Agents telemetry databases, plus the DLL capture package if available. SQLite backups work while the databases are still open and include committed changes from the write-ahead log (WAL) in self-contained files.

The `PlayerVictory` notification follows every archive attempt, including a failed one, so receiving it does not mean the archive succeeded. Its `data` says what Vox Agents may clean up:

| Field | Meaning |
| --- | --- |
| `gameID` | The game the attempt archived. |
| `archivedTelemetry` | `{ source, archive }` pairs of absolute paths, one per seat telemetry database (`<gameId>-player-<N>.db`) whose copy succeeded. Empty after a failed attempt. |
| `attemptId` | The ID cleanup must match, or `null` when no seat copy succeeded. |

Each victory belongs to the store that received it: it archives that store's own database and is never redirected to a game loaded later. Victories on one store run one at a time. If Civ V has loaded a different game before or during the autosave copy, the archive fails and the working databases are kept.

Check the archive or logs for the outcome. A missing autosave stops archiving, and individual database, telemetry, or capture copies can fail. A seat telemetry database is not copied, and is kept, when its archive name already exists (for example, a seat that started fresh after an earlier cleanup) or when two strategist folders hold files with the same name. Other telemetry files of the game, such as a `<gameId>-player-<N>.telepathist.db` with generated summaries, replace their earlier archive copy and are never deleted.

#### Headless autoplay with retention

When the standalone host opts into retention, MCP reads `VoxDeorumHost` (the host's unique save prefix) and `VoxDeorumRetention` (`saves` and `rlRecording`) from the live client Lua context. It archives into a private `<gameId>-archive-<uuid>/` folder beside the working game database. The copies include the game database and exact seat telemetry files even when the session intends to discard them after extracting its summary. With `saves: "final"`, only the host's `<prefix>-Victory.Civ5Save` is copied; with `saves: "none"`, there is no save copy. A missing requested save fails the attempt but does not stop the database copies. Capture is packaged only when requested, from `VOX_RL_CAPTURE_ROOT` or the default Civilization V user folder's `VoxDeorumRL` directory.

After the victory event leaves admitted work, the knowledge manager closes that same store and refreshes its game database snapshot before sending `PlayerVictory`. The notification retains the player ID, turn, event ID and the ordinary data fields and adds:

| Field | Meaning |
| --- | --- |
| `hostPrefix` | The standalone host that played the game. |
| `victoryType` | The numeric victory type ID from the event. |
| `archiveSucceeded` | True only when the requested copies and final game database refresh and removal succeeded under the current attempt. |
| `archiveFolder` | Absolute local attempt folder, or `null` if none was created. |
| `databasePath`, `savePath`, `recordingPath` | Absolute paths of successful copies, or `null` for missing or unrequested copies. A database copy reported on failure may precede the final refresh. |

The attempt ID also protects final game database cleanup and is present for a guarded attempt even with no seats. A failed or superseded attempt cannot report success; a stale store or superseded attempt grants no seat cleanup permission. A partial archive may still grant permission for individual successfully copied seats. The session checks the game and host identities, verifies every expected seat and waits for those seats to finish their snapshots before publishing its summary and requested artifacts. A false or absent archive result cannot count as completion. Without retention, the ordinary archive and notification behavior above stays the same.

### Deleting working databases after the archive

Each owner deletes its working database when it closes it, and only if the archive then holds everything in it:

- **Game database** (`mcp-server/data/<gameId>.db`): the store closes on a game switch, after a mapping mismatch, at server shutdown, or after a retained victory. Closing stops admitting tool calls, events, render events and autosaves, waits for work already admitted (including a victory still in progress), writes the final save, and closes the connection. If the store's last victory archived the database, the archive copy is rebuilt from the closed database, replacing the earlier copy, and the working database and its `-wal` and `-shm` files are deleted. A game reopened under the same ID waits for this and starts with a fresh database.
- **Seat telemetry databases**: each seat deletes its own after it closes, as described in [the workspace store page](../../vox-agents/workspace/store.md#after-the-game-is-archived).

| Situation | Working database |
| --- | --- |
| Archive and this database's copy succeeded, refresh at close succeeded | Deleted with its sidecars |
| Archive failed or never ran (for example, no autosave), or a later victory's attempt failed | Kept |
| This database's copy failed | Kept |
| The refresh at close, or the close itself, fails | Kept with a logged reason; the victory-time copy stays in the archive |
| A database write failed or timed out while the store was open | Kept with a logged reason. A tool that refuses a request, such as a newspaper query for the current turn, a newspaper check saved for another game or for a cutoff already saved, or a deal rejected inside its rolled-back transaction, does not count. |
| Another Vox Deorum process has the file open, or opens it while the copy is rebuilt (for example, the newspaper's Recorded replay of `../mcp-server/data/<gameId>.db`) | Kept with a logged reason naming the lease |
| The file cannot be deleted (for example, another program has it open on Windows) | Kept with a logged warning |
| Game never reached victory, or a process stopped before closing the file | Kept |

Turns played after victory, and other writes before the close, are part of the refreshed copy. The autosave and replay, the capture recording and other files the archive copies are not affected.

The two processes coordinate through `vox-agents/telemetry/.archive-guard/`: the server holds `<gameId>.lock` from the start of the archive attempt until publication, and writes `<gameId>.attempt` with the current attempt ID. A `<gameId>.superseding` folder blocks seat cleanup while an attempt replaces an earlier ID, including a failed replacement. A guard left behind by a stopped service blocks telemetry archiving and cleanup for that game; the logs name the folder to delete once no service is running.

Readers coordinate through files beside each database, so this works across any number of Vox Deorum processes, such as the Vox Agents service and `npm run telepathist`:

- Every SQLite connection that Vox Agents opens through its SQLite helpers or workspace store first writes a lease, `<file>.vd-open-<pid>-<id>`, and removes it when the connection closes or the process exits. This covers the telemetry viewer, the newspaper's Recorded replay, the telepathist and seat telemetry itself.
- Cleanup in either service keeps a database that has a lease, both before it rebuilds the archive copy and again just before it deletes the file. While it replaces the copy and deletes the file, which takes milliseconds, it holds `<file>.vd-removing`; a new open waits for that marker to go, so it either shows up as a lease or finds the file gone.
- A lease written by a process on the same machine that has exited is removed by the next cleanup. A lease from another machine or container that shares the folder always counts; delete it by hand once that process has stopped.

SQLite clients outside Vox Deorum, such as a database browser or the `sqlite3` shell, write no lease. On Windows the deletion then fails and the file is kept, but on Linux and WSL it can succeed, so close them before a game ends.

To restore working databases after deletion, stop the services, set aside any newer working files of the same game (with their sidecars), then copy the chosen `<gameId>_<time>.db` to `mcp-server/data/<gameId>.db` and each `<gameId>-player-<N>.db` to `vox-agents/telemetry/<original strategist>/<gameId>-player-<N>.db`. This also restores the seats' workspace notes and records.

### Archiving the DLL recording

When a DLL capture is available, the server packages it at `archive/<experiment>/<game-id>.zip` relative to its working directory. Without an override or stored experiment, the experiment is `none`. The ZIP has one game-ID root folder, excludes `tactical-training/`, and stores `stream.bin` without compression.

To package a finalized recording by hand, run from the repository root:

```sh
npm run archive:raw -- SOURCE_ROOT OUTPUT_DIRECTORY
```

Both paths use the [same ZIP script](../../../../scripts/maintenance/archive-raw.mjs). It replaces a previous ZIP only after the temporary ZIP is complete. Publication failure preserves the source and any earlier ZIP.

The recording ZIP includes `<gameId>/settings.json` when reported settings are available. Its fields match the game summary's `settings.reported`: `mapType` (script name without path or extension, e.g. `Communitu_79a`), `mapSize`, `gameSpeed`, `difficulty`, `startEra`, `maxTurns` and `victoryTypes`. Values are strings. A missing field or file means the setting is unknown, including for older recordings.

The manual command leaves the source in place. After successful publication, the server moves the source aside to a `.removing` folder and deletes it. Once the process stops, leftover `.partial` files and `.removing` folders can be cleaned up by hand.

## Injecting events

A **synthetic event** comes from a tool rather than a DLL hook. [`DynamicEventTool`](../../../../mcp-server/src/tools/abstract/dynamic-event.ts) assigns visibility from an explicit `VisibleTo` array if supplied, or from `PlayerID` otherwise. Its only registered subclass, [`relay-message`](../../../../mcp-server/src/tools/actions/relay-message.ts), exposes only the receiving `PlayerID` for access.

If an analyst relays a report from Egypt about Rome to Greece, the `RelayedMessage` gives Greece level 2 and every other slot level 0. Naming the source and subject grants neither access.

The tool has its own input schema. The [synthetic event helper](../../../../mcp-server/src/knowledge/helpers/dynamic-event.ts) uses IDs starting at offset 900,000 in the current turn's ID space, with a process-local counter that resets when the turn changes. It writes directly through the store, skipping the ordinary handler's schema validation, renaming, and `lastID` update.
