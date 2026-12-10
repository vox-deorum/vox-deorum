# In-game newspaper reader

## Newspaper

**Newspaper** opens the newest unread issue of the reader's own paper. A pure observer can open the newest unread issue from any paper. When there is no unread issue, the menu opens the list. The list reads like a printed table of contents: the paper's name as a masthead, a dateline with the issue and unread counts, and the latest issues first. Consecutive issues that share a publication title are grouped into numbered volumes. Each row shows the issue's front-page headline, or the publication title for issues saved before headlines were stored. A paper picker appears when the backend returns more than one paper. Closing a live issue returns to its paper's list. Closing a debug sample or an issue reopened through FireTuner hides the reader without asking the publisher for a list.

`VoxDeorumNewspaper.lua` sends list and open requests with the reading seat. The backend decides which papers and issues the seat can read. The mod accepts only the current reply and clears pending requests on load or seat change. The issue list and reader share a context that stays visible while waiting. While an issue opens, a strip under the dateline and the clicked row show the current step and the seconds waited. The step moves from the archive lookup to printing when `VoxDeorumNewspaperPrepare` accepts the request, because rendering is the long part. Clicking the issue that is already opening does nothing. An earlier-issue link in the reader shows the same progress beside Close.

The DLL calls the newspaper's bridge functions from game-core pumps, which run on a different thread from the UI. Building controls there froze the game, so each callback only validates and answers the bridge, then queues its drawing for the next UI frame (`Events.LocalMachineAppUpdate`). An accepted delivery means the issue passed validation; if drawing later fails, the reader falls back to the list or the article summary. Requests have 15 seconds for the initial reply. Once the mod accepts preparation for an issue, it gives the backend 90 seconds to render and deliver it.

`VoxDeorumNewspaperArchive.lua` keeps unread marks in memory and clears a mark when the issue opens. A notice for the effective seat's own paper goes to the real active player, including the observer slot in human-strategist mode. A pure observer gets no notices. Clicking a notice dismisses it and opens its issue if it still matches the reading seat. For example, after switching the observer pin to another civilization, clicking an old notice opens the issue list for the new reading seat. If no reading seat is available, the click only dismisses the notice. Unclicked notices expire at turn end; the issues stay in the archive.

### UI hooks

| Event | What the reader does |
| --- | --- |
| `LuaEvents.AdditionalInformationDropdownGatherEntries` | Adds the Newspaper item to EUI's menu. |
| `LuaEvents.VoxDeorumNewspaperRegister` | Registers the newspaper bridge functions after the game connection is ready. |
| `Events.SequenceGameInitComplete`, `Events.LoadScreenClose` | Clear pending requests and reset the views. Game initialization also clears the notice archive. |
| `LuaEvents.VoxDeorumNewspaperNotificationActivated` | Receives the notification ID, cutoff turn, paper ID, and real owner ID from either EUI notification panel. |

Links in an issue lead to these places:

| Link | What the reader does |
| --- | --- |
| Earlier report | Requests its issue and opens the target section at the article. The destination section uses native text to place the scroll position at the headline. If the request fails or times out, the reader shows the embedded summary. |
| City | Finds the city by its ID, which Vox Populi keeps unique across all players. It opens the city screen when the real active player owns the city, and otherwise moves the camera to it. A city that was razed or captured since the issue no longer has that ID, so the link reports the target as unavailable. |
| Civilization | Moves the camera to the civilization's capital. |
| Overview screens | Open the native trade, culture, diplomacy or military overview, or the reading seat's capital for the city and map screens. |

Other sections can still use the [rendered images](renderer.md#show-an-issue-in-the-game), and votes remain local to the reader.
