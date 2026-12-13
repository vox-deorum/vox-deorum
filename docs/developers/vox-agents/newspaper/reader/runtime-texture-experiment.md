# Loading generated textures during play

**In one VP + EUI DX11 session on November 13, 2026, a UI image control loaded newly generated DDS files by absolute path during play.** The user confirmed the images visually. The probe, generator, and assets were removed, so current code cannot reproduce the tested colors, timeout, or negative cases. Treat the format details below as historical facts.

## What was tested

A temporary Lua/XML panel showed a reference beside a candidate image. An external process wrote 256 by 256 opaque DXT1 files with one mip while the game ran. The red checks, cyan and magenta stripes, and green diagonals served only to distinguish fresh pixels from a retained image.

| Setup | Observed result |
| --- | --- |
| Replace a displayed registered file, then set the same name | Old pixels remained. |
| Unload that control, then set the same name | New pixels appeared. |
| Replace another registered file before its first display | New pixels appeared on first display. |
| Request a new file inside the mod folder by bare filename | The file was not found. Lua error handling did not prevent a modal Texture Load Error, which blocked the bridge request past its 15-second timeout. |
| Request the same file by absolute path after dismissing the error | New pixels appeared. |
| Request a new file outside the mod folder by absolute path on the first call | New pixels appeared, with no basename attempt or VFS registration. |

The absolute calls used unload then set, Windows drive-qualified paths with forward slashes, including a path with spaces and an apostrophe. The outside file was on another drive, was created after load, and had no manifest entry.

The bridge's raw Lua execution context had no `ContextPtr`, `Controls`, or `UIManager`, so the experiment sent Lua events to an already loaded UI context that owned the image control.

## Production follow-up

The production path writes validated DDS bundles to [the export cache](../../../../../vox-agents/src/newspaper/export/cache.ts) before delivery and sends resolved cache paths. [The Lua reader](../../../../../civ5-mod/UI/Newspaper/VoxDeorumNewspaper.lua) checks each path through `Game.IsNewspaperTextureAvailable` before calling `SetTexture()`, uses native text and controls when a texture cannot be drawn, and unloads textures as controls are released. The DLL validator behind that check confirms cache confinement and a single-level DXT1 or BGRA header; it does not upload pixels. Issues stay in MCP records separate from the bundle cache, so export can regenerate textures from a saved issue and the reader resolves the bundled paths.

## Limits

The test covered one renderer (`CivilizationV_DX11`; the VP build was not recorded), one texture size, and one encoding. It did not establish PNG/JPEG loading, URLs, encoded image strings, in-memory pixel buffers, relative paths, other renderers, or support across VP versions. Revisiting the first image, reopening the panel, save reloads, game restarts, memory use, large archives, and nonexistent paths were untested. Unload then set refreshed one control; global cache eviction and VFS rescanning were not tested. Do not use this probe to promise save portability, retention after eviction, or archive-scale memory.
