# civ5-mod: Overview

`civ5-mod` is the Civilization V mod layer that sits directly on top of the [civ5-dll](../civ5-dll/overview.md). The DLL is the C++ gamecore that can talk to the outside world, and the mod is the Lua, SQL, and XML package that turns that capability on and adds the in-game surfaces players use. The mod is published as **"(5) Vox Deorum"** and has no C++ of its own. It is an ordinary Civ V mod that the game's mod system loads, consisting of database edits, a map script, two standalone Lua addins, a reference tooltip script included on demand, and a set of in-game UI contexts.

This page is for developers meeting the mod for the first time. It covers what the mod adds, how the game loads it, and which page to read next for each part.

```mermaid
flowchart TD
    D["Dependencies<br/>Community Patch, Vox Populi, EUI compatibility"] --> M["(5) Vox Deorum<br/>Lua, SQL, XML package"]
    M --> A["OnModActivated<br/>four database scripts"]
    A --> O["IPC_CHANNEL and EVENTS_* set"]
    O --> S["Connection service live<br/>named pipe to the Bridge Service"]
    M --> E["Nine entry points<br/>one map script, eight UI addins"]
    E --> I["In-game surfaces<br/>human control, diplomacy, deals, newspaper, portal row"]
    E --> L["Lua addins<br/>observer relay, leave notice"]
    M --> R["Reference tooltips<br/>included on demand"]
```

## Package and dependencies

The mod declares three dependencies. All three must already be active by the time it activates.

| Dependency | Why it is required |
| --- | --- |
| **Community Patch** | Supplies the modified gamecore; the mod's options and hooks mean nothing without it. |
| **(2) Vox Populi** | The rules overhaul that the mod's database edits and UI assume. |
| **(3a) VP - EUI Compatibility Files** | The seat-resolution work in [ui.md](ui.md) lives partly in files that ship with EUI. |

`VoxDeorum.modinfo` is the manifest. It names every shipped file, the database scripts that run on activation, and the nine entry points the game loads.

Sources are grouped by responsibility. Each screen folder keeps its XML and Lua together, along with its transport module and mock driver when it has them, and `UI/Shared/` holds helpers used across screens. The native overrides, `LeaderHeadRoot` and `ExitConfirm.lua`, sit directly under `UI/`. The manifest lists full paths, while Lua includes keep their VFS module names, such as `VoxDeorumSeat`.

## What the mod adds

Beyond arming the DLL, the mod ships a research map script, two standalone Lua addins, a reference tooltip script, five in-game surfaces, and the text and data they need.

