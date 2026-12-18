# Civ V Mod

The in-game mod assumes Vox Populi with EUI. See the [developer overview](../docs/developers/civ5-mod/overview.md).

## Deployment

**When a task is complete, run `deploy.bat`** from this folder. A Sloth worker in a copy skips this, since deploying from a copy is barred.

There is no separate build, lint, or test harness. Validate changes in Civ V; keep screen mock drivers beside their screens for FireTuner checks.

## Rules

- Register every shipped file by full relative path in `VoxDeorum.modinfo`. Use `import="1"` for VFS files, and `import="0"` for database files and XML loaded through an entry point. Database files also need an `UpdateDatabase` action. Point UI screen entries at XML and standalone addins at Lua.
- Never hand-edit manifest MD5s; `update_md5.py` owns them.
- Keep screen Lua and XML together with matching basenames in the feature's `UI/` folder. Put standalone addins in `Lua/`, shared UI Lua in `UI/Shared/`, and map scripts in `Mapscripts/`. Include shared files by VFS module name, without adding entry points for them.
- Indent Lua with tabs. Open Lua files with a purpose comment and XML contexts with a note on what they own and how they interact with native UI. Shared Lua modules use a global table with PascalCase public functions; use camelCase for locals and private functions, `m_` for module state, and UPPER_SNAKE_CASE for constants.
- Check the exposed bindings in `civ5-dll/CvGameCoreDLL_Expansion2/Lua/`; never invent Lua APIs. Guard optional engine bindings and use `pcall` for calls that may fail.
- For civ identity, use `VoxDeorumSeat.EffectiveSeat()` and `IsPureObserver()`. Network identity and notification recipients stay on the real `Game.GetActivePlayer()`. VP/EUI submodule files must never include `VoxDeorumSeat`; use a file-local `GetUIActivePlayerID()` there.
- For newspaper requests, use the effective reading seat and keep the context visible while waiting. Send new-issue notices to the real active player for the effective seat's own paper; pure observers get no notices.
- Register newspaper bridge functions only on `VoxDeorumNewspaperRegister` and clear pending requests on game initialization and load-screen close. Bridge callbacks must never touch controls or call `syncSeat`; validate, reply, and use `queueUi`.
- Keep a screen's mock as its final include. Use EUI fonts, colors, and corner button textures, and explain unusual anchors, stack growth, or native overrides in the XML.
- Put player-facing strings in `Text/VoxDeorum_Text.xml` under `Language_en_US` with `TXT_KEY_VD_*` keys. Group related keys with a usage comment. Hardcoded strings are for mocks and developer tools only.
- When a feature is unavailable, briefly name it and give the next step where the player encounters it. If the player can fix it in game, say how. If it requires session setup, point to the VD portal. Keep internal IDs and configuration examples in the player guide. Skip tooltips that repeat the message.
