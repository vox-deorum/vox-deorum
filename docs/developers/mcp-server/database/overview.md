# mcp-server: Database

This page is for a developer new to the [MCP server](../overview.md). It covers where the server gets Civilization V's rules data, how numeric IDs and text keys become readable names, and how the database-query tools answer an agent. The implementation lives in `mcp-server/src/database/`.

The game database holds the static rules of the game: every unit, building, technology, project, policy, belief, resource, and AI strategy that Civilization V (with the Vox Populi mod) defines. When an agent asks "what does the Composite Bowman do?" or "what does this economic strategy weight?", the answer comes from here. The [knowledge store](../knowledge/overview.md) records what happens in one game; this page covers the rules every game shares.

```mermaid
flowchart TD
    Files["Game cache files<br/>rules and localized text"] --> Manager["DatabaseManager<br/>read-only connections"]
    Game["Live game<br/>locale and table checksums"] --> Check{"Mappings match?"}
    Manager --> Check
    Check -->|"yes"| Ready["Language and mappings live"]
    Check -->|"no, after one reopen"| Paused["Mappings cleared<br/>game paused, events dropped"]
    Ready --> Tools["Database-query tools<br/>summaries and full reports"]
    Tools --> Agent["Agent"]
```

| Stage | Behavior |
| --- | --- |
| Open | Both cache files are located under the Documents folder and opened read-only. |
| Verify | On each [DLL](../../civ5-dll/overview.md) connection, the cache's table checksums and Vox Populi text are checked against the live game before any mapping is published. |
| Translate | `TXT_KEY_*` values become text in the selected language, and numeric IDs become names. |
| Answer | A database-query tool returns cached summaries or full reports, adding game tooltips for units, buildings, technologies, and projects. |

## Two read-only databases

Civilization V builds its rules into SQLite. When the game loads, it writes a debug copy plus a merged localization database into its cache directory, `My Games/Sid Meier's Civilization 5/cache/` under the user's Documents folder. The MCP server opens both read-only through [Kysely](https://kysely.dev) over `better-sqlite3`.

| Database | File | Holds |
| --- | --- | --- |
| **Main** | `Civ5DebugDatabase.db` | Structured game data: tables of units, buildings, technologies, policies, strategies, and the rest. |
| **Localization** | `Localization-Merged.db` | Human-readable text for every language, keyed by `TXT_KEY_*` tags. |

The server never writes to these files. The [configuration](../configuration.md) page covers how the cache directory is found.

The `database/` module has three main parts:

| Part | Role |
| --- | --- |
| `DatabaseManager` (`database/manager.ts`) | Owns both connections, opens them at startup and again when a connected game does not match them, and is the single route from database-query tools to the data. Each open reads from both files, so a cache the game is still writing makes the open fail before any query. |
| `database/database.d.ts` | Generated main-database schema for Kysely's type checking, produced by `kysely-codegen`. Some existing tables are commented out in the `DB` interface. Check the game schema before enabling one for a new query. |
| `database/localization.d.ts` | Generated localization schema, also from `kysely-codegen`. `npm run codegen` in `mcp-server/` regenerates only this file. |

## Localization and TXT_KEY resolution

Raw rows use **text keys** such as `TXT_KEY_*` for names and descriptions. `DatabaseManager` replaces them with text before a tool returns a result.

| Rule | Behavior |
| --- | --- |
| Lookup order | The selected language first, then English, then the original text key. |
| Missing text | A missing row or null text permits fallback to the next language. |
| Empty translation | An intentionally empty translation stays empty. |
| Scope | The same order applies to individual keys, nested values, and embedded text keys. Lookups for object results are batched. |
| Default language | `database.language` (`auto`). At each verified game connection, including reconnects, the server selects the game's reported locale before publishing translated enum mappings. Before a game connects, or when the game cannot report a locale, it uses `en_US`. |
| Explicit language | A language code in `DB_LANGUAGE` or `config.json` overrides automatic selection, and the environment variable takes precedence. A code that differs from the game's locale logs a warning. |