| Addition | Source | What it does |
| --- | --- | --- |
| Gamecore options | `SQL/VoxDeorum_Options.sql` | Turns on `IPC_CHANNEL` (the connection service's named-pipe link to the Bridge Service) and the whole `EVENTS_*` family (the game-event stream the DLL forwards out). The modified DLL ships with them dormant, so **without the mod loaded, the connection service has nothing to do.** |
| Custom flavors | `SQL/VoxDeorum_Options.sql` | Registers `FLAVOR_MOBILIZATION` for city specialization and the five tactical flavors that steer tactical search: `FLAVOR_RISK`, `FLAVOR_OCCUPATION`, `FLAVOR_ATTRITION`, `FLAVOR_HOLD_CITY`, and `FLAVOR_HOLD_GROUND`. |
| Research map script | `Mapscripts/Vox_Deorum.lua` | A tuned copy of the community **Communitu_79a** map script (a Communitas-lineage generator) with its parameters fixed so Vox Deorum studies run on consistent terrain. It is the mod's `MapScript` entry point. |
| Observer addin | `Lua/VoxDeorumTest.lua` | Loads into the running game's UI context, subscribes to the observer events Vox Deorum pushes into the game, and forwards render-time UI events back out. See [Lua hooks](lua-hooks.md). |
| Leave notice | `Lua/VoxDeorumLeaveGame.lua` and the `UI/ExitConfirm.lua` override | Reports when the player leaves the game for the main menu, another save or the desktop. See [Lua hooks](lua-hooks.md#the-leave-notice). |
| Reference tooltips | `Lua/VoxDeorumReference.lua` | A VFS Lua module that registers `VoxDeorumReferenceTooltips` when the MCP server includes it with the client script target. The MCP server calls it through the bridge to read the game's own tooltips for units, buildings, technologies, and projects. See [Lua hooks](lua-hooks.md#the-reference-tooltips-script). |
| Human-control surface | `UI/HumanControl/VoxDeorumHumanPanel` and `UI/HumanControl/VoxDeorumHumanTrigger` (each a paired `.lua` and `.xml`) | Lets a human play the strategist role. The trigger fills the native end-turn button slot while a decision is pending, and the panel renders the choices a decision request carries. See [human control](../vox-agents/agents/strategists/human-control.md). |
| Diplomacy panel | `UI/Diplomacy/VoxDeorumDiploPanel`, `UI/Diplomacy/VoxDeorumConverse.lua`, and the `UI/LeaderHeadRoot` override | The conversation panel, with its own transport module, mock driver, and XML. The Converse launcher and the `LeaderHeadRoot` override add the Converse button that opens the conversation from the leader screen. See [diplomacy-panel.md](diplomacy-panel.md) and [diplomacy.md](../diplomacy.md) for the round trip across the whole stack. |
| Deal screen | `UI/Deals/VoxDeorumDealScreen` | The trade editor, with its own transport module, mock driver, and XML. See [deal-screen.md](deal-screen.md). |
| Newspaper | `UI/Newspaper/VoxDeorumNewspaper` and its archive and data helpers | Adds the Newspaper menu entry, native issue list, and scrollable reader. See [in-game UI](../vox-agents/newspaper/reader/in-game.md#newspaper). |
| Portal row | `UI/Portal/VoxDeorumPortalMenu` | Adds **VOX DEORUM** to the Esc menu and the main menu, which opens the portal in the browser. See [in-game UI](ui.md#the-portal-row). |
| Text | `Text/VoxDeorum_Text.xml` | Localization for human control (`TXT_KEY_VD_HUMAN_*`), deals (`TXT_KEY_VD_DEAL_*`), diplomacy (`TXT_KEY_VD_DIPLO_*` and `TXT_KEY_VD_CONVERSE*`), the newspaper (`TXT_KEY_VD_NEWSPAPER_*`), and the portal row (`TXT_KEY_VD_PORTAL_*`). Also defines the tooltip for native actions disabled in human-strategist mode. |
| Vanilla opinion phrases | `Text/VoxDeorum_Text.sql` | Overrides four vanilla diplomacy opinion phrases. |
| Native notifications | `XML/VoxDeorum_Notifications.xml` | Registers types for diplomacy outcomes and new newspaper issues. Clicking one opens the corresponding conversation or issue. |

## How it loads

Loading follows the standard Civ V mod lifecycle, declared entirely in `VoxDeorum.modinfo`.

| Stage | What happens |
| --- | --- |
| 1. Enable | The player enables **"(5) Vox Deorum"** in the game's MODS menu. |
| 2. Activate | `OnModActivated` runs four `UpdateDatabase` scripts in order: `SQL/VoxDeorum_Options.sql`, `Text/VoxDeorum_Text.xml`, `Text/VoxDeorum_Text.sql`, and `XML/VoxDeorum_Notifications.xml`. Activation sets `IPC_CHANNEL` and the `EVENTS_*` options, so the connection service comes alive when the game starts. |
| 3. Start | The nine entry points take effect. The map script generates the world, and eight `InGameUIAddin` entries load into the UI runtime. Six of the eight point at an `.xml` context (the human panel, human trigger, diplomacy panel, newspaper reader, deal screen, and portal row), and each context pulls in its Lua. `VoxDeorumTest.lua` and `VoxDeorumLeaveGame.lua` are standalone Lua addins with no XML. `VoxDeorumReference.lua` has no entry point; the MCP server includes it with the client script target when it first asks for tooltips. |

The manifest and the deploy scripts together define the packaging details.

| Packaging detail | Rule |
| --- | --- |
| Saved games | The mod is marked as affecting saved games. |
| Supported modes | Single-player, multiplayer, and hot-seat. |
| VFS files | `import="1"` exposes files the game resolves by name, such as shared Lua, the reference tooltip script, the map script, and the native `LeaderHeadRoot` and `ExitConfirm.lua` overrides. |
| Files loaded by the manifest | `import="0"` covers the database actions and XML contexts loaded by entry points. A context that is also loaded by name needs `import="1"`, such as `VoxDeorumPortalMenu.xml`, which the main menu loads. An addin can also load Lua directly by path, as `VoxDeorumTest.lua` shows. |
| File hashes | `deploy.bat` runs `update_md5.py` to refresh the manifest hashes and aborts if that step fails. |
| Local install | The script copies into the current user's Documents folder at `My Games\Sid Meier's Civilization 5\MODS\(5) Vox Deorum` for in-game testing. It skips top-level batch scripts. |
| Load order | The game loads mods alphabetically by folder name, so the folder must sort after (3a) for the mod's `LeaderHeadRoot` override to win. |

## Where to start reading

| Start with | Why |
| --- | --- |
| `VoxDeorum.modinfo` | Dependencies, files, activation actions, and entry points. Read this first. |
| `SQL/VoxDeorum_Options.sql` | The few lines that arm the DLL's channel and event stream. |
| [Lua hooks](lua-hooks.md) | What the observer addin listens for and forwards, and the round trip between agents and in-game Lua. |
| [In-game UI](ui.md) | How these surfaces look from inside the game, including seat resolution in human-strategist mode. |
| [Diplomacy panel](diplomacy-panel.md) and [Deal screen](deal-screen.md) | The two interactive diplomacy screens. |
