# Live newspaper delivery

This page is for developers tracing a live newspaper issue between the game reader, MCP and Vox Agents. [Live publication](../editorial/live.md) saves the issues. The [in-game reader](in-game.md) covers what the player sees while a request waits or falls back.

```mermaid
sequenceDiagram
    participant Mod as Civ V mod (Lua)
    participant MCP as MCP server
    participant VA as Vox Agents
    Mod->>MCP: NewspaperRequest game event
    MCP->>VA: vox-deorum/game-event notification
    VA->>MCP: list-newspaper-issues or get-newspaper-issue
    VA->>MCP: call-lua-function (list reply, view check, delivery)
    MCP->>Mod: Lua call through the bridge
```

## Requests

The reader broadcasts `NewspaperRequest` with `Game.BroadcastEvent(..., true)`, so the DLL's connection service generates the game event ID, as it does for diplomacy panel requests. The payload carries a separate `RequestID`, which the mod allocates to match replies. MCP validates the payload against [`NewspaperRequest.ts`](../../../../../mcp-server/src/knowledge/schema/events/newspaper/NewspaperRequest.ts) and forwards it to Vox Agents.

| Field | Meaning |
| --- | --- |
| `PlayerID` | The effective reading seat. |
| `Turn` | The current game turn, such as 30 when reading a turn 19 issue from the archive. The request carries no cutoff, and MCP checks access against its own current turn. |
| `RequestID` | Matches replies to the pending request. |
| `Kind` | `list` or `open`. |
| `PaperID` | Optional on a list, to select a paper. Required on an open. |
| `IssueID` | Required on an open; not allowed on a list. |
| `ItemID` | Optional, and only on an open. It names an article; the mod keeps it to focus that article, and Vox Agents always fetches the whole issue. |
| `AsObserver` | Present (`true`) only for pure observation. |

Vox Agents handles both kinds in [`requests.ts`](../../../../../vox-agents/src/newspaper/live/requests.ts). MCP's tools in [`newspaper-publication.ts`](../../../../../mcp-server/src/tools/knowledge/newspaper-publication.ts) decide which papers the seat may read and offer only issues whose cutoff is earlier than the game's current turn.

1. **List.** Vox Agents calls `list-newspaper-issues` while registering the reader in client Lua. Once both finish, it replies with `VoxDeorumNewspaperList`. The export browser warms in the background.
2. **Open.** Vox Agents calls `get-newspaper-issue` and checks that the returned paper and issue IDs match the request and that the document's receiver, issue ID and cutoff match what MCP returned. It then calls `VoxDeorumNewspaperPrepare`, which returns the mod's current view (width, height and zoom). The renderer reuses a cached texture bundle for that view or captures a new one; a cache hit does not wait for the browser warmup. Finally `VoxDeorumNewspaperDeliver` sends the bundle. A failure at any step replies with `VoxDeorumNewspaperOpenFailed`.

The mod acknowledges a delivery once it has checked the request, seat, view and profile and queued the issue. The next UI frame processes the queued delivery: it validates and indexes the fixture and draws it. Validation or drawing can still fail there, after the acknowledgement; a live failure then reloads the issue list or shows the linked Earlier report summary. The mod rejects a reply when the request is no longer pending, for example after a game load or a change of reading seat. It also rejects a delivery when the zoom or computed paper width changed since the view was prepared. Vox Agents drops replies when the active game changed. To try delivery with the packaged sample, use **Debug → Show newspaper** as described in [Show an issue in the game](renderer.md#show-an-issue-in-the-game). For a recorded campaign in the browser, see the [Recorded reader](replay.md).

## Publication notices

After a publication round, the [publisher](../../../../../vox-agents/src/newspaper/live/publisher.ts) sends `VoxDeorumNewspaperPublished` with only the issues saved successfully in the active game. The mod marks a newly announced issue unread unless the reader already opened it from the archive before the notice arrived.

Separately, the mod posts a native notification only for the effective seat's own paper, on the real active player's notification list, and never for a pure observer.
