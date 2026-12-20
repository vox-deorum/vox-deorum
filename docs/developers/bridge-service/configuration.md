# bridge-service: Configuration

The Bridge Service is configured from three sources, in order of precedence:

1. **Environment variables**, highest precedence.
2. A **`config.json`** file in the current working directory, resolved as `path.join(process.cwd(), 'config.json')` in `bridge-service/src/utils/config.ts`. The npm scripts and the launcher both start the service from `bridge-service/`, so that is where the file lives in practice, and a file in any other directory is ignored.
3. The **built-in defaults**, lowest precedence.

A `config.json` looks like this, and the committed `bridge-service/config.json` matches it:

```json
{
  "rest": { "port": 5000, "host": "127.0.0.1" },
  "gamepipe": { "id": "vox-deorum-bridge" },
  "eventpipe": { "enabled": true, "name": "vox-deorum-events" },
  "logging": { "level": "info" }
}
```

## Settings

| Setting | Default | Environment variable | Meaning |
| --- | --- | --- | --- |
| `rest.port` | `5000` | `PORT` | HTTP server port. Set it to `0` to let the operating system pick a free one. |
| `rest.host` | `127.0.0.1` | `HOST` | Bind address. `0.0.0.0` accepts connections from other machines, which the service is not hardened for; see the security note in [overview.md](overview.md). |
| `gamepipe.id` | `vox-deorum-bridge` | `gamepipe_ID` | Identifier for the DLL named pipe. Must match what the DLL was told to use. On TCP it is the instance name checked when the bridge connects. |
| `gamepipe.tcpPort` | unset (named pipe) | `gamepipe_TCP_PORT` | Loopback TCP port of the game, for a game under Wine. A port from 1 to 65535 dials `127.0.0.1:<port>`; a malformed value stops startup. See [Loopback TCP](connection.md#loopback-tcp). |
| `eventpipe.enabled` | `false` built in; `true` in the committed `config.json` | `EVENTPIPE_ENABLED` | Whether to run the named-pipe event broadcaster, the alternative to SSE. |
| `eventpipe.name` | `vox-deorum-events` | `EVENTPIPE_NAME` | Identifier for the event pipe. |
| `logging.level` | `info` | `LOG_LEVEL` | One of `error`, `warn`, `info`, `debug`. |

## How loading behaves

Loading happens once at startup in `bridge-service/src/utils/config.ts`, and apart from the TCP port there is no validation in it. Missing values fall back through the three sources to a default, and whatever is found is used as-is.

The [private headless real-tier tests](../testing.md#real-tier-tests-with-a-private-headless-game) skip `config.json`, using the launcher's private environment and built-in defaults.

The resolved `logging.level` sets the level of every Bridge Service logger, so `"level": "debug"` in `config.json` shows debug lines on the console with `LOG_LEVEL` unset, while `LOG_LEVEL=warn` overrides the file and hides them. The two log files keep their own levels: `error.log` records errors only, and `combined.log` records debug and more severe lines whatever the setting.

Both log files write one JSON record per line with an ISO UTC `timestamp`, such as `2026-12-16T18:49:45.474Z`, in development and production alike. The development console still shows local time, such as `2026-12-16 12:49:45.474`.

`EVENTPIPE_ENABLED` is read strictly: only the exact string `true` turns the event pipe on. Any other value, such as `1`, turns it off and overrides `config.json`.

`gamepipe.tcpPort` and `gamepipe_TCP_PORT` are the exception. Leaving `tcpPort` out of `config.json`, and leaving `gamepipe_TCP_PORT` unset or empty, selects the named pipe. Any value that is present but malformed stops startup with an error naming the setting, so a typo never silently picks a transport:

| Source | Accepted | Rejected, for example |
| --- | --- | --- |
| `gamepipe.tcpPort` in `config.json` | A JSON integer from 1 to 65535, such as `7801` | `null`, `""`, `"7801"`, `[7801]`, `0`, `1.5` |
| `gamepipe_TCP_PORT` | 1 to 65535 in plain digits, such as `7801` | `07801`, ` 7801`, `+7801`, `78o1`, `65536` |

The environment rule is the same one the game applies to `VOX_DEORUM_TCP_PORT`, so a value one side accepts the other side accepts too. When both sources are set, both are checked and the environment wins.

The other failure the loader reports is a `config.json` that does not parse as JSON. That is logged as an error and then ignored, so the service starts on environment variables and defaults, and a stray comma in the file looks exactly like the file not existing. Everything else fails quietly: a `PORT` that is not a number falls through to the next source rather than raising anything, and an unrecognized `logging.level` is handed to the logger unchecked. If a setting seems to have no effect, check its spelling and re-read the startup log, which prints the configuration the service actually resolved.

## Pipe names, and how the two sides find each other

Both `gamepipe.id` and `eventpipe.name` are _identifiers_, not full pipe paths. The bridge uses `node-ipc`, which prepends a `tmp-app.` prefix, so the configured id `vox-deorum-bridge` becomes the actual pipe `\\.\pipe\tmp-app.vox-deorum-bridge`. Off Windows, `node-ipc` uses a Unix socket instead, so the event pipe is `/tmp/app.vox-deorum-events`, where MCP connects. The [DLL connection page](connection.md#the-pipe) covers the wire details.

The game DLL builds its pipe name with the same prefix rule, but it reads its own setting to do it: the `VOX_DEORUM_PIPE_NAME` environment variable, described in [civ5-dll/connection.md](../civ5-dll/connection.md). Nothing links the two. They agree out of the box only because both default to `vox-deorum-bridge`.

The practical consequence is that `gamepipe.id` and `VOX_DEORUM_PIPE_NAME` must be set together, by hand, to the same value. Changing just one of them leaves the bridge dialing a pipe nobody is serving, and it will retry forever without reporting a mismatch. To run several games side by side, give each pair its own name.

## Other environment variables

- `BRIDGE_SHUTDOWN_URL_FILE`: if set, the service writes its real shutdown URL to this file once it is listening, so a launcher can discover the actual port. See [overview.md](overview.md).
- `NODE_ENV`: when `development`, error responses include more detail and an unhandled promise rejection will shut the service down.
- `USE_MOCK`: selects the mock DLL instead of the real game for the test suite. The mock is the default, and `npm run test:real` sets it to `false`. See [testing.md](../testing.md).
- `TEST_PAUSE_MUTEX_NAME`: replaces the `TurnByTurn` mutex name for manual pause, and is read only when `NODE_ENV=test`. See [testing.md](../testing.md#bridge-service-mock-vs-real-dll).
- `VOX_DEORUM_PAUSE_MUTEX_NAME`: overrides both the default and test mutex for manual and load-control pause when using TCP. The game must receive the same private name and confirm it in `connection_ready`. An invalid explicit name stops Bridge startup.

`npm run start:mock` needs no variable: it always starts the mock DLL. It defaults `PORT` to `5000`, `EVENTPIPE_ENABLED` to `false` and `NODE_ENV` to `production` when the environment does not set them.

## Settings that are not configurable

A handful of values are fixed in the source. They are listed here so they are not mistaken for missing config knobs; change them only by editing the source.

| Value | Setting | Where |
| --- | --- | --- |
| 600 seconds | Timeout for a Lua call to the DLL | `bridge-service/src/services/dll-connector.ts` |
| 300 ms first delay, growing by 1.5x per attempt, capped at 5 seconds | Reconnection backoff to the DLL, retried indefinitely | `bridge-service/src/services/dll-connector.ts` |
| 2 seconds | How long a graceful shutdown waits for the DLL to acknowledge the disconnect before giving up | `bridge-service/src/services/dll-connector.ts` |
| 5 seconds (default) | Timeout for an outbound external call, overridable per function at registration. A synchronous call from Lua waits at most 1 second inside the DLL before it returns `CALL_TIMEOUT`. | `bridge-service/src/services/external-manager.ts`, `civ5-dll/CvGameCoreDLL_Expansion2/CvConnectionService.cpp` (`CallExternalFunction`) |
| 5 seconds | SSE keep-alive ping interval | `bridge-service/src/routes/events.ts` |
| 1000 ms | How long an SSE client is told to wait before reconnecting | `bridge-service/src/routes/events.ts` (`createSession`) |
| 50 ms / 100 events | Event batching window and size | `bridge-service/src/routes/events.ts` |
| `!@#$%^!` | Message delimiter on the pipes | throughout the connectors |
| 10 MB | Maximum HTTP request body (large Lua scripts) | `bridge-service/src/index.ts` |
| 1 hour | HTTP server keep-alive timeout, long enough that idle SSE clients are not dropped | `bridge-service/src/index.ts` |

## Common configurations

For development, set `logging.level` to `debug`; the event pipe is already on in the committed file, so a local process can watch events as they arrive. For normal play, keep the committed `config.json`: info logging and the event pipe on, which the MCP server prefers over SSE ([bridge.md](../mcp-server/bridge.md#consuming-the-event-stream)).

## Running several games

Each game and its bridge form a pair that must not reach any other pair. Give each pair its own bridge `PORT`, its own game connection, and, if the event pipe is on, its own `EVENTPIPE_NAME`. Point each consumer, such as an MCP server, at its own bridge and event pipe, and keep these assignments the same across restarts.

With named pipes, give each pair a distinct `gamepipe_ID` and the same value in `VOX_DEORUM_PIPE_NAME` on the game side.

With loopback TCP, give each pair a distinct port and a distinct instance name:

| Pair | Instance name (`gamepipe_ID` and `VOX_DEORUM_PIPE_NAME`) | TCP port (`gamepipe_TCP_PORT` and `VOX_DEORUM_TCP_PORT`) | Bridge `PORT` | `EVENTPIPE_NAME` if enabled |
| --- | --- | --- | --- | --- |
| A | `game-a` | `7801` | `5001` | `events-a` |
| B | `game-b` | `7802` | `5002` | `events-b` |

For example, with the game under Wine and the bridge running natively on Linux:

```bash
VOX_DEORUM_TCP_PORT=7801 VOX_DEORUM_PIPE_NAME=game-a wine Civ5.exe
gamepipe_TCP_PORT=7801 gamepipe_ID=game-a PORT=5001 EVENTPIPE_NAME=events-a npm run start:dist -w bridge-service
```

What keeps the pairs apart:

- Each game listens on its own port. If two games are given the same port, the second one's log reports the bind error and it keeps retrying, while its bridge keeps waiting.
- A bridge whose game is down keeps retrying its own port and never reaches another game.
- The [pairing check](connection.md#pairing-check) refuses a bridge whose instance name does not match the game on that port, for example a stale bridge still retrying after a different game took the port.
- The check is not authentication, and it cannot tell apart two games that share both a port and a name. Use a unique port and a distinct name for any games that could overlap, including a stale bridge that is still retrying. Keep a game's name the same when it restarts so its own bridge pairs again.

Ordinary Windows launches share the `TurnByTurn` mutex for manual pause. Give isolated TCP pairs distinct `VOX_DEORUM_PAUSE_MUTEX_NAME` values on both sides for independent whole-game pause; the [isolated Windows launcher](../distribution/setup.md#isolated-windows-headless-checks) sets these automatically, along with the other connections and private writable game paths. Per-player pause and production mode always travel over each pair's own connection. On Linux, manual pause is unavailable because it relies on a Windows mutex; per-player pause and production mode still work. See [Manual pause on Linux](connection.md#manual-pause-on-linux).
