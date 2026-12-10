# Live publication

The main Vox Agents service and the strategist console start the live newspaper publisher when their web server starts. A game can publish without a strategist session. Archivist, Oracle, and Telepathist open the web UI without starting the publisher.

At the end of the barbarians' turn, the publisher checks each living major civilization whose paper is due. Checks are five turns apart on Standard and eight on Epic. The editor uses evidence visible to that civilization through the previous turn, the latest completed turn MCP accepts. It runs checks in a background worker thread so players can browse and open papers during the round. Switching games, disconnecting, or shutting down abandons any check still running. The paper stays due and retries at the next round for that game.

If map geometry is unavailable, the editor uses the available settings and the publisher retries geometry next round. MCP verifies the game ID and saves the checkpoint and any published issue in the game's database. It also saves the first story's headline so the issue list can show it without opening the issue. Older issues may have no saved headline. A skipped check advances the schedule and leaves its reporting window open for the next check.

The publisher drops unfinished results and reloads saved checkpoints when the game changes or when a strategist session reconnects to an already loaded game. If a stored checkpoint no longer matches the editorial schema, the publisher starts with fresh editorial memory and the configured defaults. Both the schedule and the reporting window resume from the stored check turn. For example, if a paper last checked on turn 60 and the game reloads at turn 30, the paper still waits for its next check after turn 60. Issues stay in the database, and an issue from turn 60 returns to the list on turn 61 even if the game played out differently after the reload.

After a check publishes an issue, [live delivery](../reader/live-delivery.md) lets the player open it in the game.

## Live newspaper archive

Live checks store the editorial checkpoint and any published issue in the game database. The save tool checks the expected game ID on the write queue and saves both records in one transaction, only when the cutoff advances. Listing or opening an issue reads the alive flags for major civilizations directly from the loaded game in one Lua call. Foreign paper access uses the same dated snapshots and diplomat checks as newspaper evidence. Replay keeps its evidence and coverage in a separate output file.

## Newspaper publication tools

These tools use the active game's knowledge database. A pure observer can read every living major civilization's paper. Other readers can open their own paper and any living major's paper they can access as its master or through a diplomat with at least 800 network points in its recorded capital. The tools check which civilizations are alive in the loaded game and use recorded snapshots through the current turn to check diplomatic access. Only issues with a cutoff before the current turn can be listed or opened.

| Tool | Input | Result |
| --- | --- | --- |
| `save-newspaper-check` | Required `ExpectedGameID`, `PlayerID`, `CutoffTurn`, and `Checkpoint`; optional `Issue` with `IssueID`, `Title`, `ItemCount`, optional `LeadHeadline`, and `Document` | `Saved` is true after one transaction saves the checkpoint and optional issue. The tool rejects a game ID that no longer matches the active game or a second issue for the same paper and cutoff. |
| `get-newspaper-checkpoint` | `PlayerID` | `Checkpoint` and `LastCheckTurn` for the last saved check, even if the check skipped publication or the game has loaded an earlier save. Both are null when there is no saved check. |
| `list-newspaper-issues` | `ReaderID`, optional `AsObserver` and `PaperID` | `Papers` lists each offered paper's `PlayerID`, `Name`, and `Own`, with the reader's paper first. `PaperID` selects the requested paper when offered, or the first offered paper, or null. `Issues` lists `IssueID`, `CutoffTurn`, `Title`, `ItemCount`, and `LeadHeadline`, the headline of the first story on the front page, newest first. `LeadHeadline` is null for issues saved before the headline was stored. |
| `get-newspaper-issue` | `ReaderID`, `PaperID`, `IssueID`, optional `AsObserver` | `PaperID`, `IssueID`, `CutoffTurn`, and `Document`. An unreadable, hidden, or missing issue returns a tool error. |

Paper and receiver IDs are major civilization slots, from 0 through 21. `ReaderID` can also be an observer slot. Only a pure observer supplies `AsObserver`, with the value true. MCP stores the checkpoint, issue document, and issue index, including the lead headline sent with the issue at save time. Vox Agents validates the editorial data.

| Tool | Description | Key input |
| --- | --- | --- |
| `get-newspaper-evidence` | [Recorded newspaper evidence](triggers/facts.md#evidence-the-facts-rely-on) for one receiver. Requires a cutoff before the current turn. | `PlayerID` (0-21), `previousCheckTurn`, `cutoffTurn`, `historyFromTurn?`, `comparisonRange?`: `fromTurn`, `toTurn` |

