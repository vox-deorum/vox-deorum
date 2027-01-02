# civ5-mod: Lua Hooks and Scripts

Vox Deorum's Lua hooks turn strategic decisions made outside the game into Lua events inside the game, carry render-time UI events back out to the capture pipeline, and report when the player leaves. This page traces Lua traffic for developers changing the hooks or adding an observer mod. See the [civ5-mod overview](overview.md) for packaging and load order. The interactive screens have their own pages ([diplomacy-panel.md](diplomacy-panel.md), [deal-screen.md](deal-screen.md)).

The game's Lua runtime exposes `LuaEvents`, a publish/subscribe bus that any addin can use to raise or listen for events. The mod uses `LuaEvents` as the junction between in-game observers and the world outside the game process.

```mermaid
flowchart TB
    AG["Agent decision"] --> MS["MCP server<br/>preregistered Lua call"]
    MS --> BR["Bridge Service"]
    BR --> DL["DLL<br/>runs the Lua"]
    DL --> EV["LuaEvents<br/>observer API"]
    DL --> RP["Replay log<br/>when requested"]
    EV --> OB["Observer addins<br/>VoxDeorumTest.lua and others"]
    UI["Separate UI addin<br/>VD_* Lua events"] --> TEST["VoxDeorumTest.lua<br/>Game.BroadcastEvent"]
    TEST --> DL
    DL --> BR
    BR --> CAP["Capture pipeline<br/>Render:* events"]
```

## Inbound: strategic decisions become in-game events

