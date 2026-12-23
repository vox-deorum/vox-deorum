# Sessions and process lifecycle

A **session** is a long-running job, such as playing one game from start to finish. Sessions are the outermost layer: a session creates contexts, contexts start runs, and runs call agents.

```
process
 └── session (one game)          VoxSession
      ├── Civilization V process  VoxCivilization
      └── one context per seat    VoxContext  ──►  runs  ──►  agents
```

This page covers sessions, how a session launches the game, the global registries, and shutdown.

## Sessions

`VoxSession` (`src/agents/runtime/vox-session.ts`) is the base class. The dashboard reports these states, defined by `SessionState` in `src/types/api.ts`:

| State      | Meaning                                          |
| ---------- | ------------------------------------------------ |
| starting   | Launching the game and preparing players.        |
| running    | Playing.                                         |
| recovering | Relaunching after a crash.                       |
| stopping   | Shutting down cleanly.                           |
| stopped    | Inactive or finished. This is the initial state. |
| error      | Failed, with an error message.                   |

Pausing is a separate flag: a paused session stays running, finishes work already in progress, and holds new work until resumed.

`StrategistSession` is the main implementation (see [Game session](../agents/strategists/game-session.md)). The implemented assemble stage of the [narrator pipeline](../agents/oracle-and-archivist/narration.md#the-narrators-pipeline) is a session too.

## Launching the game

Sessions that start Civilization V do it through `VoxCivilization` (`src/game/vox-civilization.ts`). It:

1. Generates the launch Lua from templates. A new game's Lua carries the resolved [game settings](../agents/strategists/game-session.md#game-settings).
2. When preparing Civ's `config.ini` for a new game, sets `ThreadedExecute = 0` for VP64 rendering alongside any fixed seeds, map script and, for civilization picks, `LoggingEnabled = 1`. It restores the old values once the game is in. If the file is missing, only one of those overrides creates it (see [Game session](../agents/strategists/game-session.md#repeating-games)).
3. Starts the game and attaches to its process.
4. Keeps the desktop process bound until the session ends.

The `useDX11` setting (on by default) launches the DirectX 11 build. If an install does not have it, the launch script falls back to the standard build. The manager watches for both process names and reports the one it attached to through `getGameExecutable`.

## Global registries

Three registries connect the parts of the process:

| Registry | Holds | Defined in |
| --- | --- | --- |
| `agentRegistry` | Every available agent. | `src/agents/runtime/agent-registry.ts` |
| `sessionRegistry` | Active sessions. Allows only one game session at a time. | `src/agents/runtime/session-registry.ts` |
| `contextRegistry` | Live contexts, so web routes can find them. | `src/agents/runtime/context-registry.ts` |

## Service recovery on Windows

Vox Agents keeps one restart history per child. For example, when Bridge exits it tries the previous port first, gives MCP the new address over IPC and replaces the MCP client session and event stream. MCP stays up. After three automatic restarts within five minutes, press R in an interactive desktop or headless game console to retry or Q to exit. For unattended runs, redirect standard input or set `CI=1` so the launch shuts down and reports failure instead of waiting for a choice.

During recovery, strategist seats cancel their old work. Before releasing held turns the session compares the verified game ID and timeline with the live game, checks the headless host when applicable and reads the turn, pause and seat state. A different game stops the session. A game that remains unavailable can enter normal crash recovery.

## Shutdown

Confirm Q with Y to leave desktop Civilization V running, including during autoplay. K also closes the verified desktop game. Either choice stops this launch's headless game. The launcher cancels restarts, runs shutdown hooks, drains MCP and Bridge and releases the desktop claim last. On abrupt parent loss the service children watch Node IPC and managed Windows VP64 watches the process named by `VD_PARENT_PID`.

`processManager` (`src/agents/runtime/process-manager.ts`) handles the stop signals (SIGINT, SIGTERM, SIGBREAK, SIGHUP) in one place. Each entry point and long-lived service registers a named shutdown hook, and hooks run in the order they were registered.

The strategist console registers three:

| Hook | Does |
| --- | --- |
| `terminal` | Restores the console. |
| `session` | Stops the running game session. Each context closes its own telemetry database as part of this. |
| `telemetry` | Flushes spans that have not been written yet. |
