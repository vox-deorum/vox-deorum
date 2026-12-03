# Newspaper reader and renderer

The reader lays out a completed issue for the browser and captures that layout as textures for Civilization V. Open `/newspaper/` on the Vox Deorum server or [start the source preview](replay.md#open-a-recording-in-the-browser-reader) to read a sample. Both viewers use scrollable pages with tabs, links, and votes.

## Show an issue in the game

Use the game's **Newspaper** menu to open [published issues](live.md). To test delivery with the packaged sample:

1. Load Civilization V with the current Vox Deorum mod and an active civilization seat. A pure observer needs a seat override to receive the sample.
2. In a source checkout, build the reader with `npm run build:newspaper -w vox-agents`. A fresh capture uses installed Microsoft Edge or Chrome, in that order.
3. On the Vox Deorum **Debug** page, choose **Show newspaper**. It exports the packaged Steam-Press Broadsheet sample for the current seat and reports success once the game acknowledges opening it.

Scroll to the masthead to switch sections. Closing an article or resizing returns to the paper. Closing the paper returns to the issue list. Use the `VoxDeorumNewspaperOpen` Lua event in FireTuner to reopen the last debug sample. The game preserves the reader's section, scroll position, and votes and can reopen a delivery without the renderer.

The Lua reader in `civ5-mod/UI/Newspaper/` uses `Game.IsNewspaperTextureAvailable` to validate DDS textures and can fall back to native text and controls. A missing section tab falls back to a native masthead and tabs while keeping available article textures. If the seat or window changes during export, choose **Show newspaper** again. For an invalid view, update the mod and reload the game. Delivery and acknowledgement are handled in `src/newspaper/game-delivery.ts`.

## Supply a completed issue

See `newspaper/fixtures/` for completed issues. Keep each article ID on exactly one page. Use typed inline nodes for links, such as a city, a game screen, or an earlier article. The issue saves the renderer family and any overrides for color, type, and ornament so reopening uses the same appearance. The family fills in omitted values, and `renderer/validation.ts` checks asset roles.

| Contract | Purpose |
| --- | --- |
| `IssueDocument` | Receiver, cutoff, ordered pages, typed articles, and presentation; see `contracts/issue.ts` |
| `ReaderState` | Section, scroll positions, and votes saved by the host; see `contracts/reader.ts` |
| `RenderProfile` | Paper and viewport dimensions, display and raster scales, and texture limits; see `contracts/render.ts` |
| `RenderBundle` | Export manifest with strip sizes, offsets, and action rectangles; see `contracts/render.ts` |

## Layout and export

The paper fits its host up to 1200 CSS pixels, including margins and the scrollbar gutter. The shared width and margin rules live in `renderer/layout.ts`. At narrower widths the stories stack; most [designs](designs.md#rendering-constraints) pair briefs above 760 CSS pixels while keeping each story in one column.

For the game, `displayScale` converts between CSS and physical pixels. Raster scale controls texture resolution (default 2, with a 4096 by 2048 pixel texture limit). A change to the game window's height alone can reuse the export because capture uses a fixed viewport height and includes the entire section.

The browser reader and exporter both call `mountReader` in `newspaper/src/reader/`. Once fonts and images are ready, the exporter captures the masthead and tabs separately from the page strips through Chromium's DevTools Protocol. It measures action rectangles from the same layout, so each line of a wrapped link gets its own rectangle and actions can cross strip boundaries. Node writes the game's uncompressed BGRA textures directly from PNG bytes in memory. The optional BC1 format uses the bundled texconv converter. See [designs](designs.md#add-or-change-a-design) to change the shared appearance.

## Service and cache

The loopback endpoint `POST /api/newspaper/export` accepts an issue document and returns its cache key and bundle. **Show newspaper** also delivers the bundle and waits for the game to acknowledge it. The service queues exports and deliveries. Browser warmup and capture share a separate queue, so a disk cache hit can finish during warmup. Shutdown finishes accepted work in both queues.

Warmup keeps any usable export page open. A capture with a different viewport, raster scale, or reader URL opens a new page. The next browser operation also replaces a crashed page. Each screenshot has a 30-second timeout, and a failed render discards the page. The browser and its vote icon cache are released after two idle minutes. While the browser is open, the worker can copy matching vote icon textures into new bundles.

The default disk cache is `vox-agents/data/newspaper-cache/`. Keys depend on the saved issue, reader build and assets, render profile, texture format, and schema and renderer versions. The cache evicts least recently used bundles toward a target of 256 MiB and protects the last acknowledged game delivery across restarts.

`npm run build:newspaper -w vox-agents` type-checks and rebuilds `dist-newspaper`, including the Steam-Press Broadsheet `sample.json`. The installer ships the reader, runtime catalogue, sample, and converter. Export uses the browser already installed on the system.

## Run the tests

From a fresh checkout, build MCP first with `npm run build -w mcp-server`. Run focused in-process checks from the repository root with `npm test -w vox-agents -- tests/mock/newspaper`. To check browser types separately, run `npm run type-check:newspaper -w vox-agents`.

For browser layout, replay controls, and export checks, build with `npm run build:newspaper -w vox-agents` and run `npm run test:newspaper:browser -w vox-agents`. The suite needs installed Edge or Chrome. The texconv comparison also needs the converter from `npm run acquire:texconv -w vox-agents`. Cases skip when a required dependency is missing. For broader checks, run `npm run build:all` and `npm run test:all`.

Use [Plan 1's game checks](../../../plans/newspaper/implementation/01-renderer.md) to verify layout, link alignment, votes, and reading state in Civilization V. Try different resolutions and UI scales, and include issues with varied story lengths. A delivery acknowledgement confirms that the reader opened; inspect appearance and interaction in the game.