When an agent decides something (a strategy shift, a research pick, a relationship change), the [MCP server](../mcp-server/overview.md) pushes the decision through the [Bridge Service](../bridge-service/overview.md) and the [DLL's channel](../civ5-dll/connection.md). The MCP server keeps two preregistered Lua functions in the game, `registerAction` and `setPlayerInfo`, and calls them through the bridge. Both register on the `client` script target because UI addins listen for their events. The mod only listens.

The two events form the **observer API**: any in-game mod can subscribe to them to watch AI decisions. `Lua/VoxDeorumTest.lua`, despite its name, is the shipped `InGameUIAddin` (a Lua script the game loads into the UI runtime) reference listener. It subscribes to both events and prints them to `Lua.log`; the exact signatures, action categories, and a fuller listener are in the [observer API reference](../../../civ5-mod/docs/observer-api.md). For low-level Lua stack debugging in the gamecore, see [lua-c-debug.md](../../../civ5-mod/docs/lua-c-debug.md).

| Producer | Event | Fires when | Replay log |
| --- | --- | --- | --- |
| `set-metadata` on a `model-<N>` key | `VoxDeorumPlayerInfo` | Each write to that key; `N` becomes `playerID`, and the label is `<value> / <strategist>`, with `unknown` when no `strategist-<N>` exists | None |
| `set-strategy` | `VoxDeorumAction` (`strategy`) | Grand, economic, or military strategy changes | `Strategies: <summary>` |
| `set-flavors` | `VoxDeorumAction` (`flavors`) | Every successful call, including `No changes`; the summary may include a grand strategy change | `AI preferences: <summary>` only when something changed |
| `unset-flavors` | `VoxDeorumAction` (`unset-flavors`) | Every successful call; `rationale` is empty | `<summary>` with no prefix |
| `set-relationship` | `VoxDeorumAction` (`relationship`) | Public or private modifier changes | `<summary>` with no prefix |
| `set-research` | `VoxDeorumAction` (`research`) | Next research technology changes | `Changed next research: <summary>` |
| `set-policy` | `VoxDeorumAction` (`policy`) | Next policy or policy branch changes, or the first ideology tenet changes | `Changed next policy: <summary>`, `Changed next policy branch: <summary>`, or `Changed first tenet: <summary>` |
| `set-persona` | `VoxDeorumAction` (`persona`) | Any persona field changes | `Diplomatic persona: <summary>` |
| `keep-status-quo` | `VoxDeorumAction` (`status-quo`) | A successful call whose rationale is not `[skipped]` | None |

`registerAction` writes the replay message in the same Lua call when it receives a replay prefix, so the decision appears in a session review. It formats `<prefix>: <summary>`, uses `<summary>` alone for an empty prefix, and appends `. Rationale: <rationale>` when the rationale is nonempty. `keep-status-quo` with a `[skipped]` rationale refreshes the in-game AI settings without firing the event or writing replay.

## Outbound: in-game UI events become bridge events

`Lua/VoxDeorumTest.lua` also listens for two **render-time** events, which report what the UI is doing, and forwards each with `Game.BroadcastEvent`. The DLL turns each into a `game_event` message on the channel:

| UI event | Re-emitted as | Meant to be raised when |
| --- | --- | --- |
| `VD_TopPanelAutoSwitchedPlayer(playerID, prevPlayerID)` | `Render:PlayerPanelSwitch` | The top panel auto-switches to show a player. |
| `VD_AnimationStarted(playerID, eventInfo)` | `Render:AnimationStarted` | A player's turn animations are estimated to begin. |

Neither the mod nor the `civ5-dll` files raise these events, so they need a separate addin. Recording mode requires `VD_TopPanelAutoSwitchedPlayer`, and `VD_AnimationStarted` is optional; see [event sources](../vox-agents/agents/strategists/recording.md#event-sources).

Both payloads carry `playerID`, `isMinorCiv`, `turn` (from `Game.GetGameTurn()`), and `time` (from `Game.GetCurrentTimeEpochMs()`, in milliseconds since the epoch). `isMinorCiv` is true for `IsMinorCiv()` or `IsBarbarian()`, because downstream consumers ignore render events for those players. `Render:PlayerPanelSwitch` also carries `prevPlayerID`. `Render:AnimationStarted` normalizes `eventInfo` into additional fields: `eventType` (string, default `""`), `plotX` and `plotY` (numbers, default `-1`), `nearestCity` (string, default `"unknown"`), `nearestCityDist` (number, default `-1`), and `description` (string, default `""`). Missing or wrongly typed values take the default.

These `Render:*` events feed the [capture and media pipeline](../vox-agents/agents/strategists/recording.md), where they help line up generated video with what was happening on screen.

## The leave notice

A closed connection looks the same whether the player left the game or Civ V crashed. `Lua/VoxDeorumLeaveGame.lua`, an `InGameUIAddin`, reports the player's choice by broadcasting `PlayerLeftGame` with a `Reason`:

| The player | Heard through | `Reason` |
| --- | --- | --- |
| Exits to the main menu, from the game menu or the end screen | `Events.ExitToMainMenu` | `menu` |
| Loads another save during a game | `Events.PlayerChoseToLoadGame` | `load` |
| Confirms quitting to the desktop | `LuaEvents.VoxDeorumQuitGame` | `quit` |

- **Quitting:** Civ V has no event for a confirmed quit, since `Events.UserRequestClose` only opens the question. `UI/ExitConfirm.lua`, an override of Civ V's file, raises `VoxDeorumQuitGame` before `UI.ExitGame()`. Keep the rest of the copy identical to Civ V's file, including its CRLF line endings.
- **Failures:** Both files use `pcall`, so an error in the broadcast or in a listener never stops the player from leaving.
- **Failed loads:** The addin reports the choice; if a save fails to load and the game goes on, a later exit sends another notice.
- **Several games in one session:** The addin removes its listeners when the game's UI closes. The main menu raises the same load and quit events, and each new game loads the addin again.

Restarting inside a game sends no notice. `scripts/tests/leave-game.lua` runs both files in a simulated Civ V; see [Lua test scripts](../testing.md#lua-test-scripts).

## The reference tooltips script

`Lua/VoxDeorumReference.lua` is a VFS Lua module (`import="1"`) with no manifest entry point. The [MCP server](../mcp-server/overview.md) includes it with the `client` script target on demand and calls `VoxDeorumReferenceTooltips(kind, types)` through the bridge when a database tool returns a full report (see the [game database guide](../mcp-server/database/overview.md)). It builds **player-agnostic** text, identical for every seat, from the same Community Patch tooltip code the in-game screens use.

Registration happens when the MCP server includes the script. UI contexts load before the DLL's connection service starts, and registering at load crashes the game, so the manifest has no entry point. When a tooltip call first returns `INVALID_FUNCTION` (the error can also appear after loading a save), the MCP server runs `include("VoxDeorumReference")` with the `client` script target and retries the call once. The include calls `Game.RegisterFunction` immediately, and a repeat include replaces the earlier registration. The standalone game's data snapshot and the Linux export stage the mod's Lua files alongside Community Patch and Vox Populi scripts, so the include resolves in both.

`kind` selects the database table and `types` lists the entries to describe:

| Part | Rule |
| --- | --- |
| `kind` | `unit`, `building`, `technology`, or `project`. |
| `types` | A list of type keys, such as `UNIT_WARRIOR`. |
| Returns | A map from each requested type to its localized tooltip in the game's markup (its inline color and icon tags). |
| Omitted | Unknown types, failed builds, and builds that return a non-string or empty result. |
| Invalid input | An unknown `kind`, or a `types` argument that is not a table, returns an empty map. |

The script loads Community Patch's `InfoTooltipInclude` and `TechHelpInclude`, which provide the tooltip code the in-game screens use:

| Kind | Builder and output |
| --- | --- |
| `unit` | `GetHelpTextForUnit` in general-info mode, with the name excluded. |
| `building` | `GetHelpTextForBuilding` in general-info mode, with the name excluded. |
| `technology` | The short form of `GetHelpTextForTech` (no technology name or player information). |
| `project` | `GetHelpTextForProject` in general-info mode, with its leading name line removed. |

**General-info mode** leaves out player- and city-specific details, so every seat gets the same reference text. In this mode, Vox Deorum's building tooltip also ignores the active civilization and trade modifier; a unique building still describes its own civilization's abilities, such as the Candi's unique luxuries.

## The map script

`Mapscripts/Vox_Deorum.lua` is the mod's `MapScript` entry point, a **map generator** that runs once at world generation. It uses **Communitu_79a v3.3.0**, including lake fish, lake salt, and a faster path search based on a binary heap. For research, it fixes world age, temperature, rainfall, sea level, rift width, and land scatter to normal, allows starts everywhere, and forces the script's `AssignStartingPlots` override.

It plays no part in the event flow above. Treat it as inherited third-party map-generation code, included for reproducibility; the project does not actively develop it.
