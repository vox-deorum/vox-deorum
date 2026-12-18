# Game session

A game session runs one game of Civilization V from launch to victory. If the player restarts or starts a new game in the same Civ V process, the session follows that game instead (see [New game inside Civ V](#new-game-inside-civ-v)). It starts the game, creates a player loop for each AI seat, reacts to game events, and shuts everything down at the end. Its engine-control Lua, including load-screen transitions, voluntary game close and strategic view, uses the `client` script target and keeps each transition in one script.

`StrategistSession` (`src/strategist/session/strategist-session.ts`) is the class. It starts from the console (`npm run strategist`, `src/strategist/console.ts`) or from the dashboard's Session view.

## Lifecycle

1. **Launch.** The session validates model references and prompt folders before `VoxCivilization` starts the game. It waits up to 30 seconds for the process, then attaches (see [Sessions](../../framework/sessions.md#launching-the-game)). Launcher errors or a missing process fail startup.
2. **Prepare.** The session connects to MCP and creates one `VoxPlayer` per configured seat when the game is bound. It writes the per-game [reference files](../../workspace/store.md#game-reference) before starting the player loops. Each loop sets its [strategist mark](overview.md#the-roster) before processing its first turn, except for `none-strategist`. A setup failure stops the session before any loop starts.
3. **Play.** The session reacts to MCP notifications:

   | Notification | Effect |
   | --- | --- |
   | `PlayerDoneTurn` | Drives each player's [turn loop](player-loop.md). Loading a save in the same game process clears the marks. The turn loop restores a missing mark when it refreshes the player's options, so the player's first turn after the reload may run unmarked. |
   | `GameSwitched` | Rebinds to the new game ID and replaces the active seats. Outgoing seats stop without clearing marks. This also happens when the player restarts or starts a new game from inside Civ V. See [New game inside Civ V](#new-game-inside-civ-v). |
   | `DLLConnected` | Means the game finished setting up. Ends the hang deadline and reapplies marks for active strategist seats on a new DLL connection. A mark only counts while the connection that set it is still active. |
   | `DLLDisconnected` | Starts a three-minute hang deadline. See [Crash recovery](#crash-recovery). |
   | `PlayerVictory` | Shuts down gracefully once the game's archive is safely on disk. |

4. **Stop.** The session aborts the active player loops and gives all mark clears up to three seconds before moving on. It logs any failures and continues teardown. Each loop closes its context and workspace store as it exits.

## Session configs

Sessions are configured by JSON files in `vox-agents/configs/` (type `StrategistSessionConfig`). The top level has curated starters. `vox-agents/configs/experiments/` has research and recording configs.

| Field | Purpose |
| --- | --- |
| `llmPlayers` | Which player IDs the AI controls, and which strategist (and optionally which model) plays each. |
| `autoPlay` | The usage mode. See below. |
| `repetition` | Play several games in a row. See below. |
| `production` | Animation and recording behavior. See [Media](recording.md). |
| `mapScript` | Map script for new games, written as Civ V stores it in `config.ini` under `LastMapScript`, for example `"Assets\\Maps\\Continents.lua"` (backslashes doubled for JSON). If omitted or empty, Civ V uses its saved selection. The override is temporary, like the seeds under [Repeating games](#repeating-games). |

Per-seat settings such as `files`, `triage`, and `prompts` can also go on a seat. They are described in [Files](../../workspace/files.md), [Tiers and triage](../../models/tiers-and-triage.md), and [Prompt files](../../framework/prompt-files.md).

### Usage modes

| Mode | Behavior |
| --- | --- |
| Interactive (default) | Pauses on human turns so a person can play alongside the AI. |
| Observe | Auto-plays everything, for watching or batch experiments. |
| Human control | Observe mode with a person in a strategist seat. Turned on by assigning `human-strategist`. See [Human control](human-control.md). |

### Repeating games

`repetition` plays several games in sequence. Combined with fixed seeds and seat rotation, this makes experiments repeatable.

- **Launch settings.** For a new game, `VoxCivilization` (`src/game/vox-civilization.ts`) writes the configured random seeds and any `mapScript` into Civ's `config.ini` before launch. The session restores the old values as soon as the game is in, so a crash or a killed session after that point does not leave them behind.
- **Checking seeds.** The session compares the seeds Civ reports with the ones requested, and records both.
- **No stale seeds.** When a new-game config has no `randomSeeds`, the seeds are written as zero for that launch, so fixed seeds left in the user's `config.ini` do not carry over.
- **Seating.** Player seats can rotate between runs.

### Command-line flags

How the game starts is chosen at launch and is not saved in a config:

| Flag           | Effect                   |
| -------------- | ------------------------ |
| (none)         | Start a new game.        |
| `--load`, `-l` | Load a save.             |
| `--wait`, `-w` | Wait for a manual start. |
| `--headless` | Run autoplay in the local VP64 Release server. Supports `--load`; requires AI seats and no visual production. |

Other flags: `--config`/`-c`, `--players`/`-p`, `--strategist`/`-s`, `--autoPlay`/`-a`, `--repetition`/`-r`, and `--seed`.

For example, run `scripts\vox-deorum.cmd strategist --config self-play.json --headless` after building the [Release server](../../../civ5-dll/building.md) and loading the Vox Deorum mods in desktop Civ V. Close Civ V first. The server uses the VP64 installer's game and user folders to copy the modded databases and Lua files into a private directory. It waits for game identity and seat setup before playing. After MCP archives victory, the session closes the server and the loop can start the next game.

Headless `--load` picks the latest save under `ModdedSaves\single`, skipping victory files and numbered slots from finished standalone games. Crash recovery uses the latest completed slot with this session's prefix in `single\auto`, falling back to the original load file if needed. The session checks the game ID again before resuming. A fresh game interrupted before the first checkpoint on turn one retries with the same seeds and a new game ID.

Use ASCII paths for the Release build, temporary folder and saves because VP64 reads paths through the Windows code page. For a custom Bridge connection, set `gamepipe_ID` or `gamepipe_TCP_PORT` in the launch environment. Each game keeps up to five numbered saves and a victory save. After an unexpected exit the console reports where to find the server logs.

## Crash recovery

`VoxCivilization` checks the desktop Civ V process ID every three seconds. It reports an exit after three consecutive checks fail to find the process. A successful check resets the count. The standalone host listens for its child process to exit directly.

When the DLL disconnects, the session gives the game three minutes (`reconnectTimeoutMs`) to come back. Only `DLLConnected` ends the deadline. A bridge reconnect or `GameSwitched` alone does not, since MCP still has setup to finish. A newer disconnect replaces the deadline, and a process exit or shutdown cancels it.

If the game is still not ready when the deadline ends, the session kills it. The process-exit handler then relaunches it, with up to three attempts, and play resumes where the strategists left off. A relaunch that loads the same game keeps the existing `VoxPlayer`s: each one treats a repeated turn as a reload and restarts its timeline from there. Players are only recreated when `GameSwitched` reports a different game ID. The relaunch loads the latest save, except in wait mode (`--wait`), where Civ V starts and the user loads the game manually.

A relaunch must reproduce the claim's fixed seeds. If it loads a different game whose seeds differ, the session stops with the seed verification error, as it does on first launch. Until play is confirmed, the session holds turn events instead of passing them to the seats: after a process exit it waits for `DLLConnected`, and during a switch to a different game it waits until the seeds are verified and the new seats have started. It then delivers the latest held turn for each seat. For a different game, play resumes only from the game switch after that check, so `DLLConnected` or a turn arriving earlier does not restart autoplay.

## New game inside Civ V

When the player restarts or starts a new game from inside Civ V, the session follows it: it stops the old seats, binds the new game ID, starts fresh seats and logs the switch. The reload counts as a disconnect, so it gets the same three-minute deadline.

The session counts a new game ID as the player's when the session is running and has already bound a game in the current Civ V process. The first bind after a process exit is crash recovery until the next `DLLConnected`.

The player's own launch settings are back in place by then, so a restarted game can roll different seeds:

| Seeds of the new game | Archive | Repeating games |
| --- | --- | --- |
| No fixed seeds, or all match | `experiment` is the config name, as usual. | Normal completion rules. |
| Different from the fixed seeds | The session logs a warning and records `seedMismatch`. It writes `experiment` as `none`, so MCP archives the game under `archive/none`. | The cell is released as incomplete, even on victory. |
