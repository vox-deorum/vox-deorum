# Live newspaper delivery

The game reader opens issues saved by [live publication](../editorial/live.md). See the [in-game reader](in-game.md) for its controls and request state.

After a round that publishes issues, the publisher tells the mod which papers have new editions. The mod marks them unread. The **Newspaper** entry in the game's Additional Information menu opens the newest unread issue or shows the issue list when there are none. MCP decides which papers and issues the current seat can read. Closing an issue returns to the list.

While the issue list loads, Vox Agents prepares the export page in the background. The list and issues with cached textures can open while the browser starts. When a player opens an issue, Vox Agents fetches it from MCP and captures its textures if needed. The mod tracks the request ID and which article to open, if any, and rejects late replies after a seat change or reload. To test delivery with a packaged issue, use **Debug → Show newspaper** and follow the [in-game sample setup](renderer.md#show-an-issue-in-the-game). For saved recordings, see the [replay guide](../editorial/replay.md).

The in-game newspaper panel sends `NewspaperRequest` with a generated event ID, like the diplomacy panel requests. Each request includes the reading seat, game turn, and request ID. A list request can select a paper; an open request identifies the paper and issue and can name an article. A pure observer identifies itself with `AsObserver`. MCP validates the payload and forwards it to Vox Agents on `vox-deorum/game-event`.
