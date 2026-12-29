# civ5-mod: Lua Hooks and Scripts

Vox Deorum's Lua hooks turn a strategic decision made outside the game into a Lua event inside the game, and carry the UI's render events back out to the capture pipeline. They also report when the player leaves the game. This page is for developers adding an observer mod or changing these hooks.

The relay is built around one addin, `Lua/VoxDeorumTest.lua`, loaded as an `InGameUIAddin` (a Lua script the game loads into the UI runtime). Despite the name, it is the reference seam between the game's Lua world and the external Vox Deorum stack. It reacts to incoming decisions and forwards UI events back to the Bridge Service.

The game's Lua runtime exposes `LuaEvents`, a publish/subscribe bus that any addin can use to raise or listen for events. The mod uses `LuaEvents` as the junction between in-game observers and the world outside the game process.

```mermaid
flowchart TB
    AG["Agent decision"] --> MS["MCP server<br/>calls a preregistered function"]
    MS --> BR["Bridge Service"]
    BR --> DL["DLL<br/>runs the preregistered Lua"]
    DL --> EV["LuaEvents<br/>observer API"]
    DL --> RP["Replay log<br/>when the call asks for it"]
    EV --> OB["Observer addins<br/>VoxDeorumTest and others"]
    UI["Game UI<br/>VD_* Lua events"] --> TEST["VoxDeorumTest<br/>Game.BroadcastEvent"]
    TEST --> DL
    DL --> BR
    BR --> CAP["Capture pipeline<br/>Render:* events"]
```

These Lua files carry the hooks and scripts described here:

| Script | Loaded as | Role |
| --- | --- | --- |
| `Lua/VoxDeorumTest.lua` | `InGameUIAddin` | Reference observer for the events below, and the forwarder for render events. |
| `Lua/VoxDeorumLeaveGame.lua` | `InGameUIAddin` | Reports when the player leaves the game. |
| `UI/ExitConfirm.lua` | Override of Civ V's file | Raises an event when the player confirms quitting to the desktop. |
| `Lua/VoxDeorumReference.lua` | Client include | Registers `VoxDeorumReferenceTooltips` when the MCP server includes it. |
| `Mapscripts/Vox_Deorum.lua` | `MapScript` | Reproducible research map. Runs once at world generation. |

The interactive screens are documented on their own pages ([diplomacy-panel.md](diplomacy-panel.md), [deal-screen.md](deal-screen.md)).

## Inbound: strategic decisions become in-game events

