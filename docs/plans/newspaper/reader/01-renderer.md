# Plan 1: renderer checks in the game

The browser reader and the in-game viewer work. This plan covers broader checks with real issues and one installation measurement. The [renderer guide](../../../developers/vox-agents/newspaper/reader/renderer.md) and [in-game reader](../../../developers/vox-agents/newspaper/reader/in-game.md) describe the current behavior.

## Acceptance with real issues

Published issues open from the game's **Newspaper** menu. No developer control selects a render profile or DDS format yet, so check 2 needs one. Record the VP build, DLL revision, DX renderer, resolution, UI scaling, render profile, and DDS format with the observations. Record visual confirmation separately from delivery acknowledgements.

1. Check actual domestic, trade, and foreign stories, long names, variable article lengths, evidence tables, and continuing coverage. Verify city and screen links against the loaded game and confirm unavailable targets produce a brief message.
2. Compare the supported layouts at 1280 by 720, 1920 by 1080, and 2560 by 1440, with representative paper widths and zoom levels. Check small text, clipping, header/content alignment, and matching click targets for wrapped links. An action crossing a strip seam must remain one action. Compare raster scales 1 and 2, and choose BC1 or uncompressed BGRA for supported profiles from the game results.
3. Check section changes, shared votes and clearing votes, article detail and return, and preservation of the active page and reading positions. Exercise wheel scrolling over links and votes with long issues.
4. Check Escape, resizing, and ordinary game popups. Determine whether connection messages need explicit pumping while the reader is open.
5. Reopen a cached issue with VD stopped, then test native text and basic actions after removing that closed issue's cache. The fallback must work without a modal texture error. Exercise missing, unreadable, and invalid DDS files through the loader safeguard.
6. Reopen repeatedly and check texture/cache growth, image-control release on close, and retention of the delivered bundle across backend restarts and cache eviction.

Fold verified behavior and supported limits into the renderer guide, then remove the corresponding checks here.

## Installation measurement

Build full installers with and without the newspaper payload, using the same packaging settings, and measure the difference in compressed installer size and installed size. Check the result against the [roadmap's](../implementation.md#remaining-work) 30 MiB budget. Refresh it when supported designs or assets change.
