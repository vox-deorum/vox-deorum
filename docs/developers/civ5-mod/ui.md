# civ5-mod: in-game UI

Vox Deorum reuses Civilization V's built-in UI where it can. Its own contexts handle diplomacy, human decisions, and the newspaper. This page describes those surfaces and how they follow the player's seat.

## Built-in surfaces

- The replay log records strategic action summaries and rationales.
- The active-player top panel follows the player whose rationale arrived most recently. `VD_TopPanelAutoSwitchedPlayer` forwards that change to the capture pipeline. See [Lua hooks](lua-hooks.md).

## Custom contexts

- [Diplomacy panel](diplomacy-panel.md): the conversation transcript, its phase indicator, and the proposal cards for the current counterpart.
- [Deal screen](deal-screen.md): a wrapper around the VP EUI trade editor that adds promise terms, validation feedback, and the propose/counter/accept/reject actions.
- [Newspaper](#newspaper): the issue list and reader opened from EUI's Additional Information menu.
- The human decision panel (`UI/HumanControl/VoxDeorumHumanPanel.lua` and `.xml`) appears only in human-control mode. It renders the choices provided by `present-decision`, submits through `Game.BroadcastEvent("HumanDecision", ...)`, and owns no game logic. Its companion `UI/HumanControl/VoxDeorumHumanTrigger` is the small widget that reopens it. See the [human-control plans](../../plans/human-control/).

For how the diplomacy contexts fit into the wider agent round trip, see [diplomacy.md](../diplomacy.md).

## Newspaper

**Newspaper** opens the newest unread issue of the reader's own paper. A pure observer can open the newest unread issue from any paper. When there is no unread issue, the menu opens the list. The list reads like a printed table of contents: the paper's name as a masthead, a dateline with the issue and unread counts, and the latest issues first. Consecutive issues that share a publication title are grouped into numbered volumes. Each row shows the issue's front-page headline, or the publication title for issues saved before headlines were stored. A paper picker appears when the backend returns more than one paper. Closing a live issue returns to its paper's list. Closing a debug sample or an issue reopened through FireTuner hides the reader without asking the publisher for a list.

`VoxDeorumNewspaper.lua` sends list and open requests with the reading seat. The backend decides which papers and issues the seat can read. The mod accepts only the current reply and clears pending requests on load or seat change. The issue list and reader share a context that stays visible while waiting. While an issue opens, a strip under the dateline and the clicked row show the current step and the seconds waited. The step moves from the archive lookup to printing when `VoxDeorumNewspaperPrepare` accepts the request, because rendering is the long part. Clicking the issue that is already opening does nothing. An earlier-issue link in the reader shows the same progress beside Close.

The DLL calls the newspaper's bridge functions from game-core pumps, which run on a different thread from the UI. Building controls there froze the game, so each callback only validates and answers the bridge, then queues its drawing for the next UI frame (`Events.LocalMachineAppUpdate`). An accepted delivery means the issue passed validation; if drawing later fails, the reader falls back to the list or the article summary. Requests have 15 seconds for the initial reply. Once the mod accepts preparation for an issue, it gives the backend 90 seconds to render and deliver it.

`VoxDeorumNewspaperArchive.lua` keeps unread marks in memory and clears a mark when the issue opens. A notice for the effective seat's own paper goes to the real active player, including the observer slot in human-strategist mode. A pure observer gets no notices. Clicking a notice dismisses it and opens its issue if it still matches the reading seat. For example, after switching the observer pin to another civilization, clicking an old notice opens the issue list for the new reading seat. If no reading seat is available, the click only dismisses the notice. Unclicked notices expire at turn end; the issues stay in the archive.

Links in an issue lead to these places:

| Link | What the reader does |
| --- | --- |
| Earlier report | Requests its issue and opens the target section at the article. The destination section uses native text to place the scroll position at the headline. If the request fails or times out, the reader shows the embedded summary. |
| City | Finds the city by its ID, which Vox Populi keeps unique across all players. It opens the city screen when the real active player owns the city, and otherwise moves the camera to it. A city that was razed or captured since the issue no longer has that ID, so the link reports the target as unavailable. |
| Civilization | Moves the camera to the civilization's capital. |
| Overview screens | Open the native trade, culture, diplomacy or military overview, or the reading seat's capital for the city and map screens. |

Other sections can still use the [rendered images](../vox-agents/newspaper/renderer.md#show-an-issue-in-the-game), and votes remain local to the reader.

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
