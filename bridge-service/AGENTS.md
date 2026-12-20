# Bridge Service

The Bridge Service connects the game DLL to HTTP clients and streams game events. See the [developer overview](../docs/developers/bridge-service/overview.md).

## Commands and tests

Run from `bridge-service/`: `npm run dev`, `npm run build`, `npm run type-check`, and `npm run lint`.

- Put routine tests in `tests/mock/`. Run `npm test` (also `npm run test:mock`), `npm run test:watch`, or `npm run test:coverage` without Civ V. Use `npm run start:mock` to exercise the running service without the game.
- Reserve `tests/real/` and `npm run test:real` for checks that need the real DLL. The command starts a private headless game and needs this checkout's Release build; see [real-tier tests](../docs/developers/testing.md#real-tier-tests-with-a-private-headless-game). Reach the Bridge Service through `realTierRun().bridge`, never a configured port. Keep the IPC tests sequential; the mock uses one connection.

## Rules

- Put HTTP handlers in `src/routes/`, shared utilities in `src/utils/`, and long-lived services in `src/services/`. Export a single instance of each service and give `BridgeService` responsibility for its shutdown. Extend `EventEmitter` only for services with async subscribers.
- Wrap new JSON API handlers with `handleAPIError` and use `respondSuccess` and `respondError`. Update the [API reference](docs/api-reference.md) for public endpoints.
- Route all DLL traffic through `DLLConnector`. Keep the [pipe settings](../docs/developers/bridge-service/connection.md#the-pipe) aligned on both ends. Use batch calls for multiple Lua operations.
- Preserve IPC message framing, isolate parse failures to individual messages, and clear each request's timeout when it settles. Never reconnect after shutdown has begun.
- Reuse the SSE channel in `src/routes/events.ts`. Preserve its keep-alives, check the session is connected before pushing, and clear per-client timers on disconnect. Send an event-pipe welcome only to the joining socket.
- Keep manual pause tied to the Windows mutex. A missing mutex package disables manual pause and resume only. Let the DLL own per-player pausing and clear the bridge's mirrored player set on disconnect.
- Deliver events through the event feed. Do not call the MCP Server directly from the bridge.