When an agent decides something (a strategy shift, a research pick, a relationship change), the [MCP server](../mcp-server/overview.md) pushes that decision through the [DLL's channel](../civ5-dll/connection.md); the mod only listens. The MCP server keeps two preregistered Lua functions in the game, `registerAction` and `setPlayerInfo`, and calls them through the [Bridge Service](../bridge-service/overview.md). Each call runs a script inside the game that fires the matching `LuaEvent`:

| Event | Carries | Fired by |
| --- | --- | --- |
| `LuaEvents.VoxDeorumPlayerInfo(playerID, aiLabel)` | The model and strategist running a player, for example `"deepseek-r1 / simple-strategist"`. | `setPlayerInfo` |
| `LuaEvents.VoxDeorumAction(playerID, turn, actionType, summary, rationale)` | One strategic action, tagged with the turn it happened on and a category: `strategy`, `research`, `policy`, `relationship`, `persona`, `flavors`, `unset-flavors`, or `status-quo`. | `registerAction` |

These two events are the **observer API**: any in-game mod can subscribe to them to watch the AI think. `VoxDeorumTest.lua` subscribes to both and prints them to `Lua.log`, the game's Lua log. It is a deliberately minimal reference listener that demonstrates the contract richer observer mods build on. Both functions are registered with the `client` script target because UI addins listen for their events.

A `registerAction` call can also write the summary and rationale to the game's replay log, so the decision shows up when reviewing a session. The MCP server decides per action whether to write the replay message, and the write stays in the same call.

The exact event signatures, parameter ranges, action-type meanings, and a fuller example listener are documented in the mod's reference, `civ5-mod/docs/observer-api.md`.

## Outbound: in-game UI events become bridge events

The addin also listens for two **render-time** events, which report what the UI is doing, and forwards each with `Game.BroadcastEvent`. The DLL turns each into a `game_event` message on the channel:

| UI event | Re-emitted as | Fired when |
| --- | --- | --- |
| `VD_TopPanelAutoSwitchedPlayer(playerID, prevPlayerID)` | `Render:PlayerPanelSwitch` | The top panel auto-switches to show a player because that player's rationale just arrived. |
| `VD_AnimationStarted(playerID, eventInfo)` | `Render:AnimationStarted` | A player's turn animations are estimated to begin; the event is fired outside this addin. |

Both payloads also carry:

| Field | Value |
| --- | --- |
| `turn` | Current game turn. |
| `time` | Epoch timestamp in milliseconds. |
| `isMinorCiv` | Whether the player is a minor civ. Barbarians count as minor civs because downstream consumers ignore render events for those players. |

The animation event's payload is **normalized** to a fixed shape: event type, plot coordinates, nearest city and distance, and description. Missing or wrongly typed fields are replaced by defaults. Consumers therefore receive the same record regardless of what the raw event supplied. These `Render:*` events feed the [capture and media pipeline](../vox-agents/agents/strategists/recording.md), where they help line up generated video with what was happening on screen.

## The leave notice

A closed connection looks the same whether the player left the game or Civ V crashed. `Lua/VoxDeorumLeaveGame.lua` reports the player's choice by broadcasting `PlayerLeftGame` with a `Reason`:

| The player | Heard through | `Reason` |
| --- | --- | --- |
| Exits to the main menu, from the game menu or the end screen | `Events.ExitToMainMenu` | `menu` |
| Loads another save during a game | `Events.PlayerChoseToLoadGame` | `load` |
| Confirms quitting to the desktop | `LuaEvents.VoxDeorumQuitGame` | `quit` |

- **Quitting:** Civ V has no event for a confirmed quit, since `Events.UserRequestClose` only opens the question. `UI/ExitConfirm.lua` is therefore a copy of Civ V's file that raises `VoxDeorumQuitGame` before `UI.ExitGame()`. Keep the rest of the copy identical to Civ V's file, including its CRLF line endings.
- **Failures:** Both files use `pcall`, so an error in the broadcast or in a listener never stops the player from leaving.
- **Failed loads:** The addin reports the choice, not its outcome. If a save fails to load and the game goes on, a later exit sends another notice.
- **Several games in one session:** The addin removes its listeners when the game's UI closes. The main menu raises the same load and quit events, and each new game loads the addin again.

Restarting inside a game sends no notice. `scripts/tests/leave-game.lua` runs both files in a simulated Civ V; see [Lua test scripts](../testing.md#lua-test-scripts).

## The round trip

The addin sits at the center of a loop that spans every layer. An agent decides, the MCP server calls `registerAction` over the bridge, the DLL runs the preregistered Lua, and `LuaEvents.VoxDeorumAction` fires. Observer addins, including this one, react to the event, and the replay log records the actions the caller marked for replay. Render events travel the same path in reverse, from the game's `VD_*` UI events through the DLL and bridge to the capture pipeline.

The mod is small but required: it is the in-game end of the protocol, where external decisions become events the game and its UI can see.

## The reference tooltips script

`Lua/VoxDeorumReference.lua` is a VFS Lua module (`import="1"`) with no manifest entry point. The MCP server includes it with the `client` script target on demand, and it registers `VoxDeorumReferenceTooltips(kind, types)`, which the [MCP server](../mcp-server/overview.md) calls through the bridge when a database tool returns a full report (see the [game database guide](../mcp-server/database/overview.md)). It builds **player-agnostic** text, identical for every seat, using the same Community Patch tooltip code as the in-game screens.

### Registration

Registration happens when the MCP server asks for it:

| Aspect | Rule |
| --- | --- |
| Load time | The manifest does not load the script through an entry point. UI contexts load before the DLL's connection service starts; registering at load crashes the game. |
| Trigger | When a tooltip call first returns `INVALID_FUNCTION`, the MCP server runs `include("VoxDeorumReference")` with the `client` script target. Including the script calls `Game.RegisterFunction` immediately. |
| MCP retry | The MCP server includes the script and retries the call once after `INVALID_FUNCTION`. The error can also appear after a save is loaded. |
| Repeat calls | A repeat include replaces the earlier registration. |
| Standalone games | The game data snapshot and Linux export stage the mod's Lua files alongside Community Patch and Vox Populi scripts, so the include resolves in both modes. |

### Calling contract

`kind` selects the database table; `types` lists the entries to describe:

| Part | Rule |
| --- | --- |
| `kind` | `unit`, `building`, `technology`, or `project`. |
| `types` | A list of type keys, such as `UNIT_WARRIOR`. |
| Returns | A map from each requested type to its localized tooltip in the game's markup (its inline color and icon tags). |
| Omitted | Unknown types, failed builds, and empty builds. |
| Invalid input | An unknown `kind`, or a `types` argument that is not a table, returns an empty map. |

### Output builders

The script loads Community Patch's `InfoTooltipInclude` and `TechHelpInclude`, which provide the tooltip code the in-game screens use:

| Kind | Builder and output |
| --- | --- |
| `unit` | `GetHelpTextForUnit` in general-info mode, with the name excluded. |
| `building` | `GetHelpTextForBuilding` in general-info mode, with the name excluded. |
| `technology` | The short form of `GetHelpTextForTech`. |
| `project` | `GetHelpTextForProject` in general-info mode, with its leading name line removed. |

**General-info mode** leaves out player- and city-specific details, so every seat gets the same reference text. In this mode, Vox Deorum's building tooltip also ignores the active civilization and trade modifier; a unique building still describes its own civilization's abilities, such as the Candi's unique luxuries.

## The map script

`Mapscripts/Vox_Deorum.lua` is the mod's `MapScript` entry point: a **map generator** that runs once at world generation. It uses **Communitu_79a v3.3.0**, including lake fish, lake salt and the faster path search. For research, it fixes world age, temperature, rainfall, sea level, rift width and land scatter to normal, allows starts everywhere and enables the script's starting plot rules.

It plays no part in the event flow above. Treat it as inherited third-party map-generation code, included for reproducibility; the project does not actively develop it.

## Reference

For the precise observer-event contract, see `civ5-mod/docs/observer-api.md`. For low-level Lua debugging inside the gamecore (reading the Lua stack from a Windows debugger), the mod keeps `civ5-mod/docs/lua-c-debug.md`.
