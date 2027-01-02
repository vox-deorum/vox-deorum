# civ5-mod: Overview

`civ5-mod` is the Civilization V mod layer that sits on top of the [civ5-dll](../civ5-dll/overview.md). Published as **"(5) Vox Deorum"**, it is the Lua, SQL, and XML package that turns on the DLL's channel and adds the in-game surfaces players use. It has no C++ of its own.

This page is for developers finding the package and tracing activation. The [in-game UI guide](ui.md) covers the contexts and seat resolution, and [Lua hooks](lua-hooks.md) covers the runtime event flow.

```mermaid
flowchart TD
    D["Dependencies<br/>Community Patch, Vox Populi, EUI compatibility"] --> M["(5) Vox Deorum<br/>Lua, SQL, XML package"]
    M --> A["OnModActivated<br/>four database scripts"]
    A --> O["IPC_CHANNEL and EVENTS_* set"]
    O --> S["Connection service live<br/>named pipe to the Bridge Service"]
    M --> E["Entry points<br/>one map script, eight UI addins"]
    E --> I["In-game surfaces<br/>human control, diplomacy, deals, newspaper, portal row"]
    E --> L["Lua addins<br/>observer relay, leave notice"]
    M --> R["Reference tooltips<br/>included on demand"]
```

## Package and dependencies

`VoxDeorum.modinfo` is the manifest. It names every shipped file, the database scripts that run on activation, and the entry points the game loads. The mod declares three dependencies, and all three must already be active when it activates.

| Dependency | Why it is required |
| --- | --- |
| **Community Patch** | Supplies the modified gamecore; the mod's options and hooks mean nothing without it. |
| **(2) Vox Populi** | The rules overhaul that the mod's database edits and UI assume. |
| **(3a) VP - EUI Compatibility Files** | The seat-resolution work in [ui.md](ui.md) lives partly in files that ship with EUI. |

Sources are grouped by responsibility. Each screen folder keeps its XML and Lua together, along with its transport module and mock driver when it has them, and `UI/Shared/` holds helpers used across screens. The native overrides, `LeaderHeadRoot` and `ExitConfirm.lua`, sit directly under `UI/`. The manifest lists full paths, while Lua includes use VFS module names, such as `VoxDeorumSeat`.

## How it loads

Loading follows the standard Civ V mod lifecycle, declared in `VoxDeorum.modinfo`.

| Stage | What happens |
| --- | --- |
| 1. Enable | The player enables **"(5) Vox Deorum"** in the game's MODS menu. |
| 2. Activate | `OnModActivated` runs four `UpdateDatabase` scripts in order: `SQL/VoxDeorum_Options.sql`, `Text/VoxDeorum_Text.xml`, `Text/VoxDeorum_Text.sql`, and `XML/VoxDeorum_Notifications.xml`. Activation sets `IPC_CHANNEL` and the `EVENTS_*` options, so the connection service comes alive when the game starts. |
| 3. Start | The entry points take effect. The `MapScript` entry point, `Mapscripts/Vox_Deorum.lua`, registers `Vox_Deorum`, shown as **Vox Deorum (Communitu_79a v3.3.0)**; it generates the world only when selected for a game. Eight `InGameUIAddin` entries load into the UI runtime: six point at an XML context (human panel, human trigger, diplomacy panel, newspaper, deal screen, portal row) and each context pulls in its Lua, while `Lua/VoxDeorumTest.lua` and `Lua/VoxDeorumLeaveGame.lua` are standalone Lua addins. `Lua/VoxDeorumReference.lua` has no entry point; the MCP server includes it with the `client` script target when it first asks for tooltips. |

The manifest and `deploy.bat` define the packaging details.

