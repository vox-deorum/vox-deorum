# civ5-mod: in-game UI

Vox Deorum reuses Civilization V's built-in UI where it can. Its own contexts handle diplomacy, human decisions, and the newspaper. This page describes those surfaces and how they follow the player's seat.

## Built-in surfaces

- The replay log records strategic action summaries and rationales.
- The active-player top panel follows the player whose rationale arrived most recently. `VD_TopPanelAutoSwitchedPlayer` forwards that change to the capture pipeline. See [Lua hooks](lua-hooks.md).

## Custom contexts

- [Diplomacy panel](diplomacy-panel.md): the conversation transcript, its phase indicator, and the proposal cards for the current counterpart.
- [Deal screen](deal-screen.md): a wrapper around the VP EUI trade editor that adds promise terms, validation feedback, and the propose/counter/accept/reject actions.
- [Newspaper](../vox-agents/newspaper/reader/in-game.md#newspaper): the issue list and reader opened from EUI's Additional Information menu.
- [Portal row](#the-portal-row): the **VOX DEORUM** row in the Esc menu and the main menu.
- The human decision panel (`UI/HumanControl/VoxDeorumHumanPanel.lua` and `.xml`) appears only in human-control mode. It renders the choices provided by `present-decision`, submits through `Game.BroadcastEvent("HumanDecision", ...)`, and owns no game logic. Its companion `UI/HumanControl/VoxDeorumHumanTrigger` is the small widget that reopens it. See [how a human decision works](../vox-agents/agents/strategists/human-control.md#how-a-human-decision-works).

The human decision panel shows and hides its context directly instead of using `UIManager:QueuePopup`. A hidden queued context can sit at the front of the popup queue and silently block the Tech, Policy and Demographics popups. Do the same for any panel that stays loaded while hidden.

For how the diplomacy contexts fit into the wider agent round trip, see [diplomacy.md](../diplomacy.md).

## The portal row

**VOX DEORUM** in the Esc menu and the main menu opens the [portal](../vox-agents/ui.md) in the player's browser. `UI/Portal/VoxDeorumPortalMenu` builds the row into the menu's own button stack, so Civ V's menu files stay unchanged. It checks once a second whether a running VD controls the desktop game, and hides the row otherwise. A VD restarted while Civ V waits at its main menu takes control only when a game loads or the player starts one from Play, so the row is missing until then.

| Menu | Who loads the row | Place |
| --- | --- | --- |
| Esc menu of a game | The mod, as an addin | Between **VP64 OPTIONS** and **RETIRE**. The menu's other rows shrink from 40 to 35 pixels to make room, and grow back when the row hides. |
| Main menu | `vox-agents/scripts/KeepModsActive.lua`, since the main menu loads no addins | Below **DLC**. It appears only if VD opened Civ V. Otherwise the main menu turns the mods off, and the row with them. |

Civ V's Lua cannot open a browser, and the connection to the Bridge Service exists only inside a game. The row therefore calls `VoxDeorumPortal`, a global table from VD's build of the 64-bit patch (`civ5-dll/64bit/proxy/src/proxy_vd_portal.cpp`), which runs in the game's own process:

| Function | Result |
| --- | --- |
| `VoxDeorumPortal.IsRunning()` | Whether a VD that controls the desktop game is running. |
| `VoxDeorumPortal.Open()` | Asks VD for the portal's address and opens it. Only `http://127.0.0.1:<port>` is accepted. |

Both use the named pipe `vox-deorum-desktop-controller`, which VD serves while it controls the desktop game (`claimDesktop` in `vox-agents/src/agents/runtime/services.ts`). With the 64-bit patch off, the table does not exist and the row never appears.

If the row is missing or a click does nothing, look for `portal:` in `vpproxy.log` and for `[VDProxy] failed: portal row` in `Lua.log`. `scripts/tests/portal-menu.lua` runs the screen on simulated menus; see [Lua test scripts](../testing.md#lua-test-scripts).

## Seat resolution in human-strategist mode

Human-strategist mode runs the game under AI autoplay with the camera on an observer slot, pinned to the human's civ by `Game.SetObserverUIOverridePlayer`. Left alone, diplomacy UI reads `Game.GetActivePlayer()` as "us", and that slot owns no cities, is at war with nobody, and returns garbage from `GetApproachTowardsUsGuess`, so every leader renders neutral.

Two tiers resolve the seat:

- **Mod files** (`civ5-mod/UI/`) use `VoxDeorumSeat.EffectiveSeat()` and `VoxDeorumSeat.IsPureObserver()`.
- **Files in the `civ5-dll` submodule** also ship to plain VP and EUI users, so they cannot depend on the mod. They inline a file-local `GetUIActivePlayerID()` that checks `IsObserver()` plus `Game.GetObserverUIOverridePlayer()`, matching the idiom already used by EUI's `TopPanel.lua` and `CityBannerManager.lua`. Every divergence is marked `-- Vox Deorum:`.

**Civ identity follows the override; identity of other kinds does not.** Network identity (chat targets, the MP kick check, the turn-slice "local player" branch) and notification receivers stay on the real `Game.GetActivePlayer()`. The DLL files observer-mode notifications against the active player (`CvPlayer.cpp`) and the engine surfaces only that list, so a notice posted to the pinned civ would never be read.

The seat-aware surfaces are the EUI leader ribbon and its tooltips (`NotificationPanel.lua`), the mood and full civ tooltip (`EUI_tooltip_library.lua` and the separate global `GetMoodInfo` in `InfoTooltipInclude.lua`, which is what `DiploList` and `DiscussionDialog` call), the diplomacy corner's espionage and vassal state (`DiploCorner.lua`), `DiploList.lua`, and `LeaderHeadRoot.lua`'s mood line and war-score panel.

Native diplomacy stays **deliberately inert** for a human strategist, because those actions enact for `Game.GetActivePlayer()`, the observer. `LeaderHeadRoot`'s Discuss, Trade, Demand, and War buttons are disabled with `TXT_KEY_VD_ACTION_UNAVAILABLE_STRATEGIST_TT`, and the ribbon's ctrl+click war/peace path and `DiploList`'s war button are gated on the seat being the true active player. Converse remains the working path.

## Observer API

Observer addins listen for `LuaEvents.VoxDeorumPlayerInfo` and `LuaEvents.VoxDeorumAction`. They retain their own state and can use the event turn parameter to identify boundaries. `Lua/VoxDeorumTest.lua` is the small consumer example.

The full event contract is in `civ5-mod/docs/observer-api.md`. For C-level Lua debugging, see `civ5-mod/docs/lua-c-debug.md`.

The spokesperson experience is driven by vox-agents. This mod renders the in-game results and forwards strategic activity through the observer path. Player guidance is in the [playing guide](../../players/playing.md).
