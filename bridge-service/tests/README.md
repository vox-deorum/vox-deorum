# Bridge Service tests

Run the tests from the repository root.

| Tier | Command | Files |
| --- | --- | --- |
| Mock (default) | `npm.cmd run test:mock -w bridge-service` | `tests/mock/**/*.test.ts` |
| Private headless game | `npm.cmd run test:real -w bridge-service` | `tests/real/**/*.test.ts` |

`npm.cmd test -w bridge-service` also runs the mock tier. To run one mock file:

```powershell
npm.cmd run test:mock -w bridge-service -- tests/mock/routes/pause.test.ts
```

In Sloth, use `sloth run bridge-mock-file --slot "file=<absolute path to the mock test in your copy>"`.

## Mock coverage

| Location | What it checks |
| --- | --- |
| `tests/mock/connection/` | DLL pipe connection, reconnect, framing, request timeouts and replayed state. |
| `tests/mock/routes/` | Lua and external calls, pause controls, SSE delivery, health and statistics. |
| `tests/mock/services/event-pipe.test.ts` | Named-pipe subscription, message delivery and shutdown. |
| `tests/mock/startup.test.ts` and `tests/mock/utils/api.test.ts` | Listener startup and shutdown, isolated bindings and HTTP error envelopes. |

The mock tier assigns fresh DLL and event pipe names and binds HTTP to a loopback port chosen by the OS. The event pipe is off unless a test enables it. Get the HTTP address from the listener. For Supertest, use `testServer(app)` from `scripts/tests/loopback-server.ts` instead of `request(app)`, whose requests another program on the computer can answer. No guard checks this here. Put any shutdown URL file in a directory owned by the test. Keep tests sequential: the mock DLL accepts one bridge connection. Use an isolated peer for tests that need to stop or restart the DLL.

## Real game smoke test

`npm.cmd run test:real -w bridge-service` starts this run's own Bridge Service and a private MCP HTTP server, then a fresh headless game, and runs the tests against them. It needs Windows, Civilization V with the activated mods and this checkout's Release build, and runs while another stack or a desktop game holds the default ports. The MCP server only reports when the game is ready. `tests/real/bridge.test.ts` checks the game connection, Lua execution and an external HTTP callback through the game, using `realTierRun().bridge` as the address. Add a file after `--` to run just that file; in Sloth use `bridge-real` or `bridge-real-file`.

See [real-tier tests](../../docs/developers/testing.md#real-tier-tests-with-a-private-headless-game) for prerequisites, cleanup and the Sloth patterns.