## Enum mappings

Much of the game's data is referenced by numeric ID (strategy 4, improvement 12, great-person 7), and those numbers are meaningless to an agent. `DatabaseManager` builds a set of **enum mappings** to translate them.

| Aspect | Rule |
| --- | --- |
| Tables read | Every row of a fixed list, including improvements, buildings, projects, beliefs, units, technologies, policies, resources, religions, promotions, victories, the AI city, economic, military, and grand strategies. |
| Map contents | A number-to-name map localized into readable text, with `-1` mapped to "None". |
| Events and reports | Turn the bare IDs from the game's Lua into names an agent can reason about. |
| Action tools | `set-research` and `set-policy` turn an agent's chosen name back into the ID they send to the game. |
| Why the check matters | A row ID is only meaningful for the exact database the game loaded. A cache file left over from an earlier session or a different mod set shifts the IDs, so a Shrine can read as the Mausoleum of Halicarnassus and a research choice can land on the wrong technology. |

The server builds the mappings when a game connects, and publishes them only after checking them against that game:

| Step | What happens |
| --- | --- |
| 1. Read the game's tables | When the DLL connects, `KnowledgeManager` runs `mcp-server/lua/get-table-checksums.lua` to read the game's locale and table checksums. The script counts rows and checksums each ID and Type in ID order. It reads `Eras` from the live SQL table through `DB.Query` when available, since `GameInfo.Eras` can still hold pre-mod rows. If that query fails or returns no rows, it uses `GameInfo`, as it does for the other tables. |
| 2. Check the cache | `reloadMappings` computes the same checksums from the cache database (`tableChecksum` in `database/manager.ts`). It also checks the English localization entry that Vox Populi renames from Legalism to Ceremony, independently of the selected output language. If anything differs, the cache may have been rewritten since the files were opened, so it reopens them and checks once more. |
| 3. Publish on a match | The new mappings become available together with the selected language, and only on a full match; a failed rebuild leaves the previous effective language in place. The server switches to the game and announces it to agents, including clients that connect later. Each verified rebuild advances the **database generation** counter, so database tool summaries and city building caches refresh. |
| 4. Clear on a second mismatch | The mapped tables are cleared, so no lookup can return a name for the wrong ID. The server logs an error naming the mismatch: the tables and row counts, the database path and its modification time, or the missing Vox Populi text. It closes the previous game's knowledge store and pauses the game. It sends neither `GameSwitched` nor `DLLConnected`, so agents do not start, and incoming game events are dropped until the DLL reconnects. |
| No game connected | The server does not pause. The check waits for the next DLL connection, and every reconnection rebuilds the mappings, since a reload or a different game may change the tables. |

## Waiting for the database files

The MCP server may start before Civilization V has created its cache. `loadDatabaseWithRetry` waits until both database files exist and can be read, retrying every five seconds with no attempt limit. The mappings are built later, when a game connects, so the server does not need to know when the mod has finished loading.

| Symptom | Cause | Check |
| --- | --- | --- |
| The retry message repeats forever | The cache folder is missing or not at the path the server uses. | Start Civilization V once with the mod enabled, and check the `database.documentsPath` setting. |
| A game pauses right after connecting with a mapping error | The open cache does not match the running game: stale table data or missing Vox Populi localization text. | Compare the reported path with the game's Documents folder and the `database.documentsPath` setting. |

## How tools use it

The [database-query tools](../tools.md) extend **DatabaseQueryTool** on top of `DatabaseManager`. Each supplies summaries and a full-detail fetch; the base class adds fuzzy search and chooses the report form.

### Query contract

| Input | Report |
| --- | --- |
| `Detailed: false` (default) | Summaries, with automatic full-detail expansion when exactly one result remains. |
| `Detailed: true` | Full details for every result. |

