# Game session

A game session runs one game of Civilization V from launch to victory. If the player restarts or starts a new game in the same Civ V process, the session follows that game instead (see [New game inside Civ V](#new-game-inside-civ-v)). It starts the game, creates a player loop for each AI seat, reacts to game events, and shuts everything down at the end. Its engine-control Lua, including load-screen transitions, voluntary game close and strategic view, uses the `client` script target and keeps each transition in one script.

`StrategistSession` (`src/strategist/session/strategist-session.ts`) is the class. It starts from the console (`npm run strategist`, `src/strategist/console.ts`) or from the portal's Session view.

## Lifecycle

1. **Launch.** The session validates model references and prompt folders. On desktop, `VoxCivilization` starts the game and waits up to 30 seconds for the process, then attaches (see [Sessions](../../framework/sessions.md#launching-the-game)). In [headless mode](#headless-self-play), the session starts a paused VP64 server directly. Launcher errors or a missing process fail startup.
2. **Prepare.** The session connects to MCP and creates one `VoxPlayer` per configured seat when the game is bound. It writes the per-game [reference files](../../workspace/store.md#game-reference) before starting the player loops. Each loop sets its [strategist mark](overview.md#the-roster) before processing its first turn when its strategist controls strategy. A setup failure stops the session before any loop starts.
3. **Play.** The session reacts to MCP notifications:

   | Notification | Effect |
   | --- | --- |
   | `PlayerDoneTurn` | Drives each player's [turn loop](player-loop.md) with the recorded event ID, timeline and steered status. Loading a save clears the marks; an unsteered notification tells an active strategist seat to restore its mark before refreshing reports. |
   | `GameSwitched` | Rebinds to the new game ID and replaces the active seats. Outgoing seats stop without clearing marks. This also happens when the player restarts or starts a new game from inside Civ V. See [New game inside Civ V](#new-game-inside-civ-v). |
   | `DLLConnected` | Means the game finished setting up. Ends the hang deadline and reapplies marks for active strategist seats whose strategist controls strategy on a new DLL connection. A mark only counts while the connection that set it is still active. |
   | `DLLDisconnected` | Starts a three-minute hang deadline, unless the player left the game. See [Crash recovery](#crash-recovery). |
   | `PlayerLeftGame` | The player left for the main menu, another save or the desktop. The session waits for the next game, or ends when Civ V closes. See [When the player leaves the game](#when-the-player-leaves-the-game). |
   | `PlayerVictory` | Shuts down gracefully once the game's archive is safely on disk. With [`retention`](#keep-selected-files-per-game), the game counts as complete only after its summary is published. |

4. **Stop.** The session aborts the active player loops and gives mark clears for seats whose strategist controls strategy up to three seconds before moving on. It logs any failures and continues teardown. Each loop closes its context and workspace store as it exits.

## Session configs

Sessions are configured by JSON files in `vox-agents/configs/` (type `StrategistSessionConfig`). The top level has curated starters. `vox-agents/configs/experiments/` has research and recording configs.

| Field | Purpose |
| --- | --- |
| `llmPlayers` | Which player IDs the AI controls, and which strategist (and optionally which model) plays each. |
| `autoPlay` | The usage mode. See below. |
| `repetition` | Play several games in a row. See below. |
| `production` | Animation and recording behavior. See [Media](recording.md). |
| `game` | New-game settings: map, size, city-states, difficulty, speed, era, climate, sea level, victories and a civilization per seat. See [Game settings](#game-settings). |
| `mapScript` | Same as `game.mapScript`, kept for older configs. See [Game settings](#game-settings). |
| `retention` | What each headless autoplay game keeps. See [Keep selected files per game](#keep-selected-files-per-game). |
| `id` | Identifies the setup to the games played with it. The portal adds it, and keeps it when the setup is edited or renamed. Remove it from a file you copy by hand. Two setups with the same one are refused. |

Per-seat settings such as `files`, `triage`, and `prompts` can also go on a seat. They are described in [Files](../../workspace/files.md), [Tiers and triage](../../models/tiers-and-triage.md), and [Prompt files](../../framework/prompt-files.md).

### Usage modes

| Mode | Behavior |
| --- | --- |
| Interactive (default) | Pauses on human turns so a person can play alongside the AI. |
| Observe | Auto-plays everything, for watching or batch experiments. |
| Human control | Observe mode with a person in a strategist seat. Turned on by assigning `human-strategist`. See [Human control](human-control.md). |

### Repeating games

`repetition` plays several games in sequence. Combined with fixed seeds and seat rotation, this makes experiments repeatable.

- **Launch settings.** For a new game, `VoxCivilization` (`src/game/vox-civilization.ts`) writes the configured random seeds and any map script into Civ's `config.ini` before launch. When the config has a `game` block, it also turns on `LoggingEnabled` so it can read a refused setting from `Lua.log`. The session restores the old values as soon as the game is in, so a crash or a killed session after that point does not leave them behind.
- **Checking seeds.** The session compares the seeds Civ reports with the ones requested, and records both.
- **No stale seeds.** When a new-game config has no `randomSeeds`, the seeds are written as zero for that launch, so fixed seeds left in the user's `config.ini` do not carry over.
- **Seating.** Player seats can rotate between runs. When a person plays, player 0 stays theirs and only the rivals' seats rotate, so a cycle has one game per rival seat. A game always has an even number of players, and the cycle includes the one added to make it even. Named experiments cycle only through the seats up to the highest one in the config.

### Command-line flags

How the game starts is chosen at launch and is not saved in a config:

| Flag           | Effect                   |
| -------------- | ------------------------ |
| (none)         | Start a new game.        |
| `--load`, `-l` | Load a save.             |
| `--wait`, `-w` | Wait for a manual start. |
| `--headless` | Run autoplay in the local VP64 Release server. Supports `--load`; requires AI seats and no visual production. |

From the portal, `POST /api/session/start` takes `start` or `wait` as `gameMode`. There, `wait` also [follows the player's games](#following-the-players-games), which `--wait` does not.

Other flags: `--config`/`-c`, `--players`/`-p`, `--strategist`/`-s`, `--autoPlay`/`-a`, `--repetition`/`-r`, and `--seed`.

## Game settings

The optional `game` block describes the new game. Both hosts read it the same way, so a config that sets a field gets the same game on the desktop and in [headless mode](#headless-self-play).

```json
{
  "name": "emperor-quick",
  "type": "strategist",
  "game": {
    "mapScript": "Assets\\Maps\\Continents.lua",
    "mapSize": "Standard",
    "cityStates": 16,
    "difficulty": "Emperor",
    "speed": "Quick",
    "era": "Ancient",
    "climate": "Temperate",
    "seaLevel": "Medium",
    "victories": ["Domination", "Science", "Culture", "Diplomatic", "Time"],
    "civilizations": { "1": "CIVILIZATION_ROME" }
  },
  "llmPlayers": { "1": { "strategist": "simple-strategist" } }
}
```

Every field is optional. A field with named values accepts either the game's type key, such as `HANDICAP_EMPEROR`, or the short name in the table below, such as `Emperor`. Both give the same game. The portal stores type keys, read from [the player's own game data](#game-options-in-the-portal), so a mod's era such as `ERA_ENLIGHTENMENT` works too. Short names are matched exactly, with one spelling each:

| Field | Accepted values |
| --- | --- |
| `mapScript` | A script path as Civ V stores it in `config.ini` under `LastMapScript`, for example `"Assets\\Maps\\Continents.lua"` (backslashes doubled for JSON). This short form picks a mod's version of the map first, see [Desktop map script paths](#desktop-map-script-paths). The top-level `mapScript` means the same. An empty value counts as unset. If both are set they must be equal. |
| `mapSize` | `Duel`, `Tiny`, `Small`, `Standard`, `Large`, `Huge` |
| `cityStates` | A whole number from 0 to 41, VP's city-state slot limit. A map can place fewer. |
| `tacticalSearchDifficulty` | Same names as `difficulty`. Sets only native branches, choices per unit and completed positions, including fallback. Defaults to the player's effective difficulty. Works in [every kind of game](#tactical-search-in-games-vox-deorum-did-not-start). |
| `dllLogging` | Set to `true` to request detailed DLL logs on launch and recovery. False or omitted leaves normal logging and retention choices alone. |
| `tacticalInference` | Use `0` for off, `1` for major AI civilizations or `2` to include city-states. Omit to keep the game data's settings. |
| `tacticalDecoder` | Choose `"greedy"`, `"sampled"`, `"outcome"` or `"outcome-beam"` for all players using inference. When all four decoder fields are left out, [the mod database rows](../../../civ5-dll/building.md#optional-tactical-scorer) apply, then the scorer manifest. Greedy takes the most likely action. Sampled draws one plan using the game seed. This choice survives checkpoint recovery and never enables inference by itself. [The game checks it](#decoder-override-checks). |
| `tacticalCandidates` | Positive whole-number width for `"outcome-beam"`. The game uses `4` when it is left out. Other decoders refuse this field. |
| `tacticalTemperature` | Positive number for `"sampled"`, `"outcome"` or `"outcome-beam"`. The game uses `1.0` when it is left out. Adjusts the sampling distribution for sampled, or the plausible actions for the outcome decoders. Greedy refuses this field. |
| `tacticalBeamSelection` | Which partial plans `"outcome-beam"` keeps: `"quality"` keeps the highest graded, `"quality-diversity"` keeps the best plus others that differ from it. The game uses `"quality-diversity"` when it is left out. Other decoders refuse this field. |
| `difficulty` | `Settler`, `Chieftain`, `Warlord`, `Prince`, `King`, `Emperor`, `Immortal`, `Deity` |
| `speed` | `Quick`, `Standard`, `Epic`, `Marathon` |
| `era` | `Ancient`, `Classical`, `Medieval`, `Renaissance`, `Industrial`, `Modern`, `Atomic`, `Information` |
| `climate` | `Temperate`, `Tropical`, `Arid`, `Rocky`, `Cold`. How a map script uses `Rocky` is up to the script. |
| `seaLevel` | `Low`, `Medium`, `High` |
| `victories` | A nonempty list of `Time`, `Science`, `Domination`, `Culture`, `Diplomatic`. Victories left out are turned off. |
| `civilizations` | Civilization type keys such as `"CIVILIZATION_ROME"`, keyed by the game's player index. A seat left out gets a random civilization. |

The session checks the block before it launches anything. A `game` value that is not an object, a map script that is not a string, an unknown name, a city-state count out of range, an empty victory list, a seat outside the player count or a civilization picked twice stops the session with a message naming the field, for example `game.speed "Fast" is not one of Quick, Standard, Epic, Marathon`. Any value with the form of a type key passes this check. Each host then looks up every key in the game data it actually loaded and refuses one that is missing, for example `game.era: ERA_ENLIGHTENMENT is not in the game data`. It also checks every picked civilization: it must exist, be a playable major civilization the AI can play, and have a leader. The person's own seat may take a civilization the AI cannot play. A refused pick stops the session, for example `game.civilizations[1]: CIVILIZATION_RMOE is unknown`. It is never replaced by a random civilization.

### Decoder override checks

The four decoder fields are checked by the game instead. Before launch, Vox Deorum only requires the name and beam selection to be text and the width and temperature to be finite numbers. Setting any one of the four sends them to the game as written. The game checks them together while it is still paused at the start, and a bad value stops the session before the first turn with an error naming the field:

| Game block | Error includes |
| --- | --- |
| `"tacticalDecoder": "outcme"` | `tacticalDecoder unknown decoder 'outcme'` |
| `"tacticalCandidates": 8` alone | `tacticalDecoder is required` |
| `"tacticalDecoder": "greedy", "tacticalTemperature": 1` | `tacticalTemperature is unavailable for greedy` |
| `"tacticalDecoder": "outcome-beam", "tacticalCandidates": 2.5` | `tacticalCandidates must be a positive 32-bit unsigned integer` |
| `"tacticalBeamSelection": "quality"` alone | `tacticalDecoder is required` |
| `"tacticalDecoder": "outcome", "tacticalBeamSelection": "quality"` | `tacticalBeamSelection is only for outcome-beam` |
| `"tacticalDecoder": "outcome-beam", "tacticalBeamSelection": "diverse"` | `tacticalBeamSelection unknown mode 'diverse'` |

A launch override replaces the whole decoder choice, so it wins over the mod database rows, which win over the scorer manifest. For example, `"tacticalDecoder": "outcome-beam"` on a `quality` package plays `quality-diversity` unless the block also says `"tacticalBeamSelection": "quality"`.

vox-deorum-rl owns the decoder names, limits and defaults, described in its [decoder guide](../../../../../../vox-deorum-rl/docs/execution/policy/decoders.md#decoders). The gamecore builds with an installed copy of those rules, and Vox Deorum keeps no decoder list of its own.

A refused request saves none of the tactical settings. Only the VP64 gamecore accepts a decoder field. Update Vox Deorum and the gamecore together: a mismatched pair refuses the tactical settings and stops the session. A gamecore that cannot read `tacticalBeamSelection` stops it with `Update the Vox Deorum gamecore for tactical settings` before the game unpauses.

The run summary and recovery keep only the fields you wrote. The values actually in play, including defaults, are on the `Tactical scorer ready:` line in `TacticalInference.log`, for example `decoder=outcome temperature=1`.

### Seats

The player count is the highest `llmPlayers` seat plus one, rounded up to even, with at most 22 major civilizations (VP's `MAX_MAJOR_CIVS`). `game.civilizations` never adds seats, and a civilization does not need an `llmPlayers` entry, so built-in AI seats can have one too.

The automatic size follows the player count: 2 Duel, 4 Tiny, 6 Small, 8 Standard, 10 Large, 12 or more Huge. A size only suggests a player count, so any size accepts up to 22 players. For example, 14 players work on an automatic or explicit Huge map.

Civilizations stay on their seats when `randomizeSeating` rotates the strategists, so each strategist tries the same starts. If the strategist from config slot 1 rotates to seat 2, Rome stays at seat 1 for whoever plays it.

### Split AI bonuses and native search

On desktop, Observe and Human control give seat 0 its AI starting bonuses before autoplay begins. In Interactive mode the person plays seat 0, so that seat ignores both player overrides.

For new desktop and headless games, use the same eight difficulty names on a logical player. For example, give the policy player Immortal bonuses while both sides have Deity native search:

```json
{
  "game": { "difficulty": "Deity" },
  "llmPlayers": {
    "0": { "strategist": "none-strategist", "difficulty": "Immortal", "searchDifficulty": "Deity", "tacticalInference": true },
    "1": { "strategist": "none-strategist", "tacticalInference": false }
  }
}
```

Player `difficulty` changes AI bonuses from startup and AI decisions. It defaults to game difficulty. World rules, city-states and barbarians keep the game difficulty. Native combat and support, including fallback, use the first available value: player `searchDifficulty`, game `tacticalSearchDifficulty`, then the player's effective difficulty. Neither field selects a decoder or enables inference.

Both fields rotate with the player and survive automatic recovery. `difficulty` needs a new game. `searchDifficulty` also works in [loaded games](#tactical-search-in-games-vox-deorum-did-not-start). The summary lists the `difficulty` and `searchDifficulty` type keys the game was launched with next to each player's `configSlot` (null where unknown). Limits that a later `--load` changed are not in it. With `retention.rlRecording`, recordings store only world `gameHandicap`. Offline replay uses world AI bonuses and cannot reproduce the split from the recording alone.

### Tactical search in games Vox Deorum did not start

`game.tacticalSearchDifficulty` and player `searchDifficulty` also apply to a save loaded with `--load`, and to games the person starts, loads or restarts in Civ V. For example, a Prince save played with a setup that says `"tacticalSearchDifficulty": "Deity"` keeps its Prince bonuses and searches like Deity.

The game does not store these limits in the save. It forgets them when it unloads, so the session sends them each time a game is bound, after a crash, and when the person reloads the same save inside Civ V. A save played without Vox Deorum uses its own difficulty. The game takes the limits only while paused, so for a game that may already be running one script pauses it, sends them and puts the pause back.

When the session joins a Civ V that was already open, it also clears tactical overrides an earlier session left in the game. **Same as difficulty** therefore takes effect without reloading.

If the game refuses the limits, the session stops with the reason. A Civ V game the person opened stays open.

The gamecore's difficulties fall into three steps. Within a step only the number of completed positions grows, so the portal offers just the strongest of each:

| Difficulties | Branches and choices per unit | Completed positions | Offered |
| --- | --- | --- | --- |
| Settler, Chieftain, Warlord | 3 | 32, 64, 128 | Warlord |
| Prince, King, Emperor | 4 | 256, 384, 512 | Emperor |
| Immortal, Deity | 5 | 768, 1024 | Deity |

### Compare tactical search in one game

For a new desktop or headless VP64 game, [stage the scorer](../../../civ5-dll/building.md#optional-tactical-scorer) and use a current Release gamecore. Set `tacticalInference` on the players you want to rotate through the starts. Leave out `game.tacticalInference`: combining it with any player setting is an error.

```json
{
  "name": "tactical-comparison",
  "type": "strategist",
  "autoPlay": true,
  "llmPlayers": {
    "0": { "strategist": "none-strategist", "tacticalInference": true },
    "1": { "strategist": "none-strategist" }
  },
  "game": {
    "difficulty": "Prince",
    "tacticalSearchDifficulty": "Deity",
    "dllLogging": true,
    "tacticalDecoder": "outcome",
    "civilizations": { "0": "CIVILIZATION_ROME", "1": "CIVILIZATION_ZULU" }
  },
  "randomSeeds": { "map": 417, "sync": 912 },
  "randomizeSeating": true,
  "repetition": "auto"
}
```

Prince still sets bonuses and rules. Both sides use Deity limits for native combat and support searches. To keep a summary and detailed logs on headless, add `"retention": { "logs": true }`. Check for `settings.requested.tacticalSearchDifficulty` equal to `"HANDICAP_DEITY"` and `settings.requested.tacticalDecoder` equal to `"outcome"` in the summary and `decoder=outcome temperature=1` in the scorer ready line in `TacticalInference.log`.

At each step, `"outcome"` considers the most likely actions covering 90% of the adjusted probability and chooses the best predicted outcome. Add `"tacticalTemperature": 1.3` to let it consider more actions, or use a value below 1 to narrow the choice. It still picks deterministically and walks one plan.

To play an exported beam selection, enable tactical inference and omit all four decoder fields. Leave the mod decoder option unset too. To override the package instead, set `"tacticalDecoder": "outcome-beam", "tacticalCandidates": 8` in the game block, and add `"tacticalBeamSelection": "quality"` for a quality-only beam. Beam keeps up to eight promising partial plans at each step and compares completed plans separately. Width 1 follows outcome. The summary and checkpoint keep explicit settings; for either route, check `TacticalInference.log` for `decoder=outcome-beam candidates=8 temperature=1 batchAPI=1` and a [successful batch](../../../civ5-dll/building.md#optional-tactical-scorer).

A [quality winner](../../../../../../vox-deorum-rl/docs/clients/inference.md#exported-decoder) plays with `beamSelection=quality` when left alone. A launch override choosing `outcome-beam` uses `beamSelection=quality-diversity` unless it sets `tacticalBeamSelection`. A mod override always uses `quality-diversity`.

The two games keep Rome and the Zulu on the same starts. Each gets config slot 0 once. Everyone runs the operational loop. Only major AI players marked `true` try learned search. Players marked `false`, unmarked players and city-states use native search. With no player settings, the global rules below apply.

The retained summary's `settings.requested.tacticalInferencePlayers` lists actual player IDs, so expect `[0]` for Rome and `[1]` for the Zulu, in either order. Each `players[]` row in the same summary shows that player's `configSlot` and `tacticalInference`, so the rotation is visible in each game. Automatic checkpoint recovery keeps those IDs. A separate `--load` cannot use player settings because seating is unknown until the game starts. Each engagement can fall back to native search and retry on the next engagement.

### Defaults

| Field | Desktop, when unset | Headless, when unset |
| --- | --- | --- |
| `mapScript` | Civ V's saved selection | `Communitu_79a` |
| `mapSize` | From the player count | Same |
| `cityStates` | Civ V's choice for the size | The size's default: Duel 4, Tiny 8, Small 12, Standard 16, Large 20, Huge 24. A size from a mod uses its `DefaultMinorCivs`. |
| `difficulty`, `speed`, `victories` | Civ V's saved setup choice | Prince, Standard, all five |
| `era`, `climate`, `seaLevel` | Ancient, Temperate, Medium | Same |
| `civilizations` | Random. A config without a `game` block can also inherit Civ V's saved civilization (`LastCiv`) on an unseeded run, as before. | Random |

The desktop keeps Civ V's saved setup choices for unset fields, so the same config can differ between machines until it sets the field. Set every field a run depends on to get the same game on both hosts and on every machine.

The desktop sea level changed from Low to Medium with these settings. The old launch script wrote sea level `0` with the comment "Medium", but `0` is `SEALEVEL_LOW` in the game data, so desktop games ran on Low. Medium is what the script meant and what the headless host already used.

### How each host applies them

Both hosts receive one resolved list from `resolveGameSettings` (`src/game/game-settings.ts`) and look up named settings such as `HANDICAP_EMPEROR` in their game data. A retry before the first checkpoint uses the same list. `--load`, `--wait` and desktop crash recovery from a save skip new-game settings, except [the search limits](#tactical-search-in-games-vox-deorum-did-not-start).

Strategist applies tactics to the paused game before play and again on automatic recovery. Both hosts use the active game data's default for Vox Deorum Tactical Search on new games. Modes 1 and 2 and per-player choices enable the operational loop independently of that option. Mode 0 leaves the loop unchanged. A separate `--load` or `--wait` rejects per-player `difficulty` and `tacticalInference`. Close an existing game before requesting overrides. Win32 cannot score. VP64 uses native search when the scorer is unavailable.

Logging also works on launched loads. Desktop temporarily enables Civ logging and restores the user's preference. Open the newest folder under `Documents/My Games/Sid Meier's Civilization 5/Logs/VP64/run` on desktop, or under `run_root` if set in `vpproxy.ini`. VP64 writes `Logs/TacticalInference.log` in the run directory and can lock it until shutdown. To read it after a successful headless game, enable log retention as shown above. Normal cleanup removes the temporary run folder. Recording is independent.

| Host | Route |
| --- | --- |
| Desktop | The map script goes through `config.ini`. The generated `StartGame` Lua looks up each key in the activated game data after the mods load. It also [points the game at the registered map script](#desktop-map-script-paths). Difficulty (for player 0), speed, city-states, victories and civilizations go through the front-end `PreGame` calls, and size, era, climate and sea level go into the table the automation start reads. With a `game` block it sets a civilization or random for every seat. If a key or pick is refused, the Lua prints a marker for this launch to `Lua.log` and does not start the game. The host watches for the marker when civilizations are picked, then stops the game and fails the session without a retry. If the game cannot be stopped, the session still fails at once, and its error gives the process ID of the game left open. |
| Headless | `prepareStandalone` reads the IDs from its copy of the game database, checks the picks before the server starts, and writes `map_script`, `world_size`, `city_states`, `handicap`, `speed`, `era`, `climate`, `sea_level`, `victories` and `slot<N>_civ` (only for picked seats) to `server.cfg`. A config without a `game` block writes the same values as before. |

The server sizes the world before it sets the picked civilizations, because sizing resets the seats. A Release server built before vd-1688 dropped the picks, and one built before vd-1736 keeps every victory on, so civilization picks and victory subsets need a server built from the current `civ5-dll`. A Linux export needs a fresh export to pick up these settings.

A new game in a later era starts past turn 0: the game sets its first turn from the era and speed. The session treats a game as fresh when no turn has been played since that start turn, which MCP sends with `GameSwitched`. This decides the autoplay start, the human seat's opening decision and whether a headless crash before the first checkpoint starts the game again.

### Desktop map script paths

Civ V finds a map script's default options (for example Continental Drift's map ratio and size) by the exact path it registered the script under. A mod's script is registered under its installed path, such as `…\MODS\(2) Vox Populi\Mapscripts/Continental_Drift.lua`, while a config usually names `Assets\Maps\Continental_Drift.lua`. That short path loads the script without its defaults.

Before a new desktop game starts, the `StartGame` Lua therefore looks up the configured `mapScript` among the registered scripts and selects the registered path:

1. The short path `Assets\Maps\<file>` picks an activated mod's script with that file name, even when the game registered an original under the same path. For example, `Assets\Maps\Highlands.lua` starts Vox Populi's Highlands.
2. Otherwise a registered path equal to the configured one wins, so `Assets\DLC\Expansion\Maps\Boreal.lua` starts the original. Case and slash direction are ignored.
3. Otherwise a script with the same file name is used, preferring one from an activated mod.
4. A path with no match, such as a `.Civ5Map` file, stays as written.

The headless server finds a script by its file name alone, and the scripts of Community Patch and Vox Populi come first. The short path therefore gives the same map on both hosts, unless another activated mod replaces it on the desktop. An absolute path to a file that exists is used as written there. A full path to an original that one of them replaces also gives the mod's version there.

Options already chosen for that script are kept. When a mod's script replaces a registered original, it starts with its own defaults. Without a `mapScript`, the saved selection stays untouched, including a map picked by hand on the setup screen, which already has the registered path.

### Recorded settings

Each game's MCP store records what it was asked for and what it got, in the `GameMetadata` table of the game's database (also in the archive):

| Key | Holds |
| --- | --- |
| `requestedGameSettings` | JSON of the resolved list and the host, for a game this session launched as a new game. The write names that game, so MCP refuses it if it already serves another one. A loaded save keeps the record of the run that started it. A game started from inside Civ V, attached to, or loaded has none. |
| `observedGameSetup` | JSON written once per game when it is first bound: `turn` (when it was read), `startTurn` (the game's first turn), `climate`, `seaLevel`, the number of alive city-states, and each major seat's civilization, including random draws. It is saved only when the live game carries the store's game ID. When `turn` is past `startTurn`, such as a save first seen later, the city-state count is from that turn, not the start. |
| `gameSpeed`, `mapType`, `mapSize`, `difficulty`, `startEra`, `victoryTypes` | The settings as the game reports them, refreshed by `get-game-settings`. |

Players cannot read `requestedGameSettings` or `observedGameSetup` through `get-metadata`, since both list every seat's civilization.

## Headless self-play

Use `--headless` on Windows to run autoplay without rendering or live newspaper publishing. Leave out `--wait`, human seats and visual production. Each launch has private services and saves, so desktop Civ V can stay open. Run [Windows checks](../../../testing.md#isolated-windows-headless-checks) in a separate checkout. To run the same command on Linux or WSL2, export a folder with `npm run package:linux` and follow [Headless play on Linux and WSL](../../../distribution/linux.md).

#### Private Windows storage

The Windows owner creates private storage with `createInstance(install, headless)` in `game/instance.ts`. Apply its environment before loading configuration or logging. Pass the resulting environment, including `VD_INSTANCE_DIR` and the configured `VD_LEGACY_TELEMETRY`, to Bridge and MCP. Wrap child starts in `spawnWriter` so the next launch can check their PIDs.

Under `temp/instances/<id>`, look in `data` for knowledge, `telemetry` for seats, `tmp` for VP64 runs and each service's `logs` for diagnostics. Desktop Civ V keeps its own profile. Headless launches use `runs` for snapshots, `rl/<host>` for captures and `d` as Documents. Use a short installation path: the instance folder can take up to 108 characters.

For a private headless launch, `--load C:\Saves\game.Civ5Save` copies that file into the private single-player folder. Bare `--load` compares eligible saves in the real profile and inactive instances' autosave folders. It skips instances marked with `test-run`, which retain saves for diagnosis. Recovery uses the copy or a completed numbered slot from this host. MCP checks the verified host prefix when archiving, even between games in one batch.

After verifying the campaign, MCP reuses local knowledge or imports the newest inactive unfinished copy and its seat databases. On first migration it checks `mcp-server/data` and the configured telemetry directory. The portal lists older seats under their instance names or `@legacy`. For example, after Q leaves desktop Civ V running, reopening the same campaign carries its events and seat notes into a new folder.

Call `finishInstance(root)` only after writers stop. On startup, `reclaimInstances(install)` skips uncertain owners or children. Report the returned folders for recovery. Cleanup keeps saves, databases, captures, failed publications and diagnostics.

On Windows, build and prepare the host before starting a game:

1. Build the [Release server](../../../civ5-dll/building.md) with `.\build_vd.cmd --release` from `civ5-dll`. The host expects `temp\vp64\release\bin\VP64Server.exe` and its DLLs under the repository root. Use ASCII paths for the build, temporary folder and saves because VP64 reads paths through the Windows code page.
2. Check `%LOCALAPPDATA%\Vox Populi 64-bit patch\installer-folders.txt`. The host reads the installed game from `gamedir` and the Civ V user folder from `mygames`.
3. Enable Community Patch, Vox Populi and Vox Deorum in Civ V's Mods menu once, then exit. The launch reads this selection but does not need desktop Civ V to load the mods again after they change. To choose the mods without Civ V, set `VD_GAMEDATA_MODS` instead (see [Choosing the mods](#choosing-the-mods)).
4. If `vox-agents\configs\self-play.json` is absent, create `vox-agents\configs\` if needed and copy `scripts\linux\self-play.json` there. The Windows console resolves a relative `--config` filename under `vox-agents\configs\`, while a checkout keeps the starter under `scripts\linux\`; the portable Linux export places the copy at `vox-agents/configs/self-play.json`. Preserve any local overrides in an existing config. The starter assigns seat 7 to `none-strategist`, sets `autoPlay` to `true` and `repetition` to `1000`, and has no [game settings](#game-settings), so it runs the built-in AI with eight civilizations on the [headless defaults](#defaults).

From the repository root, check two games before running the configured batch of 1,000. The Windows headless launcher chooses a private game ID and TCP port for each run, replacing `gamepipe_ID` and `gamepipe_TCP_PORT`.

```cmd
scripts\vox-deorum.cmd strategist --config self-play.json --headless --repetition 2
```

The host writes seeds and game settings to its own `server.cfg` and releases the pause after verifying game identity and initializing seats. At victory, check `mcp-server\archive\self-play` for a `.Civ5Save` and a `.db` with the first game's ID. Check that the server exits and the next game starts automatically with a different ID. Verify RL recordings separately. To use the full repetition count, omit `--repetition 2`.

A Windows headless run keeps the installer-selected folders as read-only game data inputs. Its writable user folder instead lives under `<instance>/d/My Games/Sid Meier's Civilization 5`. The host and MCP both read its private saves there. Each native launch uses its own directory under `<instance>/tmp`. The game TCP port, instance, pause mutex and event pipe stay fixed across recovery; the same game data snapshot and save prefix are reused.

On Linux, `StandaloneHost` runs the server through `wine` in the folder's own prefix and takes its game data from the shipped build, as [Game data](#game-data) describes. Each game has one prefix stop (`wineserver -k`, then `wineserver -w`) shared by the watchdog kill, close request and wrapper exit. In [standalone-host.ts](../../../../../vox-agents/src/game/standalone-host.ts), `claimGameSlot` holds a process-wide slot from before preparation until that stop finishes, so no other host or repetition starts a game in between, and `stopWineGame` runs the stop once. If the stop cannot be confirmed, the host keeps the run folder, refuses further starts and reports the exit with an error, and the session fails instead of recovering. It only starts under `scripts/vox-deorum.sh`, which holds the folder's launcher lock and first stops any services a crashed launcher left running.

### Game data

Headless games, new or loaded with `--load`, use gameplay and localization databases from the [game data builder](../../../../../vox-agents/src/gamedata/) in `vox-agents/src/gamedata/` and [store](../../../../../vox-agents/src/gamedata/store.ts) in `store.ts`, instead of desktop Civ V's cache. The builder loads the game's and enabled mods' database files, then runs the Release server once in database-only mode (`--build-database`) to finish them and record map scripts. It scans Community Patch and Vox Populi map entry points with the same Lua overlay as gameplay. Use `Assets/Maps/<filename>.lua` for these maps so the DLL can find their option defaults by path.

A **build** is one finished set in `temp\gamedata`; each game gets its own **snapshot** of a build in `temp\runs\VD-<host UUID>` (`temp/runs/VD-<host UUID>` on Linux), and each launch copies it into its own **run folder**. On Windows the host builds or reuses one as follows:

1. Under the store lock `temp\gamedata\lock.db`, it reads the inputs: game files, the mods enabled in Civ V's Mods menu or listed in [`VD_GAMEDATA_MODS`](#choosing-the-mods), installed mod files, user `Text` files and the Release server. With several versions of an enabled mod installed, it uses the activated version, or the newest installed when that is missing, recording the choice in `build.log`. A listed mod always uses its newest installed version.
2. It looks in `temp\gamedata\<fingerprint>`, the folder named by the input fingerprint, for a complete build: its `manifest.json` names that fingerprint, both databases carry Vox Deorum's markers and `build.log` exists. A matching build is reused, logging `Game data: up to date`; otherwise it logs `Game data: building for ...`, builds in a temporary `build-*` folder, checks both databases and renames it to the fingerprint. Windows writes `temp\gamedata\current.json` after each success without reading it; the Linux export ships it. Games that start together wait for the first build and reuse it, and a launch also waits while a Linux export holds the lock; a waiting launch logs `Game data: waiting for another launch to finish with the game data store`.
3. Before releasing the lock, it copies `Civ5DebugDatabase.db`, `Localization-Merged.db` and `manifest.json` into the snapshot and removes every other store folder, including failed `build-*` folders; a folder it cannot remove stays, with the warning `Game data: cannot remove the obsolete build <folder>`. The Linux export (`npm run package:linux`) shares this store, so it also waits for the lock and prunes.

A successful build logs `Game data: built in <seconds> s, <n> database file errors (log: <path>)`. The builder records and counts each failed SQL or XML file in `build.log` and goes on, so read it after changing database files even if the game starts. Checks after loading still stop the build, for example when a failed Vox Deorum database file leaves Vox Deorum's markers out of the databases.

On Linux the host never builds. It checks the shipped build in `temp/gamedata/<fingerprint>/`, named by `temp/gamedata/current.json`: the pointer, the build's four files, its save list and Vox Deorum's markers. It then copies both databases, `manifest.json` and the exported `game` folder into its snapshot once per host. A missing or inconsistent shipped build stops the launch and says to export the folder again on Windows.

The snapshot serves the whole game on both platforms. Before the first launch, Windows stages the base game assets and selected Community Patch, Vox Populi and Vox Deorum scripts in the snapshot, checking their bytes against the manifest. Each launch copies the snapshot's databases and `game` folder into its run folder. A new game writes the build's save list (only enabled mods whose `.modinfo` sets `AffectsSavedGames` to 1) into its save header; other mods are neither written nor compared. Updating or replacing a mod mid-game leaves a recovered game's rules, text and Lua scripts unchanged. The next Windows game picks up the change; a Linux game uses it only after you export again on Windows and copy the new folder over (see [Linux updates](../../../distribution/linux.md#7-archives-recordings-shutdown-and-updates)). If the snapshot disappears, recovery stops instead of switching to newer data. At game end the host deletes the snapshot without waiting for MCP, retrying while Windows reports files in use; on failure it logs `Cannot remove the game data snapshot <folder>; delete it when no game is running` and leaves the folder. After a hard crash, delete leftover `temp\runs\VD-*` folders while no game runs.

MCP reads each game's rules and text from that game's snapshot, never from the store or the desktop cache (see [Headless game data snapshots](../../../mcp-server/database/overview.md#headless-game-data-snapshots)).

A loaded game keeps its save header's mod list; its rules come from the build. Before each load, including recovery checkpoints, the host compares the save's mod IDs and versions with the build's save list; a mismatch refuses the load with a `Game data:` line naming mods only in the save and only installed. On Windows the line's fix follows how the game's snapshot chose its mods, even if `VD_GAMEDATA_MODS` has changed since:

- **Mods menu build:** enable the save's mod versions in Civ V's Mods menu, then exit, or start a new game.
- **`VD_GAMEDATA_MODS` build:** list the save's mods in `VD_GAMEDATA_MODS` and make the versions the save lists the highest installed in `MODS`, or unset the setting, enable those versions in the Mods menu and exit Civ V. Then launch again, or start a new game. For example, if the save lists CP v2 while v3 is also installed, the list keeps choosing v3 until you remove it from `MODS`.

On Linux, export again on Windows with those versions, then copy the folder over, or start a new game. Recovery checkpoints keep the continuing game's list, so they pass.

If game data cannot be built, the launch prints one `Game data:` line naming the cause and stops without retrying other games. Causes include a required mod missing from the Mods menu selection, a refused [`VD_GAMEDATA_MODS`](#choosing-the-mods) list or a declared file missing from a listed mod, a Release server missing or built before database-only builds, and a server failure. If a build lacks Vox Deorum's data, the `Game data:` line names its `build.log`, which lists any database file errors. A failed build's `temp\gamedata\build-*` folder holds `build.log` and, after a server failure, the `native-*` folder with the `server.log` that the failure line names; it stays until the next headless launch or Linux export whose game data succeeds, so copy it elsewhere first to keep its logs. A game's missing or damaged snapshot stops launch or recovery with an error naming the snapshot instead of desktop Civ V.

After a change to the builder or to VP or VD's database files, compare a fresh build with desktop Civ V's cache using `npm run gamedata -w vox-agents -- --compare`, as described in [Game data comparison](../../../testing.md#game-data-comparison). Headless play does not need this check.

#### Game options in the portal

The setup editor offers only what the player's own game has. `src/game/game-options.ts` reads civilizations, maps, sizes, difficulties and the other lists, with their English names, as soon as the portal starts:

1. It reads `Civ5DebugDatabase.db` and `Localization-Merged.db` in Civ V's `cache` folder. A cache without Vox Deorum's data, left by a game without the mods, is not used.
2. Without a usable cache on Windows, a worker thread builds the same databases with the steps above. It uses the checkout's `temp\vp64\release\bin`, or the `VP64` folder inside the installed Community Patch. It builds the mods in `VD_GAMEDATA_MODS`, or the four mods Vox Deorum needs when that is unset.
3. When neither works, the reason is logged and kept for the editor. The portal keeps running, and the next start tries again.

This build has its own store in `temp\gamedata-options`, because a store keeps only its newest build and headless games may use other mods. Vox Deorum checks the cache again whenever the editor asks for the options, so opening Civ V with the mods once is enough after a failed build. Shutdown stops a build in progress.

#### Choosing the mods

By default a build uses the mods enabled in Civ V's Mods menu, which Civ V records in `cache/Civ5ModsDatabase.db` in the Civ V user folder and rewrites whenever it runs. Automated work that must not depend on the desktop session, such as an image refresh, can name the mods itself in `VD_GAMEDATA_MODS`. With the setting present, a build takes exactly those mods from the installed `MODS` folder and never opens the activation database, so Civ V can be closed, open or set to other mods. Unset or empty means the Mods menu, as before.

The value is the mods' manifest IDs (the `id` attribute in each `.modinfo`), separated by commas. IDs compare without regard to case, and spaces around an ID are ignored. Vox Deorum depends on VP - EUI Compatibility Files, so the working list for Community Patch, Vox Populi and Vox Deorum names four mods:

| Position | Mod | ID |
| --- | --- | --- |
| 1 | (1) Community Patch | `d1b6328c-ff44-4b0d-aad7-c657f83610cd` |
| 2 | (2) Vox Populi | `8411a7a8-dad3-4622-a18e-fcc18324c799` |
| 3 | (3a) VP - EUI Compatibility Files | `24923240-e4fb-4bf6-8f0e-6e5b6cf4d3c2` |
| 4 | (5) Vox Deorum | `04c67ca5-d408-4b9e-be1b-bbc00e67fd8e` |

Set it in the shell or in the subprocess environment of the command that builds game data, and keep the same value for the fingerprint and the export. `vox-agents/.env` does not reach the fingerprint command or the export. From PowerShell at the checkout root:

```powershell
$env:VD_GAMEDATA_MODS = 'd1b6328c-ff44-4b0d-aad7-c657f83610cd,8411a7a8-dad3-4622-a18e-fcc18324c799,24923240-e4fb-4bf6-8f0e-6e5b6cf4d3c2,04c67ca5-d408-4b9e-be1b-bbc00e67fd8e'
npm run --silent gamedata -w vox-agents -- --fingerprint
npm run package:linux
```

From Python, pass `",".join(ids)` as `VD_GAMEDATA_MODS` in the environment of both commands.

To add an optional mod, append its ID. For example, append `,3645dbca-bdfb-4d86-bdc5-46cb5a426cc2` for `(4a) Squads for VP`, whose manifest depends on Community Patch and references Vox Populi. The list selects game data only. Headless games stage Lua scripts only from Community Patch, Vox Populi and Vox Deorum, so Squads adds its database changes but no headless UI.

| Case | With `VD_GAMEDATA_MODS` |
| --- | --- |
| Version | The highest installed version of each ID. There is no version pin: to build with an older version, remove the newer copy from `MODS`. Two copies of that version use the first in folder order, noted in `build.log`. |
| Load order | The list takes the place of the Mods menu order. A mod still loads after the listed mods it depends on or references, as Civ V would load them. |
| Missing dependency | Refused, naming the mod to add. A reference to an unlisted mod is allowed, since a reference only orders mods that are both present. |
| Missing required mod | Refused unless the list names Community Patch, Vox Populi and Vox Deorum. |
| Malformed list | An empty entry, a repeated ID or an entry that matches no installed mod is refused with the entry's position and the expected form. |
| Declared files | Every file a listed mod's `.modinfo` declares under `<Files>` must be installed; a missing one stops the build with its path and `Reinstall the mod`. With VP - EUI Compatibility Files listed, files under the top-level `LUA/` folders of Community Patch and Vox Populi may be absent, because the EUI installer leaves those folders out. Files present there are still read, and database action files are always required. A Mods menu build keeps building from the declared files that are present. |

The setting belongs to game data resolution, so every build in a process that has it set follows it: `--fingerprint`, `--compare`, `npm run package:linux`, Windows headless games and the portal's [game options](#game-options-in-the-portal). Desktop Civ V games are not affected, since Civ V keeps using its own Mods menu.

A build from the list records it in its fingerprint and `manifest.json`, so it never shares a fingerprint with a Mods menu build, even for the same mods. Changing the list, its order, the installed version of a listed mod or any byte of a listed mod's files gives a new fingerprint. The store keeps one build, so a checkout that alternates between the two modes builds again on each switch, which added 42 seconds per build in the December 2026 verification on the [testing page](../../../testing.md#real-tier-tests-with-a-private-headless-game).

### Resume a headless game

```cmd
scripts\vox-deorum.cmd strategist --config self-play.json --headless --load --repetition 1
```

`--load` picks the newest nonempty save recursively under `ModdedSaves\single`, including `auto\`, by modification time. On ordinary Windows launches this includes desktop saves. Windows launches also consider inactive instance checkpoints. For [isolated checks](../../../distribution/setup.md#isolated-windows-headless-checks), pass an explicit path to copy just that save privately. It skips victory files and numbered slots with a matching victory copy.

Automatic [crash recovery](#crash-recovery) uses only the newest completed numbered slot with this session's prefix in `single\auto`, falling back to the original load file if needed. The session checks the game ID again before resuming. Each recovery uses one attempt; each newly delivered turn reduces the used count by 0.5 down to zero, and when a crash finds three or more attempts already used the session stops. A fresh game retries with the same seeds and a new game ID when it is interrupted with at most one turn played since the game's start turn, which can be later than zero, and no checkpoint exists. A restart can fail earlier, for example with an unconfirmed stop or a launch error. After an unexpected exit the console names any kept server logs or diagnostics.

Each game's save prefix keeps up to five rotating numbered slots and a separate victory save. Rotation leaves other games' saves intact, so allow space for six saves per game in addition to the archive. [`retention`](#keep-selected-files-per-game) removes them once a game is published.

### Keep selected files per game

For large batches, add an optional `retention` section to a headless autoplay config to keep one small summary and only the files each game needs. For example, add this fragment to `self-play.json` to keep each game's summary, final save and RL recording:

```json
"retention": {
  "rlRecording": true
}
```

Only `--headless` autoplay accepts `retention`, on Windows and Linux, for new games and `--load`. A desktop start, including Start in the portal, refuses such a config and asks you to run with `--headless` or remove the section, since desktop Civ V shares its saves with the player. Unnamed games without `retention` use the ordinary archive path.

`"retention": {}` uses the defaults. Each option works on its own:

| Option | Default | When set |
| --- | --- | --- |
| `gameDatabase` | `false` | `true` publishes the archived MCP game database, `<gameID>_<time>.db`. |
| `seatTelemetry` | `false` | `true` publishes each seat's telemetry database, `<gameID>-player-<N>.db`. |
| `rlRecording` | `false` | `true` turns RL capture on for every launch of the game and publishes `<gameID>.zip`, beside the game's other files or into a Linux worker's [recordings folder](../../../distribution/linux.md#publish-recordings-to-their-own-folder). Omitting the field or the entire section leaves capture off. Environment settings cannot enable it. |
| `saves` | `"final"` | `"final"` publishes the victory save, `<gameID>_<time>.Civ5Save`. With `--load` that is the new victory save, never the loaded file. `"none"` publishes no save. |
| `logs` | `false` | `true` publishes the game server's run folders under `<gameID>-logs/<run folder>/`, excluding copied assets and caches. `"dll"` also enables detailed DLL logs on every launch, including `Logs/TacticalInference.log` when inference runs and tactical logs for both sides. This can produce many files. Service logs stay in their usual folders. |

**What a published game leaves.** At victory MCP archives the game into a private `<gameID>-archive-<id>/` folder beside its working database (`mcp-server/data/` by default), and reports what it copied ([MCP archive details](../../../mcp-server/knowledge/events.md#headless-autoplay-with-retention)). The session waits until every seat has closed and refreshed its telemetry copy and the server has exited, including the Wine prefix stop on Linux. It then copies the requested files into `mcp-server/archive/<config name>/` and writes `<gameID>.json` there last. After publication it deletes the private archive folder, the game's run folders and the game's numbered and victory saves, including a `.Civ5Save.tmp` left when a save slot was locked. It never deletes another game's saves or the save `--load` started from. MCP and the seats have already deleted their working databases after refreshing the archive copies, the same cleanup they do without `retention`.

**The summary.** `<gameID>.json` holds only what the game already recorded, never the raw config, environment, model options or prompts:

| Field | Holds |
| --- | --- |
| `gameID`, `config`, `retention` | The game, the config name and the options in effect. |
| `build` | `version` and `commit` of Vox Deorum (a Linux export carries the commit in `version.json`), `vp` and `vpDll` as MCP recorded them, and SHA-256 prefixes of the standalone server (`server`) and its gamecore DLL (`gamecore`). Each hash is cached by file path, size and modification time across games and is null when the file cannot be read; `version`, `commit`, `vp` and `vpDll` are null when not recorded. |
| `settings` | Only selected fields: `requested` (new-game metadata fields including `host`, map and civilization settings, `difficulty`, `speed`, `era`, `victories`, `tacticalInferencePlayers`, decoder and tuning, search difficulty and `dllLogging`, but not the global `tacticalInference`), `observed` (turn, start turn, climate, sea level, city-state count and civilizations) and `reported` (game speed, map type and size, difficulty, era, max turns and victory types). `requested` keeps the record of the run that started a loaded save and is null when absent; see [Recorded settings](#recorded-settings). |
| `seeds` | `map` and `sync`, the seeds the game used, or null when not recorded. |
| `outcome` | The winner's player ID and the numeric victory type. |
| `turns` | `start`, `final` and `played`. |
| `players` | One entry per major civilization. Identity: `id` (physical player ID), `configSlot` (logical `llmPlayers` slot assigned by seating, including `none-strategist` seats, or null without a configured seat such as the built-in AI), `civilization` and `leader`. Settings: `strategist` and `model` (strategist default with seat overrides and reasoning effort, such as `openai/gpt-5@medium`; null for the built-in AI, and `none-strategist` seats have no model), and `tacticalInference` (the configured learned search choice: `true` for global modes 1 and 2 or selected players, `false` for mode 0 or unselected players, and null when the game data default applies). Results: `lastTurn` (before the final turn for an eliminated player), `score`, `era`, `cities`, `population` (each null without a latest summary row), and `usage` (per model `inputTokens`, `cachedInputTokens`, `reasoningTokens` and `outputTokens` summed over the seat's model steps and evaluations; empty for the built-in AI; no cost because no provider records it). |
| `performance` | `elapsedSeconds`, rounded seconds from session creation to victory including crash recovery, and `timedTurns` and `secondsPerTurn` from the server's `turn-times.tsv`. Rows with a fourth-column flag, such as the idle row, are excluded, a replayed turn keeps its latest timing, and `timedTurns` counts distinct timed turns while `secondsPerTurn` averages them to three decimals and is null when none are timed. |

**When a game counts.** An unnamed retained game is complete only once its summary is written last. The session's success, the "completed successfully" log line and the [seating cell](#repeating-games) wait for it. If MCP reports an incomplete archive, a configured seat was not running or did not finish its telemetry snapshot, a target file already exists in the archive folder or a copy fails, the game fails: files copied so far are removed, an existing file is never replaced, no summary is written, and the seating cell is released for a retry under the usual limits. A released place does not guarantee another game: the loop starts one only if repetitions remain, no stop was requested and a place is available; exhausted crash recovery stops an unnamed run.

Whatever the options say, a failed game keeps the local files it produced: whichever run folders with server logs and `turn-times.tsv`, numbered and victory saves, and private archive folder exist. The console names those paths. A failure before victory may still resume with `--load` if ordinary selection picks one of its numbered saves; after victory ordinary `--load` skips the victory save and numbered slots with matching victory copies, so a failed game after victory cannot promise resume. Publication success stays successful if later local cleanup fails; it logs a warning instead. See [Named headless workers](#named-headless-workers) for how shared runs record completion.

### Named headless workers

For a fresh headless autoplay run, the launcher can set `VD_AUTOPLAY_DIR` to a shared experiment directory, such as `/results/hard-ai`. The JSON config's `name` still selects the archive group. A worker claims games from the experiment's `seating.json` until no place is free; the numeric repetition count or `auto` applies to the whole experiment. It renews each claim once a minute, including during recovery and shutdown, and logs shared progress when it enters and leaves the loop. [Container batches](../../../distribution/linux.md#container-batches) covers submitting these workers.

The worker keeps its working files private and uses the complete private archive and final seat checks above for every game. With `retention`, it publishes the selected files and summary; without that section, it publishes the game database, final seat snapshots and victory save, with no summary or recording. For experiment `hard-ai` and config name `self-play`, games share `/results/hard-ai/mcp-server/archive/self-play/`. Each filename starts with the game ID. Set `VD_AUTOPLAY_FLAT=1` to put the files beside `seating.json` when the experiment directory already identifies the matchup.

The Linux container launcher's [`--recordings DIR`](../../../distribution/linux.md#publish-recordings-to-their-own-folder) sets `VD_RECORDINGS_DIR` for its workers. The recording then goes straight into that folder, not through `staging/` or the archive, and is installed before the files below move. A game whose recording cannot be published fails, and the run exits with a failure status.

Publication copies the file selection to a temporary folder under the experiment's `staging/` directory. The seating manager checks ownership of the claim and attached game ID under the shared lock, then moves the files into the archive. It moves the summary last, or the game database when there is no summary. This last file (`gameFile` in `seating.json`) proves completion if the worker stops before recording success. An interruption before that file arrives can leave partial files in the archive. They do not count. A retry starts a fresh game with its own ID.

A failed attempt releases its claim and keeps its local files for inspection. Named container workers discard their private scratch on exit. After the host has safely stopped, the worker can take another claim even when live crash recovery was exhausted; fatal validation or a host that cannot be confirmed stopped ends the worker.

## Crash recovery

`VoxCivilization` checks the desktop Civ V process ID every three seconds. It reports an exit after three consecutive checks fail to find the process. A successful check resets the count. The standalone host listens for its child process to exit directly. On Windows it allows up to 60 seconds for a graceful shutdown, then requests termination and waits up to five more seconds for confirmation. Without confirmation the game remains unpublished.

The deadline and the relaunch below apply only when there was no [notice that the player left the game](#when-the-player-leaves-the-game).

When the DLL disconnects, the session gives the game three minutes (`reconnectTimeoutMs`) to come back. Only `DLLConnected` ends the deadline. A bridge reconnect or `GameSwitched` alone does not, since MCP still has setup to finish. A newer disconnect replaces the deadline, and a process exit or shutdown cancels it.

If the game is still not ready when the deadline ends, the session kills it. The process-exit handler then relaunches it, with up to three attempts, and play resumes where the strategists left off. A relaunch that loads the same game keeps the existing `VoxPlayer`s: each one treats a repeated turn as a reload and restarts its timeline from there. Players are only recreated when `GameSwitched` reports a different game ID. The relaunch loads the latest save, except in wait mode (`--wait`), where Civ V starts and the user loads the game manually.

The latest save on disk can belong to another game. The relaunch therefore goes on only with the game that crashed, or with a game without Vox Deorum's records that has the same seeds and is as old as its first autosave: the same start turn, and at most one turn later. That autosave can predate the game's ID. Any other game stops the session and keeps its own records. The relaunched Civ V is closed, unless the player had already opened it. In wait mode the player loads the game, so any game is followed.

A relaunch must also reproduce the claim's fixed seeds. If they differ, the session stops with the seed verification error, as it does on first launch.

A crash or lost connection can also cut off a switch to a new game, before its seats are playing. The switch then runs again once the game is back, with the seed policy decided when the game first arrived. The notice of a crash can come after the call it broke, so the session waits up to 12 seconds (`interruptionNoticeMs`) for one. Any other failure during a switch ends the session, except that a failed script to start play is only logged.

Until play is confirmed, the session holds turn events instead of passing them to the seats: after a process exit it waits for `DLLConnected`, and during a switch to a different game it waits until the seeds are verified and the new seats have started. It then delivers the latest held turn for each seat. For a different game, play resumes only from the game switch after that check, so `DLLConnected` or a turn arriving earlier does not restart autoplay.

If the MCP transport itself drops, the session cancels every seat's work at once, including calls that would retry a game action such as `set-research`. The seats keep their timeline. When the transport reconnects, the session asks `get-report-context` for the current timeline. If it is the same verified timeline, play carries on and later notices from it are accepted. Otherwise the session waits for the new connection's own DLL notices. In both cases, a hold left by a cancelled turn is released only after the connection is verified, after any held turn is delivered.

Each turn notice retains its completion event ID, `Timeline` and `Steered` fields. The session rejects notices from retired connections. Active seats refresh their latest own completion through `get-decision-reports` and require its returned identity to match the notice; passive seats acknowledge notices without report calls. See [Player loop](player-loop.md#one-run-per-turn).

### When the player leaves the game

A closed connection looks the same after a crash and after a player's choice, so VD's mod [reports the choice](../../../civ5-mod/lua-hooks.md#the-leave-notice). MCP passes it on as `PlayerLeftGame` with the reason `menu`, `load` or `quit`. The session keeps the newest reason, and its status shows it as `playerLeft`. Headless games ignore the notice.

| After the notice | The session |
| --- | --- |
| The DLL disconnects | Starts no deadline. The player can stay at the main menu for as long as they like. |
| The next game connects (`GameSwitched` or `DLLConnected`) | Goes on with that game as usual. |
| After `load`, a later turn arrives from the same game | Forgets the notice, since the save failed to load. |
| Civ V closes, for whatever reason | Ends without an error and does not open Civ V again. A run of several games ends too. The unfinished game counts like one stopped from the portal. |
| VD's own services restart | Does not wait for the old game or check it. A notice that arrives during such a check ends it. |

- **Late turns.** `PlayerLeftGame` skips MCP's event queue, so turns played before it can arrive later. Only a turn with a higher event ID, from a connection that has not ended, shows that a load failed. After `menu` and `quit` no turn counts, because a computer player can still finish one before the game unloads. The notice names the connection it ended (`Timeline`).
- **Turns from an unknown connection.** When VD's services or their connections restart meanwhile, a turn can be the first sign of the next game. The session holds it and asks `get-report-context` which game is live. The same game goes on at once, and another game's `GameSwitched` releases the turn.
- **Quitting after a win.** MCP sends `PlayerVictory` only after its archive attempt, at least 15 seconds after the win. If Civ V closes first, the session waits up to 30 seconds (`victoryNoticeMs`) for it, so the game still counts as won.
- **Crashes at the menu.** If Civ V crashes while the player loads the next game from the main menu, the session ends as well, and the player opens Civ V again.

## New game inside Civ V

When the player restarts or starts a new game from inside Civ V, the session follows it: it stops the old seats, binds the new game ID, starts fresh seats and logs the switch. A restart inside a game sends no leave notice, so its disconnect gets the same three-minute deadline.

The session counts a new game ID as the player's when the session is running and has already bound a game in the current Civ V process. The first bind after a process exit is crash recovery until the next `DLLConnected`.

The player's own launch settings are back in place by then, so a restarted game can roll different seeds:

| Seeds of the new game | Archive | Repeating games |
| --- | --- | --- |
| No fixed seeds, or all match | `experiment` is the config name, as usual. | Normal completion rules. |
| Different from the fixed seeds | The session logs a warning and records `seedMismatch`. It writes `experiment` as `none`, so MCP archives the game under `archive/none`. | The cell is released as incomplete, even on victory. |

### Leaving a game for the main menu

Civ V's main menu calls `Modding.ActivateDLC()` each time it is shown, which turns every mod off. A Civ V that Vox Deorum opened keeps its mods on instead, so the player can start or load the next game without the Mods menu. This covers **Quick start**, **Open Civ V** and a relaunch after a crash. A Civ V the player opened runs none of the launch scripts, so its mods still go off.

The launch templates share `vox-agents/scripts/KeepModsActive.lua` for this. While Vox Deorum's mod is active and still ticked in the Mods menu, it replaces that call with `PreGame.Reset()`, which clears the last game's setup, such as fixed civilizations. Civ V builds a new main menu after each game, so the script watches for new Lua contexts and passes each one on to the Community Patch, which listens the same way. Turning the mods off in the Mods menu still works.

Civ V ignores **Next** in the Mods menu while any mod is active. When the ticks changed, the script therefore turns the mods off first, so **Next** loads the new selection. For example, ticking `(4a) Squads for VP` between two games turns it on for the next one. Civ V remembers the ticks, and each later launch activates every ticked mod along with the ones Vox Deorum needs.

The script also adds the [portal row](../../../civ5-mod/ui.md#the-portal-row) to each of these main menus.

To check it in the game, open Civ V from Vox Deorum, leave a game for the main menu and look in `Lua.log` for `[VDProxy] skipped MainMenu reset`. After changing a mod and pressing **Next**, look for `[VDProxy] applying changed mods`. A line with `[VDProxy] failed` names the problem.

## Following the player's games

A game started from the portal follows what the player does in Civ V. This covers `wait` mode, which opens Civ V at its menu, and a game the player loads or starts from inside Civ V after a portal **Quick start**. The console has no saved setups to look up, so it keeps the config it was started with. A setup with rotating seats or several seed sets also keeps its own config, because its games belong to a schedule.

When a game is bound, the session picks its setup:

| Game | Setup |
| --- | --- |
| Played before with a saved setup | That setup, as it is saved now. Editing a setup changes every game that uses it. |
| New, or without a setup that still exists | The setup the session was launched with, such as three LLM leaders from turn 120 on. The game then remembers it. |

In `wait` mode the leaders are checked once the game's setup is known, so a missing model in the launched setup does not block a save with a working setup.

The game's `setup` metadata holds the setup's `id`. Games recorded by name, before setups had IDs, count as games without a setup. `experiment` holds the setup's name, which is the archive group.

**Switching.** `switchSetup` writes another setup's ID to the running game's metadata. It applies when another session binds the game, for example after **Apply now** on Play. Loading the same game again within a session does not apply it.

**Watched games.** The `autoPlay` metadata says whether the person only watched. A setup with `autoPlay` does not take over a game the person played, or a save without this record: the session stops with an error and leaves the game to them. This happens when the game's setup was changed to `autoPlay`, or when the person loads an old save while a watched game's session runs. A game with a recorded `seedMismatch` stays in `none` when it is loaded again with its setup.

**Seats.** The session asks the game which major players it has, then `seatSetup` (`src/strategist/seats/seat-setup.ts`) places the setup on them. A seat keeps the player recorded in `seatingMap` if the same setup recorded it (`seatingSetup`), then takes the player with its own number, then the first free player. Seats without a player are left out. For example, eight LLM leaders in a four-player game lead the three rivals. Computer players beyond the setup get a `none-strategist` seat, so each of them has a diplomat. While a person plays seat 0, a leader configured for that seat does not run. A config with an empty `llmPlayers` adds no seats, and leader screens then show **Chat is unavailable**.

**What applies.** The setup's leaders, files, prompts and production mode apply, and OBS starts if the setup needs it. So do its [tactical search limits](#tactical-search-in-games-vox-deorum-did-not-start). Its other new-game settings, seeds, per-player `difficulty` and learned tactics do not, since the game already has its own. The observer mod and skipped animations are fixed when Civ V launches.

**When a setup cannot run,** for example because its model is gone or its file is damaged, the session stops with an error that the portal shows. Civ V stays open, and the game keeps its setup.

**When the game's records change.** The session writes the setup, seating, seeds and archive group only after every seat is prepared. A game whose setup could not start keeps what it had.

**When the player opens another game during a switch,** or is leaving the game for the menu, the session drops the unfinished switch and goes on with the next game. Metadata writes, including the seats' own, name their game, so MCP refuses one that arrives late. Any other refused write of the game's setup or seating stops the session.

The portal's setups are the files in the configs directory (`src/strategist/session/setups.ts`). `.last-played.json` beside them holds the time each setup was last used by a game started from the portal. Renaming a setup moves its file, seating record and last-played time, and keeps its `id`. A file without an `id` gets one when it is saved, started or switched to. Deleting one also deletes its seating record. Neither is possible while the setup is being played. Saving a renamed setup is refused when the setup it came from no longer exists. A new setup that takes an old name has its own `id`, so earlier games do not get it.
