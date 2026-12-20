# MCP Server

The MCP Server exposes game state and controls to agents. See the [developer overview](../docs/developers/mcp-server/overview.md).

## Commands and tests

Run from `mcp-server/`: `npm run dev`, `npm run build`, `npm run type-check`, and `npm run lint`.

- `npm test` (also `npm run test:mock`) runs the default suite without Civ V. Put tests under `tests/mock/`, or `tests/newspaper/` for newspaper behavior. Use `npm run test:watch` or `npm run test:coverage` as needed.
- Check tool and server changes on both HTTP and stdio. The default tier includes both transport contracts. `npm run test:mock-bridge` and `npm run test:mock-bridge:stdio` run `tests/mock-bridge/` against the actual services backed by a mock DLL and fixture data, without a game. `npm run test:real` (HTTP) and `npm run test:stdio` run `tests/real/` against a private headless game and need this checkout's Release build; see [test tiers](../docs/developers/testing.md#mcp-server-both-transports).
- Test the tool contract through an MCP client. Use `tests/mock/tool-client.ts` in mock tests, `tests/mock-bridge/setup.ts` in the mock-bridge tier or the `mcpClient` from `tests/setup.ts` in the real tier. Real-tier tests compare with the live game, read through Lua, instead of fixed values. Keep IPC test files sequential.

## Rules

- Put new tools in the matching family under `src/tools/`. Extend `ToolBase` or a matching [specialized base](../docs/developers/mcp-server/tools.md#how-a-tool-is-built), register a factory in `src/tools/index.ts`, and give model-facing Zod fields a `.describe()`. Shared tool instances must not hold per-client state.
- Send game notifications via `MCPServer.sendNotification`, never `elicitInput`. Add events clients need to `eventsForNotification` in `src/server.ts`.
- Use `BridgeManager` for all Bridge Service requests and event subscriptions. Never call the Bridge Service directly over HTTP. Queue named Lua calls through the manager so it can batch them; use its fast path for time-sensitive controls.
- Put standalone scripts in `lua/`. Check `civ5-dll/CvGameCoreDLL_Expansion2/Lua/` for exposed bindings; never invent Lua APIs.
- Check the database schema before writing queries. Use `is` and `is not` for SQLite null checks. Keep the game databases read-only and write knowledge to the active game's store.
- Use `TimedKnowledge` for independent dated rows and `MutableKnowledge` for versioned state. Check `knowledge/schema/setup.ts` for an existing table's tier; a `Changes` suffix does not determine it.
- When adding a knowledge field, update its schema, collector, and exposed tool schemas. Migrate existing databases in writable setup without losing rows and verify both fresh and resumed games.
- Filter reports and events by what the requesting player can see. Let the game calculate visibility for real events; use `composeVisibility` for synthetic events.
- Change event schemas in their domain folders under `src/knowledge/schema/events/`. [Regenerate the index, native schema, and hook inventory](../docs/developers/mcp-server/schemas/events.md#generating-schema-outputs) as applicable; never edit the generated outputs by hand.
- Keep generated database type definitions intact. To use a table already defined but disabled in the main `DB` interface, check the game schema and uncomment only its entry.
- Keep newspaper `contracts/`, `evidence/`, and `visibility/` independent of the live store, server, getters, and tools. MCP stores publication objects as opaque JSON and must never import Vox Agents.
