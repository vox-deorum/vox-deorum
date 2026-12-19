# Live publication

Use this page to trace why a paper ran a check, published an **issue** (an edition), or appeared in the Civ V newspaper list.

```mermaid
flowchart LR
    A["Bind and load last saved checks"] --> B["Barbarian turn ends"]
    B --> C["Check due papers"]
    C --> D["Save check and any issue"]
    D --> E["List or open eligible issues"]
```

The main Vox Agents service and strategist console enable the [live publisher](../../../../../vox-agents/src/newspaper/live/publisher.ts) when their web server starts, even without a strategist session. Archivist, Oracle, and Telepathist start their web servers without it. The publisher binds on MCP's `GameSwitched` notification, including when it first connects to a loaded game, and rebinds after a DLL disconnect and reconnect.

The barbarians' `PlayerDoneTurn` schedules a round for living majors whose papers are due. Its **cutoff**, the last turn included in the evidence, is the turn before the round that just ended. MCP announces rounds in game order, each with its own turn, even when it records them late. MCP accepts only cutoffs before the current turn. The default interval (`frequencyStandardTurns`) is five turns on Standard and eight on Epic. The editor works in a background thread so browsing can continue. When map geometry is unavailable, the editor uses the available settings and the publisher retries geometry next round.

## Live newspaper archive

A **checkpoint** holds the schedule and editorial memory. Before writing, [MCP](../../../../../mcp-server/src/tools/knowledge/newspaper-publication.ts) checks the expected game ID on the write queue. It saves the checkpoint and any issue in one transaction in the game database. The cutoff must be strictly later than the saved checkpoint, even for a skipped check. An issue conflict rolls back the checkpoint write too. A skipped check advances the schedule and leaves the reporting window open for the next check.

Switching games, disconnecting or shutting down invalidates unfinished results. If MCP committed a save before the interruption, the next binding reads that checkpoint and runs only checks still due. If the saved checkpoint fails schema validation, the publisher starts with fresh editorial memory and the configured defaults, with both the schedule and reporting window resuming from the saved check turn.

For example, if the last check covered turn 60 and the game reloads at turn 30, the next check still falls after turn 60. Saved issues remain in the database. An issue with cutoff 60 becomes visible again on turn 61 if the reader can access its paper, even if those turns unfolded differently after the reload.

For the path from a saved issue to the game panel, see [live delivery](../reader/live-delivery.md). Replay uses a [separate archive](replay.md#source-storage-and-api).

## Newspaper publication tools

List and open check which major slots are alive in one Lua call. A non-observer is offered the paper for their own recorded major slot, even if their civilization has been defeated. A pure observer is offered every living major's paper. For foreign access, both reader and paper owner must be living majors, and records through the current turn must show that the reader is the owner's master or has a diplomat with at least 800 network points at the owner's recorded capital. An offered paper can have no visible issues: list and open both require an issue cutoff strictly before the current turn.

`PlayerID` identifies the owner for saves and checkpoint reads. `ReaderID` identifies the reading seat, including an observer slot, and `PaperID` identifies the paper it wants to read. Paper owners and evidence receivers use major slots 0 through 21. Only a pure observer supplies `AsObserver`, an optional field whose only accepted value is literal `true`. Vox Agents validates the editorial data; MCP stores the supplied objects as JSON.

| Tool | Input | Result |
| --- | --- | --- |
| `save-newspaper-check` | `ExpectedGameID`, `PlayerID`, `CutoffTurn`, `Checkpoint`; optional `Issue` with `IssueID`, `Title`, `ItemCount`, `Document`, and optional `LeadHeadline` | `Saved: true` after a successful transaction. |
| `get-newspaper-checkpoint` | `PlayerID` | `Checkpoint` and `LastCheckTurn` for the last saved check, including after a skip or rewind. Both are null without a saved check. |
| `list-newspaper-issues` | `ReaderID`; optional `AsObserver` and `PaperID` | `Papers` lists each offered paper's `PlayerID`, `Name`, and `Own`, with the reader's first. The returned `PaperID` is the requested paper if offered, otherwise the first offered paper or null. `Issues` lists `IssueID`, `CutoffTurn`, `Title`, `ItemCount`, and `LeadHeadline` newest first. The first front-page story's headline is stored for this list and is null if absent from the saved issue. |
| `get-newspaper-issue` | `ReaderID`, `PaperID`, `IssueID`; optional `AsObserver` | `PaperID`, `IssueID`, `CutoffTurn`, and `Document`. An unreadable, hidden, or missing issue returns a tool error. |
| `get-newspaper-evidence` | `PlayerID`, `previousCheckTurn`, `cutoffTurn`; optional `historyFromTurn` and `comparisonRange` (`fromTurn`, `toTurn`) | [Recorded evidence](triggers/facts.md#evidence-the-facts-rely-on) for one receiver. Requires `cutoffTurn` strictly before the current turn. |
