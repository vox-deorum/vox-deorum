# Bridge Service tests

Run the tests from the repository root.

| Tier | Command | Files |
| --- | --- | --- |
| Mock (default) | `npm.cmd run test:mock -w bridge-service` | `tests/mock/**/*.test.ts` |
| Live Civilization V | `npm.cmd run test:real -w bridge-service` | `tests/real/**/*.test.ts` |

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

The mock tier assigns fresh DLL and event pipe names and binds HTTP to a loopback port chosen by the OS. The event pipe is off unless a test enables it. Get the HTTP address from the listener and put any shutdown URL file in a directory owned by the test. Keep tests sequential: the mock DLL accepts one bridge connection. Use an isolated peer for tests that need to stop or restart the DLL.

## Live smoke test

Use this tier only with an available Civilization V game and the expected DLL and mod loaded. The bridge and the game must use the same live DLL pipe. `tests/real/bridge.test.ts` checks the live connection, Lua execution and an external HTTP callback through the game.

See [Testing](../../docs/developers/testing.md#bridge-service-mock-vs-real-dll) for the tier and binding rules.
