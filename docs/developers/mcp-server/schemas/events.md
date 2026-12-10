# MCP event schemas

Event schemas define the payloads the server accepts from the game. They live under `mcp-server/src/knowledge/schema/events/`. See the [event pipeline](../knowledge/events.md) for validation and storage.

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

The generated per-event reference and hook inventories stay in the component.

| Path | Contents |
| --- | --- |
| `mcp-server/docs/events/md/` | Human-readable per-event pages. |
| `mcp-server/docs/events/json/` | Machine-readable per-event schemas. |
| `mcp-server/docs/events/game-events-summary.json` | Current native hook inventory and forwarding status. |
| `mcp-server/docs/strategies/event-categories.json` | Category tags. |
| [Knowledge query tools](../knowledge/overview.md#knowledge-query-tools) | The event-query tools, `get-events` and `get-diplomatic-events`. |
