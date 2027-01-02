# civ5-dll: Overview

`civ5-dll` builds the Vox Deorum gamecore on [VP64](https://github.com/VoxPopuliTeam/VP64). In live play, the Civ V client loads a 32-bit proxy and the x64 server runs the rules, AI and connection service. The standalone server runs the gamecore without the client or proxy.

```mermaid
flowchart TB
    Bridge["Bridge Service<br/>sole pipe client"]
    subgraph Client["Civilization V (Win32)"]
        UI["UI Lua"]
        Proxy["VP64 proxy"]
        UI -->|"Game.ProcessConnectionMessages"| Proxy
    end
    subgraph Game["VP64Server.exe (x64)"]
        Core["Gamecore<br/>rules, players, built-in AI"]
        Service["Connection service<br/>CvConnectionService"]
        Queues["Message queues<br/>JSON in both directions"]
        PipeThread["Pipe thread<br/>blocking pipe I/O"]
        Core -->|"ProcessMessages at safe points"| Service
        Core -->|"ForwardGameEvent"| Service
        Service -->|"Lua, commands, pause"| Core
        Service <--> Queues
        Queues <--> PipeThread
    end
    Proxy <-->|"gamecore calls"| Core
    PipeThread <-->|"named pipe"| Bridge
```

| Piece | Job | Source |
| --- | --- | --- |
| Gamecore | Runs the rules, players, and built-in AI. | `CvGameCoreDLL_Expansion2` in the `civ5-dll` submodule |
| Connection service | Owns the channel and dispatches its messages. | `CvConnectionService.h` and `CvConnectionService.cpp` |
| Pipe thread | Moves JSON between the pipe and the message queues. | `NamedPipeServerThread` in `CvConnectionService.cpp` |
| Bridge Service | Connects as the pipe's sole client and re-exposes it as REST and SSE (Server-Sent Events). | [Bridge Service overview](../bridge-service/overview.md) |

Community Patch replaces the game's C++ logic with an open-source version compiled against the official Civ V SDK. The pages in this folder cover the Vox Deorum additions and the gamecore systems they touch. The upstream [GAMECORE_OVERVIEW.md](../../../civ5-dll/CvGameCoreDLL_Expansion2/GAMECORE_OVERVIEW.md) is the canonical tour of the inherited game.

## What Vox Deorum adds

The **connection service** is the heart of the modification: a singleton in `CvConnectionService.cpp` that exposes the game's state and event stream to the Bridge Service and accepts commands back. Through that channel, LLM-driven agents read the game, run Lua inside it, receive a live event feed, pause players for a decision, and influence decisions the built-in AI would otherwise make alone.

| Addition | What it does | Guide |
| --- | --- | --- |
| **Connection service** | Runs Lua and function calls in the game, returns answers, forwards the event stream, and paces the game. | [connection.md](connection.md), [lua.md](lua.md) |
| **Unit AI steering** | Five military tactical **flavors** (numeric preferences for AI decisions) steer unit choices. The operational loop (`VOX_TACTICAL_OPERATIONAL_LOOP`) schedules combat and movement for non-barbarian AI players while the Vox Deorum Tactical Search game option is ticked. | [unit-ai/overview.md](unit-ai/overview.md) |
| **RL capture** | Optional recording of game state and actions for reinforcement learning. | [building.md](building.md#rl-capture-and-header-compatibility) |
| **Gameplay deal entry points** | `Game.GetScratchDeal()` and `Game.GetCurrentDeals(playerID)` give gameplay Lua a clean native scratch deal and copied current-deal data without the UI deal surfaces. | [diplomacy.md](../diplomacy.md#gameplay-deal-entry-points) |
| **Owner reports** | `Player:GetMonopolyCounts(resourceID)` returns controlled copies, map copies and the one-copy target (`None`, `Strategic` or `Global`) for revealed eligible resources. `Player:HasCurrentConnectionCapital()` checks whether cached routes use the current capital. | [Knowledge collection](../mcp-server/knowledge/overview.md) |
| **Portal from the game's menus** | The Lua table `VoxDeorumPortal` tells the menus whether VD runs and opens its portal in the browser. | [ui.md](../civ5-mod/ui.md#the-portal-row) |

**Activation gate:** the channel is compiled into the gamecore but dormant until the gamecore option `IPC_CHANNEL` (`NewCustomModOptions.xml`, default 0) is on. The [(5) Vox Deorum mod](../civ5-mod/overview.md#what-the-mod-adds) sets it in `SQL/VoxDeorum_Options.sql`; without that option, `Setup` never runs and the channel stays closed.

## How it hooks into the game

The service rides the existing turn loop, with a background thread owning the pipe. The table lists each hook and its effect.

| Moment | Hook | What happens |
| --- | --- | --- |
| Game start | `CvGame::DoGameStarted` | When `IPC_CHANNEL` is on, calls `Setup`, which creates the service's dedicated Lua state for scripts and starts the pipe thread. |
| Turn loop | `CvGame::update`, `CvGame::doTurn` | Call `ProcessMessages` at the top of an update and between teams and major phases. |
| Player turn | `CvPlayer::doTurn`, `CvPlayer::doTurnPostDiplomacy` | Call `ProcessMessages` between blocks of per-player work. |
| AI unit work | `CvPlayerAI::AI_unitUpdate`, `CvMilitaryAI::UpdateOperations` | Call `ProcessMessages` after tactical, homeland, and military operation work. |
| Event forwarding | `CvConnectionService::ForwardGameEvent` | Calls `ProcessMessages` after handling a game event. |
| Game exit | `CvGame::uninit` | Calls `Shutdown`, which stops the thread and frees the Lua state. |
| Leaderhead scene | `Game.ProcessConnectionMessages` | Calls `ProcessMessagesFromUI` once per frame from the mod's diplomacy and deal screens. |

Commands are normally routed on the main game thread at **pump points**, the safe moments in the turn loop. Outgoing events are queued on that thread and written by the pipe thread. Touching game state only at these points avoids the desyncs and save corruption the gamecore is prone to.

One exception: the engine stops ticking `CvGame::update` while the **leaderhead scene** (the diplomacy screen where a leader speaks) is up, so the turn-loop pumps cannot run during a conversation. The UI drain takes over under a separate routing policy. `IsGameCoreOnlyMessageType` decides which messages must wait for a game-core pump. It claims no type today, so the UI drain admits every type; a handler that mutates game state still belongs on a game-core pump. [connection.md](connection.md#the-ui-thread-drain) covers both drains and the rule to follow when you add a message type.

## Save compatibility

VD and VP both write save version 1, which stores 11 AI override fields added by [VP PR #13850](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13850). Version 0 comes from VP builds without that change. On a version 0 load, the AI starts with no queued policy, first tenet or research, neutral custom flavors and zero scenario and tactical modifiers. Keep a copy of the original save if you plan to return to a VP build that only reads version 0.

Both DLLs need matching game data and the same major civilization limit. VP added the limit to the save header after 5.5.1 while still writing version 0. VD checks the tag whenever present.

For untagged version 0 saves from the stock VP 5.5 and 5.5.1 releases, VD uses the first minor civilization slot to recover the limit, as proposed in [VP PR #13851](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13851). The slots must form one block of majors followed by one block of minors, including closed slots. VD rejects unknown layouts and different limits, such as a 43-civilization save on the standard 22-civilization DLL.

Version 1 requires the tag. Early VD development saves used a different version 0 layout and remain unsupported.

## Where to start reading

1. **The channel:** `CvConnectionService.h` and `CvConnectionService.cpp`. Read them in this order: `Setup`, `NamedPipeServerThread`, `DrainIncomingMessages`, `RouteMessage`. Search for `CvConnectionService::GetInstance()` to find every pump and send site. [connection.md](connection.md) is the guided tour.
2. **The inherited gamecore:** [GAMECORE_OVERVIEW.md](../../../civ5-dll/CvGameCoreDLL_Expansion2/GAMECORE_OVERVIEW.md) covers the game, map, players, AI subsystems, database, and Lua interface.
3. **The unit AI and Vox Deorum's steering of it:** [unit-ai/overview.md](unit-ai/overview.md).
4. **Building and deploying:** [building.md](building.md).
5. **Contributing back upstream:** [upstream-contributions.md](upstream-contributions.md).
6. **Rules that differ from Vox Populi:** [vp-differences.md](vp-differences.md).
7. **Merging VP64 or VP32:** [upstream-pulls.md](upstream-pulls.md) for the procedure and [merge-ownership.md](merge-ownership.md) for whose version wins.
8. **Lua on desktop VP64:** [lua.md](lua.md).
