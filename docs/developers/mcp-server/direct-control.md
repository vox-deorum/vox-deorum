# mcp-server: Direct Control

Direct-control tools show an agent what a human player sees on screen. This page is for developers who add such a tool. The [direct strategist](../vox-agents/agents/strategists/direct-strategist.md) is the only built-in agent that uses them.

The tools live in `mcp-server/src/tools/direct/`, with their scripts in `mcp-server/lua/direct/`. Every tool takes a `PlayerID`, which the agent layer fills in, and returns `Success` with a text `Result`. A refusal is a tool error that names the game's reason.

## Map and rivals

| Tool | Does | Key inputs |
| --- | --- | --- |
| `get-map-area` | Shows a text map around a place with terrain, owners, cities, and visible units | `Center`, `Radius?` |
| `measure-distance` | Counts the tiles between two places and says whether explored land joins them | `To`, `From?` |
| `get-front` | Lists a civilization's known cities, nearest first, with defense, nearby forces, and warmonger penalty | `Civilization` |
| `compare-strength` | Compares every met civilization with the player | None |

## Rules for a tool

- **Visible facts only.** A tool shows explored tiles, visible units, and met civilizations. A name the player has not met gets the same answer as a name that does not exist. A player can see the land and units of a civilization it has not met. `Direct.knownName` then names it "an unmet civilization".

`DirectTextTool` in `direct-tool.ts` runs a script on top of `LuaFunctionTool`. To add a tool, write its script, extend the class, and register the factory in `src/tools/index.ts`.

A script is the list of files that `directScript` joins, with `helpers.lua` in front. Name only the shared files the script uses:

| File | Holds |
| --- | --- |
| `helpers.lua` | Text, players, cities, places, and what a player may see |
| `catalog.lua`, `technologies.lua`, `resources.lua` | Names and state of game items |