Summaries are cached by database generation and fetched again on the next query after a verified mapping rebuild, so results from an older cache file are not reused. After localization and tooltips, a subclass's `formatItem` hook can clean the items, as `get-policy` does with `formatPolicyHelp`.

### Game tooltips

Full reports for `get-unit`, `get-building`, `get-technology`, and `get-project` carry the game's tooltip in `Help`.

| Aspect | Behavior |
| --- | --- |
| Source | `fetchGameTooltips` (`database/helpers/game-tooltips.ts`) calls the mod's `VoxDeorumReferenceTooltips` through the [bridge](../bridge.md). |
| Batching | 50 types per call, which keeps each response well under the DLL's 512 KB message buffer. |
| Registration retry | On `INVALID_FUNCTION`, it fires `LuaEvents.VoxDeorumReferenceRegister` to ask the mod to register the function, then retries once. |
| Icons | Before `stripTags` removes game markup, yield and resource icons become localized names from `Yields` and `Resources`, so "+1 Production +1 Gold" retains the meaning of each amount. An icon whose next word already names it is omitted. |

### Failures

A detailed listing fails as a whole; automatic single-result expansion keeps the summary or the database text.

| Mode | Behavior |
| --- | --- |
| `Detailed: true` with a failed full-report fetch, failed tooltip call, or missing tooltip | The whole result fails: `Count: 0`, `Items: []`, and `Error`. |
| Automatic single-result expansion when a full fetch throws | The summary is kept. |
| Automatic single-result expansion when a tooltip call fails or returns no tooltip for an entry | The database `Help` text is kept. |

## Where the details live

The exact schema is reference data and stays inside the component:

| Artifact | Path | Produced by |
| --- | --- | --- |
| SQLite table schemas as JSON | `mcp-server/docs/database/json/` | `mcp-server/docs/database/export-schemas.js` |
| Generated enum type definitions | `mcp-server/src/database/enums/` | `mcp-server/docs/enums/transform-enums.js` |
| Generated API reference for the database module | `mcp-server/docs/api/database/` | `npm run docs` in `mcp-server/` |

## Database query tools

These tools read Civilization V's own rules data: technologies, policies, buildings, projects (such as the Manhattan Project and the Citizen Earth Protocol), civilizations, units, and the AI economic and military strategies and flavors. They read the game database, not live game state, so their answers are static for a given ruleset. `get-unit` leaves out barbarian-only units, which no player can train, and `get-project` leaves out projects no player can build, such as Vox Populi's spaceship parts, which are units. Full technology and policy reports list the buildable projects they unlock. No project in the current rules requires a policy, so the policy list and a project's policy requirement are usually empty.

All extend `DatabaseQueryTool`. Common input: `Search?`: string (fuzzy match), `MaxResults?`: number (default: 20), `Detailed?`: boolean (default: false; return full details for every result). Returns full details automatically when search narrows to a single result.

| Tool | Description |
| --- | --- |
| `get-technology` | Technology info with prerequisites and unlocks, including projects |
| `get-policy` | Policy details, branch information, and any projects the policy unlocks |
| `get-building` | Building specifications and requirements |
| `get-project` | Project cost, prerequisites (technology, policy, finished policy branches, and other projects), era, unique civilization, victory, repeatability, and instance limits |
| `get-civilization` | Civilization traits and leader abilities |
| `get-unit` | Unit statistics, promotions, upgrades |
| `get-economic-strategies` | AI economic strategy info with production/overall flavors |
| `get-military-strategies` | AI military strategy info with production/overall flavors |
| `get-flavors` | Flavor descriptions for AI preference tuning, including the five combat flavors when the game enables them |

`search-database` takes `Keywords` (a string array) and `MaxResults?` (default 10). It searches technologies, policies, buildings, projects, civilizations, units, and flavors, then combines ranks with reciprocal rank fusion. Use the economic and military strategy tools directly.
