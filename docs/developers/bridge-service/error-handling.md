# bridge-service: Error Handling

The bridge sits between a game that can crash or close at any moment and external services that may be slow or unreachable. Its error handling follows three rules:

- Keep the connection to the game alive at all costs.
- Fail individual requests cleanly rather than hanging.
- Report failures back to callers in a consistent shape.

This page explains the failure modes and how the bridge recovers from them. The codes below are the `ErrorCode` enum in `bridge-service/src/types/api.ts`. What follows is the behavior behind them.

## The error envelope

JSON API handlers use a shared envelope. On success it carries `success: true` and any `result`. On failure it carries `success: false` and an `error` with a machine-readable `code`, a message, and optional `details`. The game-control routes use the same helpers, so a failed pause arrives as a coded error.

A handler that returns a failure envelope through `handleAPIError` still sends HTTP 200; check `success` in the body. An exception returns 500 and an unknown route returns 404. `POST /shutdown` sends a 202 acknowledgement, and `GET /events` sends a stream after connecting.

The codes a caller actually has to reason about:

| Code | What happened | Does the bridge recover? |
| --- | --- | --- |
| `DLL_DISCONNECTED` | The game pipe is down: the game is closed, restarting, or the mod is not loaded. Also returned when a pause or registration notification could not be delivered. | Yes, infinite reconnection with backoff. |
| `CALL_TIMEOUT` | A call exceeded its timeout: 600 seconds for Lua, per-registration for outbound external calls, or 1 second for a synchronous external call, a cap the DLL applies whatever the registration says. | The request is abandoned and cleaned up; the connection stays up. |
| `LUA_EXECUTION_ERROR` | The Lua function or script ran but failed inside the game. | No, it is a caller or script problem. |
| `SERIALIZATION_ERROR` | The DLL could not read a Lua request, for example one too large or nested too deeply, or could not fit its arguments on the Lua stack ([size limits](../../../bridge-service/docs/api-reference.md#request-size-limits)). Nothing ran. | No, send a smaller request. |
| `RESULT_TOO_LARGE` | The Lua ran, but its result did not fit the DLL's reply ([result size limit](../../../bridge-service/docs/api-reference.md#result-size-limit)). | No. Retrying may repeat side effects, so ask for less. |
| `INVALID_FUNCTION` | A call named a function that is not registered, in either direction, or `DELETE /external/register/:name` named an unknown function. | No. |
| `INVALID_TARGET` | A `lua_execute` named a `target` other than `gameplay` or `client`, including an explicit null or a non-string value. The bridge rejects it before dispatch, and the DLL repeats the check. | No, fix the request. |
| `INVALID_SCRIPT`, `INVALID_ARGUMENTS` | Malformed request: missing script, a `/lua/call` without `function`, a `/lua/batch` body that is empty or not an array, invalid registration including a URL that is not HTTP or HTTPS, or a player id outside 0 to 63. | No, fix the request. |
| `NETWORK_ERROR` | An outbound external call answered with a non-2xx status, such as 503, or could not be reached at all. Also covers a failed write to the game pipe. | No, the registration persists and the caller decides whether to retry. |
| `CALL_FAILED` | An external endpoint reported this code inside its own 2xx response. The bridge passes the response through, and the DLL gives Lua the code without the endpoint's message. | No, the endpoint owns the failure. |
| `INTERNAL_ERROR` | An unhandled exception in a route, a manual pause or resume that could not be performed, or an unexpected failure while calling an external endpoint. | Varies. |
| `NOT_FOUND` | Unknown endpoint. | No. |

Nothing in the bridge's `src/` constructs `SERIALIZATION_ERROR`; a bridge-side parse failure is handled the way [Malformed messages](#malformed-messages) describes and never reaches an HTTP caller. The code comes from the DLL, which also gives it to Lua. The calling Lua receives `nil` and `SERIALIZATION_ERROR` when its arguments do not fit the DLL's [512 KiB JSON pool](../civ5-dll/connection.md#external-call-size), so the call is not sent, or when the DLL cannot read an external function's successful answer, for example because it is too large or nested too deeply. A synchronous call that passed thousands of arguments receives it too when a nested answer has no room on the [Lua stack](../civ5-dll/connection.md#lua-stack-room). Lua code that calls external functions should handle it.

## Losing the game connection

This is the failure the bridge is most careful about, because it is the most common. Players close the game, and the bridge has to be running before the game starts. The connection lifecycle is described in full in [connection.md](connection.md). From an error-handling standpoint, the important guarantees are:

- **No request hangs across a disconnect.** When the pipe drops, every in-flight request is immediately settled with `DLL_DISCONNECTED` rather than being left to time out. Sends attempted while disconnected fail fast with the same code.
- **Reconnection is automatic and unbounded.** The bridge retries forever with exponential backoff, starting at 300 ms and levelling off at 5 seconds, so the game can come and go freely.
- **Registrations survive; auto-pauses deliberately do not.** Outbound external-function registrations are replayed on reconnect and production mode is re-enabled, so callers do not have to re-establish them. The paused-player set is cleared when the connection drops, on purpose, so that a crash cannot leave a player frozen. An agent that still needs a player paused registers it again.
- **Health reflects the truth, one level down.** `GET /health` always answers HTTP 200 with a successful envelope. The interesting flag is inside it: `result` carries `dll_connected`, `uptime`, `version`, and its own `success`, which is true only when the service is running _and_ the DLL is connected. `GET /stats` exposes the pending-request count and the reconnection-attempt count for deeper inspection.

## Timeouts

A Lua call that the game never answers is cleaned up after 600 seconds and returned as `CALL_TIMEOUT`. The pending entry is removed so it does not leak.

If a single Lua call is timing out, either the game is not reaching a message pump (for example while it loads a save, or when its process is busy or hung), or the Lua function itself runs long. A pause holds turns, not calls: the DLL drains its message queue at the start of each game update, before it checks the manual or per-player pause, and blocking diplomacy input does not stop that drain either. Removing a paused player or a pipe drop lifts the per-player hold, while a manual pause can still hold the turn until it is resumed. The three pause mechanisms are compared in [overview.md](overview.md).

Outbound external calls have their own, much shorter timeout (5 seconds by default, set per registration), reported the same way. A synchronous external call is also capped at 1 second by the DLL, which returns `CALL_TIMEOUT` to Lua after that.

## When an external service fails

Outbound calls, meaning game Lua reaching out to a registered HTTP endpoint, are the caller's responsibility. A non-2xx status, a refused connection or any other transport failure is reported as `NETWORK_ERROR`, and a call the endpoint never answers as `CALL_TIMEOUT`. A 2xx response is passed on to the DLL as the endpoint sent it, and Lua receives its `result`, or `nil` and its `error.code`, such as `CALL_FAILED` ([api-reference.md](../../../bridge-service/docs/api-reference.md#callback-request)). In every case the bridge **leaves the registration in place** and does not retry on its own.

Retry logic, if wanted, belongs in the game's Lua, which can check whether a function is registered and loop on failure. This keeps the bridge stateless about external-service health and stops it from silently swallowing or amplifying failures.

## Malformed messages

Defensive parsing runs throughout the connector. On the pipe, incoming data has unescaped control characters sanitized before parsing, a workaround for a DLL quirk noted in [connection.md](connection.md). Anything that still fails to parse is logged as an error and dropped. There is no pending request to attach a code to at that point, so the only trace is the log line; run with `LOG_LEVEL=debug` if you suspect the game is sending something the bridge cannot read.

A game event that simply never arrives is a different problem and usually not an error at all. Most often the DLL filtered it before sending. See [When an event never arrives](connection.md#when-an-event-never-arrives).

At the HTTP layer, unknown routes return `NOT_FOUND` with status 404. A handler that returns a failure envelope still answers HTTP 200; the envelope carries the code, such as `LUA_EXECUTION_ERROR` for a Lua syntax error. Any unhandled exception is caught by a wrapper around each route and by a global handler, both answering HTTP 500 with `INTERNAL_ERROR` and the message `Internal server error`. The thrown text appears in `error.details` only when `NODE_ENV` is `development`; test, production and an unset environment omit the field. A coded error returned on purpose keeps its own message and details.

## See also

- `bridge-service/src/types/api.ts` holds the `ErrorCode` enum that the bridge's own responses use.
- [connection.md](connection.md) covers the reconnection and request-tracking machinery behind these guarantees.
- [configuration.md](configuration.md) shows which timeouts are settings and which are fixed in the source.
