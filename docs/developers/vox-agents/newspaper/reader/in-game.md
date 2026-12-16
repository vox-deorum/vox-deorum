# In-game newspaper reader

The in-game reader is the Lua half of the newspaper, in `civ5-mod/UI/Newspaper/`: [VoxDeorumNewspaper.lua](../../../../../civ5-mod/UI/Newspaper/VoxDeorumNewspaper.lua) draws issues, [VoxDeorumNewspaperArchive.lua](../../../../../civ5-mod/UI/Newspaper/VoxDeorumNewspaperArchive.lua) draws the issue list and tracks unread notices, and [VoxDeorumNewspaperData.lua](../../../../../civ5-mod/UI/Newspaper/VoxDeorumNewspaperData.lua) validates deliveries. This page is for a mod or reader developer debugging Civ V controls, seat changes, and native fallbacks. The [player guide](../../../../players/newspaper.md) owns how to browse; [live-delivery.md](live-delivery.md) owns the transport, request identifiers, and access checks; the [renderer guide](renderer.md#show-an-issue-in-the-game) owns DDS fallbacks and the sample setup.

## Newspaper

**Newspaper** opens the newest unread issue of the reader's own paper, or the newest unread issue from any paper for a pure observer. The newest-unread choice only considers notices received in this session with a cutoff strictly earlier than the current turn. When there is no such issue, the menu opens the list. MCP authorizes and orders the list newest first. Its dateline gives the issue count and latest cutoff turn and adds an unread count only when positive. Consecutive issues that share a publication title form numbered volumes, and each row shows the issue's front-page headline, or the publication title for issues saved before headlines were stored. A paper picker appears when the list returns more than one paper. Closing article detail, including an Earlier report summary, returns to the paper; closing a live issue returns to its paper's list; closing a debug sample or a fixture reopened through FireTuner hides the reader without asking for a list. A window resize or zoom change also closes article detail and leaves the paper on screen.

### Notices

The **effective seat** is the reading seat: the observer's pinned civilization or the active player. A notice for that seat's own paper is posted on the real active player's notification list, including the observer slot in human-strategist mode; a pure observer gets none. Clicking a notice dismisses it, then opens its issue when the paper, receiving player, and reading seat still match. If no reading seat is available, the click only dismisses it. For example, after moving the observer pin to another civilization, clicking an old notice opens the list for the new reading seat instead. Unread marks stay in memory until the issue displays or the game initializes. A load-screen close clears pending requests and views, not the unread marks. Native notices expire at turn-end cleanup; one added during automatic moves waits for the extra turn the engine grants it before cleanup.

## Requests

The mod sends a list or open request with the reading seat, game turn, and a generated request ID, and accepts only a reply that matches the current request and seat. The issue list and reader share a context that stays visible while waiting.

| Stage | What happens |
| --- | --- |
| List or open | The backend returns the authorized papers and issues, or fetches the named issue. The list press strip shows the stage, and a second click on the row already opening is ignored. An Earlier report link keeps the article on screen and shows the stage and seconds beside Close. |
| Preparation (live open) | `VoxDeorumNewspaperPrepare` records the view width, height, and zoom, and returns them; the backend renders for that view. |
| Delivery and draw | `VoxDeorumNewspaperDeliver` checks the pending request, seat, receiver, issue, and render profile, then queues native work. The next `Events.LocalMachineAppUpdate` validates and indexes the fixture and draws it; a live failure reloads the list or shows the linked Earlier report summary. |

The initial reply has 15 seconds. Preparation resets the budget to 90 seconds for rendering and delivery, while the displayed elapsed time keeps counting. The list press strip shows the stage and elapsed seconds; the pending row shows only the stage, and elapsed text starts after the first whole second. The stage labels, elapsed suffix, and timeout text are in [VoxDeorum_Text.xml](../../../../../civ5-mod/Text/VoxDeorum_Text.xml) under `TXT_KEY_VD_NEWSPAPER_STAGE_*`, `TXT_KEY_VD_NEWSPAPER_ELAPSED`, and `TXT_KEY_VD_NEWSPAPER_TIMEOUT`.

Bridge callbacks arrive from DLL game-core pumps, outside the UI frame. They must not touch controls or call `syncSeat`; each validates its input, replies, and queues its drawing. Vox Agents raises `LuaEvents.VoxDeorumNewspaperRegister` with the `client` script target before its first delivery or publication call, so the registration reaches the client context, and the mod then registers `VoxDeorumNewspaperList`, `VoxDeorumNewspaperPrepare`, `VoxDeorumNewspaperDeliver`, `VoxDeorumNewspaperOpenFailed`, and `VoxDeorumNewspaperPublished`. Prepare, deliver, and notices stay named `call-lua-function` calls.

## UI hooks

| Event | What the reader does |
| --- | --- |
| `LuaEvents.AdditionalInformationDropdownGatherEntries` | Adds the Newspaper item to EUI's menu. |
| `LuaEvents.VoxDeorumNewspaperRegister` | Registers the five bridge callbacks above. |
| `LuaEvents.VoxDeorumNewspaperOpen` | Reopens the last successfully displayed fixture for the current seat, including a live issue, without recapture, or opens a fixture passed as its argument. A pure observer has no reading seat, so the event does nothing for one; the observer still sends normal list and open requests from the observer slot with `AsObserver`. A reopened fixture is debug, so closing it hides the reader. The saved fixture resets on a seat change or load, and vote changes stay local to the reader. |
| `LuaEvents.VoxDeorumNewspaperNotificationActivated` | Receives the notification ID, cutoff turn, paper ID, and receiving player ID from either EUI notification panel. |
| `Events.SequenceGameInitComplete`, `Events.LoadScreenClose` | Clear pending requests and views. Initialization also clears the unread marks. |

## Link destinations

| Link | What the reader does |
| --- | --- |
| Earlier report | A cross-issue Earlier report requests the destination issue and opens the target article. That section switches to native text so it can scroll to the headline; other sections can keep rendered images. If the request fails or times out, the reader shows the embedded summary. |
| City | Finds the city by its ID, which Vox Populi keeps unique across all players. It opens the city screen when the real active player owns the city, and otherwise moves the camera to it. A city razed or captured since the issue no longer has that ID, so the link reports the target as unavailable. |
| Civilization | Moves the camera to the civilization's capital; without one, the link reports the target unavailable. |
| Trade relationship, Civilopedia | Open the native trade route overview, or the named Civilopedia entry. |
| Overview screens | Open the native trade, culture, diplomacy, or military overview. The city and map screens focus the reading seat's capital, and both need a capital. Except for Earlier report, every link that resolves hides the reader and switches to a native screen or moves the camera; an unavailable target, such as a razed city or a civilization without a capital, shows the unavailable message in the reader and leaves it open. Reopening the issue restores its page, scroll position, and votes. |
