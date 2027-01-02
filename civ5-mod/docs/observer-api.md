# Vox Deorum Observer API

Other mods can watch Vox Deorum's strategic decisions through the game's `LuaEvents` bus. Vox Deorum publishes these events on the `client` script target. Delivery is fire-and-forget: Vox Deorum keeps no observer event store, so each observer manages its own state. For the call path, replay-log writes, and bridge behavior, see [Lua hooks](../../docs/developers/civ5-mod/lua-hooks.md). The shipped listener is [`Lua/VoxDeorumTest.lua`](../Lua/VoxDeorumTest.lua).

## VoxDeorumPlayerInfo

```lua
LuaEvents.VoxDeorumPlayerInfo(playerID, aiLabel)
```

Fired when the `set-metadata` tool writes a `model-<N>` key. `playerID` is the parsed number `N`, and `aiLabel` combines the stored value with the strategist, for example `"deepseek-r1 / simple-strategist"`. The strategist part is `unknown` when no `strategist-<N>` metadata exists.

## VoxDeorumAction

```lua
LuaEvents.VoxDeorumAction(playerID, turn, actionType, summary, rationale)
```

Fired for a strategic action with one of the types below.

## Parameters

| Parameter | Type | Meaning |
| --- | --- | --- |
| `playerID` | number | Player ID. Most major-civ action tools accept 0-21 (`MaxMajorCivs - 1`, with `MaxMajorCivs` equal to 22). `set-relationship` accepts any nonnegative ID in the game's `PlayerInformations` list, and `VoxDeorumPlayerInfo` parses any `model-<N>` key. |
| `aiLabel` | string | Model and strategist label. |
| `turn` | number | Source turn of the action; uses the current game turn when no source turn is given. When it changes for a player, clear that player's caches. |
| `actionType` | string | One of the action types below. |
| `summary` | string | Clean description of the change; `set-flavors` sends `"No changes"` when nothing changed. |
| `rationale` | string | Why the action was taken; may be empty. |

## Action Types

| Type | Meaning |
| --- | --- |
| `strategy` | Grand, economic, or military strategy changes. |
| `research` | Next research technology selection. |
| `policy` | Next policy or policy branch selection, or first ideology tenet selection. |
| `relationship` | Public or private diplomatic modifier changes. |
| `persona` | Diplomatic personality value adjustments. |
| `flavors` | AI flavor preference changes, optionally with a grand strategy change. |
| `unset-flavors` | Custom flavors cleared, reverting to default AI preferences. |
| `status-quo` | Decision to maintain the current strategy or flavor mode. |

## Example Observer Mod

```lua
local playerLabels, playerTurns, playerActions = {}, {}, {}

LuaEvents.VoxDeorumPlayerInfo.Add(function(playerID, aiLabel)
  playerLabels[playerID] = aiLabel
end)

LuaEvents.VoxDeorumAction.Add(function(playerID, turn, actionType, summary, rationale)
  if playerTurns[playerID] ~= turn then
    playerTurns[playerID] = turn
    playerActions[playerID] = {}
  end
  table.insert(playerActions[playerID], { type = actionType, summary = summary, rationale = rationale })
end)
```
