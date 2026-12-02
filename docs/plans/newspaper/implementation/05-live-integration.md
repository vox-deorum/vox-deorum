# Plan 5: live publication in Civilization V

**Status: ready for implementation.** Every living major civilization gets a newspaper check every few completed turns, with or without a Vox Deorum strategist. Issues are kept in the game's MCP database. A Newspaper entry in the top menu opens them in the existing reader, where the player can pick an issue and follow links to earlier ones.

```mermaid
flowchart LR
    T[Round ends] --> P[Live publisher in Vox Agents]
    P -->|evidence, save, list, fetch| M[MCP tools on the game database]
    P -->|issue published| L[Mod: unread mark and notification]
    L -->|list or open request| P
    P -->|rendered issue| R[Lua reader]
    R -->|close| I[Issue list]
```

## What the player sees

| Situation | Behavior |
| --- | --- |
| Newspaper entry in EUI's Additional Information dropdown | Opens the newest unread issue. Opens the issue list when nothing is unread. |
| A human player's own paper publishes | A native notification appears. Clicking it opens that issue. |
| Closing an issue | Shows the issue list. |
| Issue list | Lists the selected paper's issues, newest first, with unread marks. Before the first issue it says none has been published yet. |
| Paper picker in the issue list | Shown when the reader may read more than one paper. See [who can read which paper](#who-can-read-which-paper). |
| Link to an earlier report | Opens that issue at the linked article. Closing it shows the issue list. When the issue cannot be fetched, the existing summary overlay shows instead. |
| Votes | Toggle on screen only. They are not saved and do not shape later coverage. |

Unread marks live in the mod's memory for the current session.

## Who can read which paper

MCP decides this from the newest recorded state each time the list is requested. Access covers the paper's whole catalogue while it holds.

| Reader | Papers offered |
| --- | --- |
| Pure observer (no civilization pinned) | Every living major civilization's paper. The picker starts on the first one. Observers get no notifications. |
| Human player, or an observer pinned to a civilization | Their own paper, plus a foreign major's paper while either rule below holds. |

| Rule for a foreign paper | Source |
| --- | --- |
| Our diplomat in their capital has at least 800 network points | The deal terms threshold in `newspaperAccessThresholds`, `mcp-server/src/newspaper/access.ts` |
| We are their master | `masterOf` in the recorded relationships |

## Work units

1. **Move the store into MCP.** Move the issue store and its schema from `vox-agents/src/newspaper/replay/store.ts` to `mcp-server/src/newspaper/`, so one module serves live play and offline replay. MCP cannot import Vox Agents, so the store keeps issues, evidence, coverage and editorial checkpoints as opaque JSON keyed by run, receiver and cutoff turn. Vox Agents validates them with its own schemas. Offline replay calls the module directly on its separate output file, so recordings stay unchanged. Existing replay output files are not migrated.
2. **Add MCP tools on the game database.** Three tools use the store on the active game's database: save a check (its checkpoint, and its issue when one published), list the papers and issues a reader may open, and fetch one issue. The list tool takes the reading player or a pure observer, applies the access rules above, and leaves out issues whose cutoff is not before the current turn.
3. **Run checks in the background.** Add `vox-agents/src/newspaper/live/` with a publisher that listens to MCP notifications without a strategist session.
   - A round ends with the barbarian player's `PlayerDoneTurn`. Confirm at that point which turn is the newest cutoff `get-newspaper-evidence` accepts.
   - The interval is the existing default of five Standard speed turns, scaled by game speed.
   - Each due check runs `runEditorialCheck` with the authored editor for every living major, using the game ID as the campaign and one fixed live timeline. Checks run one at a time.
   - Each result is saved through MCP, including a skipped check, which advances the schedule.
   - On `GameSwitched`, drop pending results and reload each receiver's checkpoint from the new game's database.
4. **Handle loading an older save.** A receiver gets no new check while the game turn is at or before its last stored check. The stored later issues stay in the database and the list tool hides them until the game turn passes their cutoff. A link to a hidden issue uses the summary overlay.
5. **Serve the mod's requests.** The mod sends two small requests through the bridge, following `VoxDeorumDiploTransport.lua`: list papers and issues, and open an issue (with an optional article). Add their event to MCP's notification list. The publisher answers the first with the list tool's result. For the second it fetches the issue, renders it through `NewspaperApplication.exportIssue`, and delivers it with `game-delivery.ts`. Each request carries the game, the reading seat and a request ID so a late reply cannot reach another game or seat. After each round of checks the publisher tells the mod which receivers published.
6. **Build the mod UI in `civ5-mod/UI/Newspaper/`.**
   - Add the dropdown entry through `LuaEvents.AdditionalInformationDropdownGatherEntries`.
   - Add a native issue list with the paper picker, shown and hidden directly like the reader.
   - Add a newspaper notification type beside the diplomacy one in `XML/VoxDeorum_Notifications.xml`, raised only when the published receiver is the human active player's own civilization.
   - Change the reader's receiver check: the delivered issue must belong to the paper that was requested, which lets a pure observer and a foreign paper through. A seat change still closes the reader and the list.
   - `followLink` requests the target issue for an `article` link to another issue, and scrolls to the article once it opens.
   - `closeReader` shows the issue list.
   - Add the `TXT_KEY_VD_NEWSPAPER_*` text rows the reader and list use.

## Verification

Vitest covers the decisions with controlled records:

| Case | Expected |
| --- | --- |
| Diplomat at 799 points, then 800 | Foreign paper withheld, then offered |
| Master, and a civilization that is neither master nor has a diplomat | Offered, and withheld |
| Pure observer | Every living major's paper offered |
| Issues stored to turn 60, game turn 30 | Later issues hidden; no check runs until the game turn passes 60 |
| Game switches while a check is running | The old result is not saved or announced |
| Skipped check | Schedule advances and no publish is announced |
| Moved store | The existing replay store behavior passes against the MCP module |

The owner runs the game check in an all-AI game as a pure observer: checks publish for several civilizations, the dropdown entry opens the newest unread issue, the picker switches papers, closing shows the list, and an earlier-report link opens the earlier issue. The notification and the foreign paper rules need a human seat and are checked whenever a human game next happens. They do not block acceptance.

When the work lands, fold its behavior into the [newspaper developer guides](../../../developers/vox-agents/newspaper/overview.md), the MCP and mod `AGENTS.md` files and the [roadmap](../implementation.md), as the roadmap's plan upkeep rule describes.

## Outside this stage

New evidence collection and reporting grants, saved votes and settings, archives that match each save's own timeline, archive filters, LLM editing in live play, and a VD Newspaper page.
