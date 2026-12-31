# Newspaper reader and renderer

The reader lays out a completed issue for the browser and captures that layout as textures for Civilization V. Open `/newspaper/` on the Vox Deorum server or [open a recording in the browser reader](replay.md#open-a-recording-in-the-browser-reader) to read a sample. Both viewers share the [designs](designs.md) for pages, tabs, links, and votes. [Live delivery](live-delivery.md) covers requests from the game, and the [in-game reader](in-game.md) covers controls and link targets.

```mermaid
flowchart LR
    I["Saved issue"] --> M["Reader markup<br/>tabs, stories, links, votes"]
    M --> B["Browser reader<br/>scroll, links, local votes"]
    M --> C["Export<br/>textures and click rectangles"]
    C --> G["Civ V reader<br/>native controls and fallback"]
```

## Show an issue in the game

Use the game's **Newspaper** menu to open [published issues](../editorial/live.md). To test delivery with the packaged sample:

1. Load Civilization V with the current Vox Deorum mod and an active civilization seat. A pure observer needs a seat override to receive the sample.
2. In a source checkout, run `npm run build:newspaper` from the repository root. A capture needs installed Microsoft Edge or Chrome, in that order.
3. On the Vox Deorum **Debug** page, choose **Show newspaper**. It exports the packaged Steam-Press Broadsheet sample for the current seat and reports success once the game accepts the matching delivery for the next UI frame. The portal toast reports only that acceptance; look at the game to confirm the issue appears.

Closing a debug or FireTuner-reopened sample hides it, while closing a live issue returns to its issue list. Calling the `VoxDeorumNewspaperOpen` Lua event in FireTuner with no argument reopens the last successfully displayed fixture for the same seat, including a live issue, in debug mode without recapture. The reader keeps the section, scroll position, and votes for that issue and resets them for another issue, seat, or load. A changed paper width or zoom invalidates the prepared view, while a height change alone does not need a new export. An open issue can use the native layout when its cached view no longer matches.

The [Lua reader](../../../../../civ5-mod/UI/Newspaper/VoxDeorumNewspaper.lua) checks each texture path through `Game.IsNewspaperTextureAvailable` before calling `SetTexture()`. A masthead that fails its texture check, or a page without a captured tab, falls back to native text and tabs while keeping usable article textures. A page that lacks strips or vote icons falls back to native text and controls. A missing DLL binding is another fallback case, so check the game log before updating or reloading. Choose **Show newspaper** again when the seat or window changed during export.

## Supply a completed issue

Completed issues are JSON files such as [the packaged Steam-Press Broadsheet fixture](../../../../../vox-agents/newspaper/fixtures/steam-press-broadsheet-ordinary.json); other fixtures sit beside it. Keep each article ID on exactly one page. Use typed inline nodes for links, such as a city, a game screen, or an earlier article. The issue saves its renderer family and any overrides for color, type, and ornament, so reopening uses the same appearance. The family fills omitted values, and [renderer validation](../../../../../vox-agents/src/newspaper/renderer/validation.ts) checks asset roles.

| Contract | Purpose |
| --- | --- |
| `IssueDocument` | Receiver, cutoff, ordered pages, typed articles, and presentation; see [the issue contract](../../../../../vox-agents/src/newspaper/contracts/issue.ts) |
| `ReaderState` | Section, scroll positions, and votes saved by the host; see [the reader state contract](../../../../../vox-agents/src/newspaper/contracts/reader.ts) |
| `RenderProfile` | Paper and viewport dimensions, display and raster scales, and texture limits; see [the render contract](../../../../../vox-agents/src/newspaper/contracts/render.ts) |
| `RenderBundle` | Export manifest with strip sizes, offsets, and action rectangles; see [the render contract](../../../../../vox-agents/src/newspaper/contracts/render.ts) |

## Layout and export

The paper fits its host up to 1200 CSS pixels, including margins and the scrollbar gutter. The shared width and margin rules live in [the shared layout](../../../../../vox-agents/src/newspaper/renderer/layout.ts). At 760 CSS pixels and below, stories stack; most [designs](designs.md#rendering-constraints) pair briefs above that width while keeping each story in one column.

For the game, `computeRenderProfileForView` turns the reader's window and zoom into a profile. The default profile uses raster scale 2 and texture limits of 4096 by 2048. A normal export accepts raster scale 1 or 2 and texture edges up to 4096, with height divisible by four. Capture uses a fixed viewport height and includes the whole section, so a height change alone can reuse the export.

The browser reader and exporter both call `mountReader` in [the reader mount](../../../../../vox-agents/newspaper/src/reader/mount.ts). The exporter waits for settled fonts and images, then measures the masthead and each page through separate bridge calls. It captures their strips through Chromium's DevTools Protocol and records one click rectangle per rendered link fragment, so a wrapped link keeps separate targets and actions can cross strip boundaries. Node assembles the manifest and writes uncompressed BGRA textures from PNG bytes in memory. The optional BC1 format uses the bundled texconv. See [designs](designs.md#add-or-change-a-design) to change the shared appearance.

## Read an issue inside the portal

The portal's [Newspaper page](../../ui.md#newspaper) shows an issue with `issue.html`, a page with the reader alone. Its source is `vox-agents/newspaper/src/app/issue.ts`.

| Query of `/newspaper/issue.html` | Meaning |
| --- | --- |
| `paper` | The encoded API path of the paper, such as `/api/newspaper/game/papers/0`. Any other address is refused. |
| `issue` | The issue ID. |
| `item` (optional) | The article to scroll to. |
| `still` (optional) | Shows the front page as a picture that takes no input, for the cover beside the issue list. |

The page tells the portal through window messages when the issue is ready (`newspaper-ready`), when the person presses Escape (`newspaper-close`), and when it cannot show the issue (`newspaper-error`). Links that only Civ V can follow become plain text. Votes and the reading position stay in the browser tab and are not sent to the server.

## Service and cache

The reader and export endpoints are loopback-only. `POST /api/newspaper/export` accepts an issue document and returns a cache entry with its key and bundle. **Show newspaper** also uses [the game delivery client](../../../../../vox-agents/src/newspaper/game-delivery.ts) to prepare the game view, deliver the bundle, and wait for the game to accept it. The service queues exports; a disk cache hit needs no browser and can finish during warmup because warmup runs in the browser's own queue. Shutdown waits for accepted work in both queues.

Warmup keeps a usable export page open. A different viewport, raster scale, or reader URL opens a new page, and the next browser operation replaces a crashed page. Each screenshot times out after 30 seconds, and a failed render discards its page. The browser is released after two idle minutes.

The cache is `data/newspaper-cache/` under Vox Agents' runtime tree. It pins the last delivery the game accepted, which may still be waiting to draw, and writes that key to `viewer.txt` in the cache folder, so eviction honors the pin after a Vox Agents restart. It evicts least recently used unprotected bundles toward 256 MiB. Keys cover the saved issue, reader build and assets, render profile, texture format, and schema and renderer versions. Only a cache miss needs installed Edge or Chrome, in that order.

`npm run build:newspaper` builds MCP first, then type-checks and rebuilds `dist-newspaper`, including the packaged Steam-Press Broadsheet sample from the ordinary fixture. The source preview serves mockups and recordings for the browser; game Debug delivery uses that packaged sample. The installer ships the reader, runtime catalogue, sample, and converter. Acquiring texconv is a separate step.

## Run the tests

Run these commands from the repository root; each builds MCP first. `npm run test:newspaper` runs focused in-process checks, and `npm run type-check:newspaper` checks browser types. `npm run test:newspaper:browser` builds the reader before the suite and needs installed Edge or Chrome; the texconv comparison needs `npm run acquire:texconv`. Cases skip when a dependency is missing. Use `npm run build:all` and `npm run test:all` for broader checks.

[The Lua reader test](../../../../../scripts/tests/newspaper-reader.lua) covers deterministic native controls. Install the [Lua 5.1 interpreter](../../../distribution/setup.md#lua-51-interpreter), then run `lua51 scripts/tests/newspaper-reader.lua` from the repository root. In Civilization V, change the window width and UI scale, open an issue with a long wrapped link, use votes, switch tabs, and confirm that reading state and the missing-texture fallback behave as expected.
