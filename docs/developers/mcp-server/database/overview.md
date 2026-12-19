# mcp-server: Database

If you're tracing a rules lookup in the [MCP server](../overview.md), start with the [database manager](../../../../mcp-server/src/database/manager.ts). To explain what the Composite Bowman does, the server reads the Civilization V rules and text for the loaded mod set. By default that is the desktop game's cache. A headless game on Windows has its own [game data snapshot](#headless-game-data-snapshots) instead. The [knowledge store](../knowledge/overview.md) records what happened in a particular game.

The diagram shows the default path, with the desktop cache:

```mermaid
flowchart TD
    Cache["Desktop game cache<br/>rules and localizations"] --> Queries["Database queries<br/>summaries and full reports"]
    Cache --> Verify["Mapping check<br/>compare the cache with the game"]
    Game["Live game<br/>locale and table checksums"] --> Verify
    Verify -->|"match"| Context["Game context<br/>publish language and mappings"]
    Game -->|"tooltips for full reports"| Queries
```

On this path, the server opens the cache at startup so tools can read rules data before a game connects. Separately, it verifies the ID mappings before advertising the game to clients. A headless snapshot works the other way around: tools read nothing from it until its mapping check passes. Some queries also call the live game for tooltips or to check whether the game enables the tactical **flavors**, a set of AI preferences.

## Two read-only databases

On the default path, Civilization V puts the files in `My Games/Sid Meier's Civilization 5/cache/` under its Documents folder. The [MCP configuration guide](../configuration.md#finding-the-games-database-files) explains how the server finds that folder and how to override it with `database.documentsPath`.

| File | Holds |
| --- | --- |
| `Civ5DebugDatabase.db` | Game rules, including units, buildings, technologies, policies, and strategies. |
| `Localization-Merged.db` | Text keyed by `TXT_KEY_*` for the locales in the cache. |

`DatabaseManager` opens both SQLite files read-only with Kysely over `better-sqlite3` and makes a test read from each.

### Waiting for the database files

This wait applies only to the default desktop path. With headless snapshots, startup opens no database, as the next section describes.

If either file cannot be opened or read, startup logs the SQLite error and retries every five seconds with no attempt limit. A missing file shows as `SQLITE_CANTOPEN` ("unable to open database file"), and a file the game is still writing can show as `SQLITE_NOTADB`. If it keeps retrying, start Civilization V with Vox Populi enabled and check that both files exist and are readable at the path the server uses.

### Headless game data snapshots

A [headless game](../../vox-agents/agents/strategists/game-session.md#game-data) does not use the desktop cache. Its host copies a build of the two files into its own snapshot folder, `temp\runs\VD-<host UUID>` on Windows or `temp/runs/VD-<host UUID>` on Linux, and the game's `VoxDeorumHost` value names that folder. When `database.gameDataPath` (or `DB_GAME_DATA_PATH`) is set, which `scripts\vox-deorum.cmd` does with the absolute path of `temp\runs` when its command includes `--headless`, and which the Linux launcher sets to the folder's absolute `temp/runs` for its services, the server reads only these snapshots:

1. Startup opens no database and does not wait for one. The MCP transport and Bridge connection start at once, and rules lookups report that game data is unavailable until a game connects.
2. On each DLL connection, before the mapping check, the knowledge manager reads `VoxDeorumHost` from the game's client Lua context through the Bridge. A value of the form `VD-<UUID>` selects `<gameDataPath>\VD-<UUID>`, and the server opens `Civ5DebugDatabase.db` and `Localization-Merged.db` there read-only. It never reads `temp\gamedata\current.json` or the desktop cache.
3. The mapping check then runs against those files on the same connection. Tools read nothing from the snapshot until the check passes. The server then publishes the readers, the mappings and the language together, so a query never mixes one host's rules with another host's text.
4. When the DLL disconnects, the server stops new external reads and advances the database generation at once, so no cached summary outlives the connection. It records the events already received with that snapshot's rules and text, then clears the mappings and closes the readers after queries already running finish. The host can delete its snapshot when the game ends. A crashed game that recovers reconnects with the same host and reopens the same snapshot.

Every connection is checked afresh, even when the server missed the exit before it. The Bridge sends the DLL status only when it changes, and neither event feed replays it. On reconnect after a feed drop, MCP refreshes the DLL status through the Bridge health check before asking the game anything. It treats a game found this way, or at startup, as a new connection. When the event pipe takes over from SSE without a drop, the connection stays open and keeps its snapshot. See [DLL-status events](../knowledge/events.md#dll-status-events) for the rest of what a new connection repeats.

| Connection | Outcome |
| --- | --- |
| The game has no `VoxDeorumHost`, such as a desktop game, or the value is not `VD-<UUID>` | Game data is unavailable. The server pauses the game, as for a rebuild failure. |
| The snapshot folder is missing, a file cannot be opened, or a file is not a game database | Same as above, with the folder and SQLite error in the log. The server closes the files, so the host can still delete the folder. |
| The DLL disconnects, or another connection starts, before the check finishes | The server drops that check without pausing or notifying clients. The next connection is checked against its own snapshot. |

Without the setting, the server reads the desktop cache as described above. On Linux, the launcher sets `DB_GAME_DATA_PATH` to `temp/runs`, and each host fills its snapshot from the shipped build under `temp/gamedata`.

## Localization and TXT_KEY resolution

**Text keys** such as `TXT_KEY_*` identify names and descriptions, even when embedded in a string. The server tries the selected language first. If the row is missing or its text is null, it tries English (`en_US`). If the English lookup also misses, it leaves the original key. An empty translation stays empty.

The default `database.language` is `auto`. It uses `en_US` at startup and follows the game's reported locale on each verified connection, including reconnects. If a verified game cannot report a locale, it uses `en_US`.

To choose a language, set `database.language` in `config.json` or set `DB_LANGUAGE`. A nonempty `DB_LANGUAGE` takes precedence. If the game reports a different locale from the explicit setting, the server logs a warning.

## Enum mappings

**Enum mappings** translate numeric IDs into readable labels. The database manager builds them from the tables in [`enumMappingTables`](../../../../mcp-server/src/database/manager.ts), such as `Units` and `Technologies`, and labels `-1` as `None`.

The mappings let reports name a unit and let action tools such as `set-research` and `set-policy` turn a name back into its ID. A stale cache can associate an ID with the wrong name.

### What the server verifies

When the [DLL](../../civ5-dll/overview.md) connects or reconnects, the [knowledge manager](../../../../mcp-server/src/knowledge/manager.ts) gets the game's locale and table checksums from [the Lua checksum script](../../../../mcp-server/lua/get-table-checksums.lua). The database manager compares row counts and checksums of `ID` and `Type` in ID order for the mapping tables.

The cache's English `TXT_KEY_POLICY_LEGALISM` entry is a separate check for Vox Populi text. The entry must be nonempty and differ from vanilla Legalism, which Vox Populi renames to Ceremony.

### Connection outcomes

- **Checksums unavailable or incomplete:** The server defers verification without requesting a pause.
- **Cache mismatch:** On the desktop path, the server reopens the two files once and checks again. For other database errors, the server skips that retry. A headless snapshot does not change during its game, so a mismatch there fails the check at once.
- **Rebuild fails:** The server clears the database-backed mappings, keeps the previous effective language, closes the previous game's store, and requests a pause. It withholds `GameSwitched` and `DLLConnected` and drops incoming game events after the store closes.
- **Verified:** The server publishes the mappings and language together. It sends `GameSwitched` when the game identity changes and to new clients joining a verified game.

If a rebuild fails, check the logged error and cache path. The server checks again when the DLL reconnects.

Each successful rebuild advances the **database generation**, a counter that tells database-query summaries and city building caches to refresh the next time they are used. Retiring a published headless snapshot advances it too. A database query that sees the generation change while it runs starts over, so its answer comes from one set of files, or reports that game data is unavailable until a game connects.

## Database query tools

These tools share [`DatabaseQueryTool`](../../../../mcp-server/src/tools/abstract/database-query.ts). Use the [tools guide](../tools.md#how-a-tool-is-built) to extend it.

### Query contract

| Input | Behavior |
| --- | --- |
| `Search` (optional string) | Fuzzy match against the summaries. |
| `MaxResults` (default 20) | Cap the result list before expanding any result. |
| `Detailed` (default false) | Return summaries, with full detail requested automatically when one result remains. Set to `true` to request full detail for all returned items. |

For example, `MaxResults: 1` can trigger full detail even without `Search`.

### Available tools

| Tool | What to look up |
| --- | --- |
| `get-technology` | Prerequisites and unlocks, including projects. |
| `get-policy` | Policy prerequisites, branch, and project unlocks. Skips policies whose `Help` is SQL `NULL`. |
| `get-building` | Building specifications and requirements. |
| `get-project` | Cost, prerequisites, required number of finished policy branches, era, unique civilization, victory, repeatability, and instance limits. |
| `get-civilization` | Leaders, traits, and unique abilities. |
| `get-unit` | Unit statistics, promotions, and upgrades. Lists Civilopedia entries and excludes barbarian-only units. |
| `get-economic-strategies`, `get-military-strategies` | Production and overall flavor weights from SQLite, with descriptions from JSON. See the [shared strategy tool](../../../../mcp-server/src/tools/databases/ai-strategy-tool.ts). |
| `get-flavors` | Descriptions from `flavors.json`, including the five tactical combat flavors when the live game enables them. |

`get-project` and the project unlock lists in full technology and policy reports exclude entries with `Cost = -1`. For example, Vox Populi's spaceship parts are built as units. A project without a policy requirement has `PrereqPolicy: null`; a technology or policy with no listed project unlocks has `ProjectsUnlocked: []`.

[`search-database`](../../../../mcp-server/src/tools/general/search-database.ts) takes `Keywords` (a string array) and `MaxResults` (default 10). It fuzzy-matches the summaries in the table, skipping the two strategy tools, and combines ranks with reciprocal rank fusion. If one tool's summaries fail to load, the search logs the error and returns matches from the other tools. Any other failure reaches the client as an MCP tool error, so it is not mistaken for an empty result.

### Game tooltips

For full reports from `get-unit`, `get-building`, `get-technology`, and `get-project`, the [tooltip helper](../../../../mcp-server/src/database/helpers/game-tooltips.ts) calls `VoxDeorumReferenceTooltips` in the [Vox Deorum mod](../../civ5-mod/lua-hooks.md#the-reference-tooltips-addin) through the [bridge](../bridge.md).

The tooltip in `Help` is the same for every player. Its prose uses the game's locale, which can differ from the database language. Known yield and resource icons become localized names, so text such as “+1 Production +1 Gold” keeps the meaning of each amount.

On `INVALID_FUNCTION`, the helper asks the mod to register the function with the `client` script target and retries once if that request succeeds.

### Failures

- In automatic single-result expansion, a failed full fetch keeps the summary. A failed or missing tooltip keeps the database `Help` text.
- With `Detailed: true`, the whole result fails if a full fetch throws or a required tooltip is unavailable. It returns `Count: 0`, `Items: []`, and `Error`.

## Where the details live

| Reference | Source or generator |
| --- | --- |
| [Main SQLite types](../../../../mcp-server/src/database/database.d.ts) | Generated by `kysely-codegen`. For a defined table disabled in `DB`, check the installed schema and uncomment only its entry. |
| [Localization SQLite types](../../../../mcp-server/src/database/localization.d.ts) | The `codegen` script in [mcp-server/package.json](../../../../mcp-server/package.json) regenerates only these types. |
| [Main cache schema index](../../../../mcp-server/docs/database/json/_index.json) | [Schema exporter](../../../../mcp-server/docs/database/export-schemas.js) for `Civ5DebugDatabase.db`. Run `node mcp-server/docs/database/export-schemas.js [database file] [output folder]` from the repository root; both arguments default to the Civ V cache and `json/`. |
| [Native enum maps](../../../../mcp-server/src/database/enums/) | Maintained by hand from enums in the DLL headers, mostly `civ5-dll/CvGameCoreDLLUtil/include/CvEnums.h`. Some come from other headers, such as `TradeableItems` from `CvDealClasses.h` and `SpyResult` from `CvEspionageClasses.h`. The database-backed mappings above are built at run time. |
| API reference | The `docs` script in `mcp-server/package.json` builds TypeDoc under `mcp-server/docs/api/`. |
