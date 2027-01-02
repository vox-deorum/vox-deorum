# civ5-mod: in-game UI

For UI maintainers deciding which context and player identity to use, this page maps the in-game surfaces and the seat rules they follow. Vox Deorum reuses Civilization V's built-in UI where it can; its own contexts handle diplomacy, human decisions, deals, and the newspaper. These guides own the detailed behavior:

| Context | Guide |
| --- | --- |
| **Diplomacy panel** | [diplomacy-panel.md](diplomacy-panel.md): conversation transcript, phase indicator, proposal cards, and the driver seam. |
| **Deal screen** | [deal-screen.md](deal-screen.md): wrapper around the VP EUI trade editor that adds promise terms, validation feedback, and the propose, counter, accept, reject, and retract vocabulary. |
| **Newspaper** | [in-game reader](../vox-agents/newspaper/reader/in-game.md#newspaper): menu entry, issue list, notices, and reader. |
| **Human control** | [human-control.md](../vox-agents/agents/strategists/human-control.md): turning the mode on and the decision round trip. |
| **Portal row** | [The portal row](#the-portal-row) below: menu loaders, proxy functions, and troubleshooting. |

## Built-in surfaces

- **Replay log.** `registerAction` writes a strategic action's summary and rationale to the replay log only when the caller opts in with `replayPrefix` (including `""` for no prefix); omitting it fires the observer event only. See [Lua hooks](lua-hooks.md#inbound-strategic-decisions-become-in-game-events).
- **Top panel.** In a watched game, the Vox Populi and EUI top panels switch to each major civilization as its AI turn starts; in human-strategist mode they stay on the human's civ (`OnAIPlayerChanged` in `TopPanel.lua`). An addin that switches the top panel reports the change with `VD_TopPanelAutoSwitchedPlayer`, which the observer addin forwards to the capture pipeline (see [Lua hooks](lua-hooks.md#outbound-in-game-ui-events-become-bridge-events)). Nothing in this repository, those panels included, raises that event, so recording needs a [separate event source](../vox-agents/agents/strategists/recording.md#event-sources).

## Custom contexts

- **Human decision panel** (`UI/HumanControl/VoxDeorumHumanPanel.lua` and `.xml`) always loads with the mod and stays dormant until `present-decision` fires `LuaEvents.VoxDeorumHumanDecision`. It renders the turn's choices, submits through `Game.BroadcastEvent("HumanDecision", ...)`, and owns no game logic. Its companion **human trigger** (`UI/HumanControl/VoxDeorumHumanTrigger.lua` and `.xml`) embeds its button in the native `ActionInfoPanel` end-turn slot, appears when a decision is pending and the panel is hidden, and reopens the panel through `LuaEvents.VoxDeorumHumanOpenPanel`. After submission it shows a status chip until the next decision. See [how a human decision works](../vox-agents/agents/strategists/human-control.md#how-a-human-decision-works).

The human decision panel and the newspaper reader show and hide their contexts directly instead of using `UIManager:QueuePopup`. A hidden queued context can sit at the front of the popup queue and silently block the Tech, Policy and Demographics popups. Do the same for any panel that stays loaded while hidden.

## Seat resolution in human-strategist mode

Human-strategist mode runs the game under AI autoplay with the active slot an observer, pinned to the human's civ by `Game.SetObserverUIOverridePlayer`. Pick the identity by use:

| Identity | Definition | Used for |
| --- | --- | --- |
| **Effective seat** | `VoxDeorumSeat.EffectiveSeat()`: the observer's override player when set, otherwise `Game.GetActivePlayer()`. | Civ identity: the civilization shown as "us" on the leader ribbon, diplomacy list, tooltips, and leader screen. |
| **Pure observer** | Active player is an observer with no override; `VoxDeorumSeat.IsPureObserver()` returns true. | Marks that there is no civ seat: screens draw its side with barbarian artwork or omit seat-specific data. |
| **Real active player** | `Game.GetActivePlayer()`, the slot taking turns (the observer in human-strategist mode). | Network identity (chat targets, the MP kick check, the turn-slice local-player branch) and notification delivery. |

**Mod files** (`civ5-mod/UI/`) call `VoxDeorumSeat.EffectiveSeat()` and `VoxDeorumSeat.IsPureObserver()`. **Files in the `civ5-dll` submodule** also ship to plain VP and EUI users, so they never include `VoxDeorumSeat`; they inline a file-local `GetUIActivePlayerID()` that checks `IsObserver()` plus `Game.GetObserverUIOverridePlayer()`, matching how VP/EUI's `ImprovedTopPanel/TopPanel.lua` and `CityBannerManager.lua` call `Game.GetObserverUIOverridePlayer()` directly. Every divergence is marked `-- Vox Deorum:`.

Without seat resolution, diplomacy UI reads `Game.GetActivePlayer()` as "us", a slot that owns no cities and is at war with nobody. Every caller invokes `Player:GetApproachTowardsUsGuess(otherLeader)` on the active player, the observer slot. `CvLuaPlayer.cpp` routes that to `GetVisibleApproachTowardsUs(otherLeader)` in `CvDiplomacyAI.cpp`, whose live, non-observer branch asks the other leader's `GetSurfaceApproach` about the observer. The observer's `m_aeCivApproach` entry stays at its initial `CIV_APPROACH_NEUTRAL`, so every leader renders neutral. The `isObserver()` guard in `GetVisibleApproachTowardsUs` checks its `ePlayer` argument and falls back to `CIV_APPROACH_NEUTRAL` only when that queried player is dead or an observer.

| Job | Seat-aware files |
| --- | --- |
| Leader ribbon and tooltips | `NotificationPanel.lua`; the mood and full civ tooltip in `EUI_tooltip_library.lua` and the global `GetMoodInfo` in `InfoTooltipInclude.lua`, which `DiploList` and `DiscussionDialog` call. |
| Diplomacy list and corner | `DiploList.lua`; espionage and vassal state in `DiploCorner.lua`. |
| Leader screen | `LeaderHeadRoot.lua`'s mood line and war-score panel. |

Native diplomacy stays **deliberately inert** for a human strategist, because those actions enact for `Game.GetActivePlayer()`, the observer. `LeaderHeadRoot`'s Discuss, Trade, Demand, and War buttons are disabled with `TXT_KEY_VD_ACTION_UNAVAILABLE_STRATEGIST_TT`, and the ribbon's ctrl+click war/peace path and `DiploList`'s war button are gated on the seat being the true active player. Converse remains the working path.

Notification delivery stays on the real active player, with two redirects that keep a pinned seat's notices visible: `post-notification.lua` delivers a diplomacy notification addressed to the pinned seat to the observer active slot only when the active player is an observer and its override is exactly the requested seat (a pure observer keeps its own real slot), and newspaper notices for the effective seat's own paper are posted on the real active player's list, including the observer slot, with none for a pure observer. `NotificationPanel.lua` keeps notification targeting on `Game.GetActivePlayer()` while its diplomacy rendering uses `GetUIActivePlayerID()`. The engine surfaces only notifications on the active player's list (`CvNotifications.cpp`), and `CvPlayer.cpp` routes observer-mode goody-hut notifications there.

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

The observer events and outbound render events are documented in [Lua hooks](lua-hooks.md). The event contract is in the [observer API reference](../../../civ5-mod/docs/observer-api.md), and [Lua C debugging](../../../civ5-mod/docs/lua-c-debug.md) covers debugging inside the gamecore.
