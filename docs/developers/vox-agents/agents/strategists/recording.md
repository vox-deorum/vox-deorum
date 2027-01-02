# Game capture with OBS

Vox Deorum records or livestreams games through OBS Studio, driven by the strategist session.

## Production modes

A [game session's](game-session.md) config carries a `production` mode that decides how the game looks and whether OBS is involved.

| Mode | Animations | OBS | Notes |
| --- | --- | --- | --- |
| `none` (default) | skipped in observe mode | no | Uses strategic view during autoplay for speed. |
| `test` | on | no | Plays animations without capture. |
| `livestream` | on | yes | Streams via OBS. |
| `recording` | on | yes | Captures segment-based video via OBS. Needs an [event source](#event-sources) that Vox Deorum does not ship. |

Helper predicates in `src/types/config.ts` split these into "visual" modes (play animations, keep the normal view) and "OBS" modes (initialize capture).

## ObsManager: driving OBS Studio

`ObsManager` (`src/game/recording/obs-manager.ts`) is a singleton that controls OBS Studio over its WebSocket protocol, using `obs-websocket-js`.

On initialization it makes sure OBS is running (launching it if needed), connects, and builds its scenes programmatically:

- **A game scene** with a window capture and an application-audio capture of the Civilization V process.
- **A pause scene** with a static image, for livestreams.

Capture details:

- Both game inputs are pointed at the running game on every setup, and again whenever a game process is attached (first launch, an existing game, or a crash relaunch). So the capture follows the build that is actually running, whichever the DX11 setting asked for.
- A change made while OBS is disconnected is applied when it reconnects.
- Desktop and microphone audio are muted for the session, so only game audio is recorded.

Production then follows a simple lifecycle: start, pause, resume, stop. Pausing means different things by mode: recordings pause the file so there is no dead air, while livestreams switch to the pause scene.

Recordings are organized per game. When the session learns its game ID, the manager redirects OBS output to a `{recordings}/{gameID}/` directory, restored on shutdown. Healthy connections are checked every ten seconds. Failures trigger relaunch and reconnection attempts with a growing delay capped at sixty seconds, continuing until recovery or shutdown. The manager resumes active production after reconnecting and registers with the process manager for cleanup.

Configuration lives under `obs` in `config.json` (executable path, WebSocket port and password, profile, scenes, output directory), with environment-variable overrides. This path needs a recent OBS Studio on Windows with the obs-websocket v5 server enabled.

## ProductionController: cutting segments

Recording a whole game produces hours of dead time, so the strategist session never calls ObsManager directly. It goes through `ProductionController` (`src/game/recording/production-controller.ts`), which cuts recordings into **segments** aligned with on-screen action.

The game's render events drive a small state machine:

1. A major-player panel switch starts a segment.
2. Each major-player panel switch or animation-start event restarts a ten-second grace timer.
3. When the timer expires, the segment stops. Minor-player switches are logged within active segments and do not extend the timer.

In livestream mode the controller passes straight through to ObsManager.

Alongside the video files, the controller writes `segments.jsonl` in the recording directory: one line per start, switch, or stop event, with the turn, player, wall-clock timestamp, and (on stop) the output filename. That log is the contract with the narrators pipeline.

The [narrator pipeline](../oracle-and-archivist/narration.md) consumes the segment log.

## Event sources

Recording mode requires an in-game addin that raises `VD_TopPanelAutoSwitchedPlayer`. The addin may also raise `VD_AnimationStarted`, which is optional. The Vox Deorum mod only [relays these Lua events](../../../civ5-mod/lua-hooks.md#outbound-in-game-ui-events-become-bridge-events). Neither the mod nor the `civ5-dll` files, including the Vox Populi and EUI screens, raise them. According to the project owner, these events belong to the `(4) Observer Mode` modmod. Its code is not in this repository, so its event support has not been verified here. Without the required event, a `recording` run captures no video.

| The addin raises | Controller receives | With no segment running | During a segment |
| --- | --- | --- | --- |
| `LuaEvents.VD_TopPanelAutoSwitchedPlayer(playerID, prevPlayerID)` | `PlayerPanelSwitch` | Starts one, for a major player | Logs a `switch`; a major player also restarts the timer |
| `LuaEvents.VD_AnimationStarted(playerID, eventInfo)` | `AnimationStarted` | Nothing | Restarts the timer, for a major player |

### Missing panel switches

After a few turns, a run with no switches has an empty `segments.jsonl` and no video. The Vox Agents log shows `Segment log opened` with no `Segment started` after it. To find where the events stop, query the game's knowledge database, which stores every relayed event:

```sql
SELECT Event, Payload FROM RenderEvents WHERE Event = 'PlayerPanelSwitch';
```

- **No rows:** no switch reached the MCP server. Check that an addin raising the event is enabled.
- **Only rows with `"isMinorCiv":true`:** city-states and barbarians never start a segment.
- **Rows for major players:** check OBS. Events are ignored while OBS is disconnected, and a failed start logs `Failed to start segment`.