| Packaging detail | Rule |
| --- | --- |
| Manifest flags | `AffectsSavedGames=1`; single-player, multiplayer, and hot-seat are supported. |
| VFS files | `import="1"` exposes files the game resolves by name, such as shared Lua, the reference tooltip script, the map script, and the native `LeaderHeadRoot` and `ExitConfirm.lua` overrides. |
| Import exceptions | `UI/Newspaper/VoxDeorumNewspaper.xml` uses `import="1"` even though it is an `InGameUIAddin` context. `UI/Portal/VoxDeorumPortalMenu.xml` also uses `import="1"`, because `vox-agents/scripts/KeepModsActive.lua` loads it by name into the main menu. The other entry-point XML contexts, database files, and the standalone Lua addins (`Lua/VoxDeorumTest.lua`, `Lua/VoxDeorumLeaveGame.lua`, which an `InGameUIAddin` entry names directly) use `import="0"`. |
| File hashes | `deploy.bat` runs `update_md5.py` to refresh the manifest hashes and aborts if that step fails. Never edit MD5s by hand. |
| Local install | The script copies into the current user's Documents folder at `My Games\Sid Meier's Civilization 5\MODS\(5) Vox Deorum` for in-game testing. It skips top-level `.bat` files and removes the legacy `(1b) Vox Deorum` folder. |
| Load order | The game loads mods alphabetically by folder name, so the folder must sort after (3a) for the mod's `LeaderHeadRoot` override to win. |

## What the mod adds

| Addition | Source | What it does |
| --- | --- | --- |
| Gamecore options | `SQL/VoxDeorum_Options.sql` | Turns on `IPC_CHANNEL` (the connection service's named-pipe link to the Bridge Service) and the whole `EVENTS_*` family (the game-event stream the DLL forwards out). The modified DLL ships with them dormant, so **without the mod loaded, the connection service has nothing to do.** See the [DLL overview](../civ5-dll/overview.md). |
| Custom flavors | `SQL/VoxDeorum_Options.sql` | Registers `FLAVOR_MOBILIZATION` for city specialization and the five tactical flavors that steer tactical search: `FLAVOR_RISK`, `FLAVOR_OCCUPATION`, `FLAVOR_ATTRITION`, `FLAVOR_HOLD_CITY`, and `FLAVOR_HOLD_GROUND`. |
| Research map script | `Mapscripts/Vox_Deorum.lua` | A tuned copy of the community **Communitu_79a v3.3.0** map generator with fixed research parameters. See [the map script](lua-hooks.md#the-map-script). |
| Observer addin | `Lua/VoxDeorumTest.lua` | Loads into the running game's UI context, subscribes to the observer events Vox Deorum pushes into the game, and forwards render-time UI events back out. See [Lua hooks](lua-hooks.md). |
| Leave notice | `Lua/VoxDeorumLeaveGame.lua` and the `UI/ExitConfirm.lua` override | Reports when the player leaves the game for the main menu, another save or the desktop. See [the leave notice](lua-hooks.md#the-leave-notice). |
| Reference tooltips | `Lua/VoxDeorumReference.lua` | A VFS Lua module that registers `VoxDeorumReferenceTooltips` when the MCP server includes it with the client script target, so the MCP server can read the game's own tooltips for units, buildings, technologies, and projects. See [the reference tooltips script](lua-hooks.md#the-reference-tooltips-script). |
| Human-control surface | `UI/HumanControl/VoxDeorumHumanPanel` and `UI/HumanControl/VoxDeorumHumanTrigger` | Lets a human play the strategist role. The trigger fills the native end-turn button slot while a decision is pending, and the panel renders the choices a decision request carries. See [human control](../vox-agents/agents/strategists/human-control.md) and [in-game UI](ui.md#custom-contexts). |
| Diplomacy panel | `UI/Diplomacy/VoxDeorumDiploPanel`, `UI/Diplomacy/VoxDeorumConverse.lua`, and the `UI/LeaderHeadRoot` override | The conversation panel, with its own transport module, mock driver, and XML. The Converse launcher and the `LeaderHeadRoot` override add the Converse button that opens the conversation from the leader screen. See [diplomacy-panel.md](diplomacy-panel.md) and [diplomacy.md](../diplomacy.md) for the round trip across the whole stack. |
| Deal screen | `UI/Deals/VoxDeorumDealScreen` | The trade editor wrapper, with its own transport module, mock driver, and XML. See [deal-screen.md](deal-screen.md). |
| Newspaper | `UI/Newspaper/VoxDeorumNewspaper` and its archive and data helpers | Adds the Newspaper menu entry, native issue list, and scrollable reader. See [in-game newspaper reader](../vox-agents/newspaper/reader/in-game.md#newspaper). |
| Portal row | `UI/Portal/VoxDeorumPortalMenu` | Adds **VOX DEORUM** to the Esc menu and the main menu, which opens the portal in the browser. See [the portal row](ui.md#the-portal-row). |
| Text | `Text/VoxDeorum_Text.xml` | Localization for human control (`TXT_KEY_VD_HUMAN_*`), deals (`TXT_KEY_VD_DEAL_*`), diplomacy (`TXT_KEY_VD_DIPLO_*` and `TXT_KEY_VD_CONVERSE*`), the newspaper (`TXT_KEY_VD_NEWSPAPER_*`), and the portal row (`TXT_KEY_VD_PORTAL_*`). Also defines `TXT_KEY_VD_ACTION_UNAVAILABLE_STRATEGIST_TT` for native actions disabled in human-strategist mode. |
| Vanilla opinion phrases | `Text/VoxDeorum_Text.sql` | Overwrites four vanilla diplomacy opinion phrases (`TXT_KEY_SPECIFIC_DIPLO_STRING_1`, `_1_SELF`, `_2`, `_2_SELF`). |
| Native notifications | `XML/VoxDeorum_Notifications.xml` | Registers `NOTIFICATION_VOX_DEORUM_DIPLOMACY` and `NOTIFICATION_VOX_DEORUM_NEWSPAPER`. Clicking one opens the corresponding conversation or issue. |
