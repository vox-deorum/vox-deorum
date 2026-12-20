# Workspace store

A seat with [files](files.md) enabled keeps records, notes, and the game reference in a versioned SQLite store. `WorkspaceStore` in `src/agents/workspace/workspace-store.ts` stores contents by hash and links each commit to its parent. Reloading an older save changes the visible history while retaining discarded commits.

The store's tables sit inside the seat's telemetry database, `<telemetryDir>/<strategist>/<gameID>-player-<playerID>.db`, next to the `spans` table. One file holds a seat's whole game, so archiving or copying the telemetry file carries the notes and records with it. Telemetry files sit one folder per strategist, so a seat played under one strategist and resumed under another writes to another file. `openSeatStore` in `src/strategist/seats/vox-player.ts` brings the file up to the same-named file with the newest commit in another strategist folder (`WorkspaceStore.findSeed` in `src/agents/workspace/workspace-store.ts`, which skips the `workspaces` folder):

| The opened file | What happens |
| --- | --- |
| Has no store | The whole store is copied, with the same commit IDs and history. |
| Holds an earlier copy of the newer store, as when a seat switches back to a strategist it used before | The newer commits are appended and head moves to the newer store's head. Its own commits keep their IDs, so replays of its spans still read the versions they recorded. |
| Has a history that differs from the newer store | It is left as it is, with a warning. |

Notes, records, and reload history follow the seat, and each telemetry file stays self-contained. Stores left over in the old `workspaces/games/` folder are ignored: nothing imports or deletes them. Shared folders stay on disk at `<telemetryDir>/workspaces/shared/<name>` and scratch at `workspaces/scratch/`.

## Writers

| Writer | Stored folder | Agent access |
| --- | --- | --- |
| `SeatRecords` and the briefing archive | `records/` | Read-only at `/workspace/records` |
| Bash tool | `game/` | Notes access follows the files setting |
| `writeGameReference` | `reference/` | Read-only at `/workspace/reference` |

Write through these interfaces. Each bash command reads a view of the current head through `src/agents/workspace/store-fs.ts`. A live chat is the exception for `records/`: it reads the commit that was head before its message looked up the report context, capped at the starting recorded turn, and without any turn folder or catalog when it has no picture (see [Envoys](../agents/diplomacy/envoys.md)). `PlayerWorkspace.exec` commits note changes afterward; a cancelled command commits nothing.

## Records

`VoxPlayer` records each processed refresh before pacing can skip its decision. A failed record write fails that turn like a failed refresh.

| Path under `records/` | Contents |
| --- | --- |
| `turn-<N>/<section>.md` and `.json` | Pairs for per-turn [game-state reports](../framework/prompt-files.md#game-state-sections). Split reports, event category views, and briefings are Markdown only. |
| `turn-<N>/players/player-<ID>.md` | Per-player reports. Unmet, defeated, and barbarian players remain in the combined report under Other players. |
| `turn-<N>/cities/player-<ID>.md` and `turn-<N>/cities/others.md` | Cities grouped by civilization; other owners share `others.md`. |
| `turn-<N>/events-*` | All events plus economic, military, diplomatic, and others views. Category views retain system events as turn markers. |
| `turn-<N>/briefings/<kind>.md` | Archived briefings. |
| `game/` | Game-wide situation and civilization reports. |
| `CATALOG.md` | Section index, recorded turn ranges and gaps, briefing-only turns, and latest file sizes. Rebuilt on turn and briefing commits. |

Each turn folder represents a processed refresh; events inside retain their actual turn keys and can include earlier turns. `requestBriefing` in `src/briefer/briefing-utils.ts` archives each briefing before publishing it to the game state. Report splitting and the catalog are defined in `src/knowledge/records.ts` and `sections.ts`.

## Game reference

Before player loops start, `StrategistSession` calls `writeGameReference` in `src/knowledge/reference.ts` for file-enabled seats. It fetches technologies, policies, buildings, projects, and units through the MCP database tools in detailed mode and writes Markdown/JSON pairs.

| Category | Buckets |
| --- | --- |
| Technologies | Era |
| Units | Era; `other` for units with neither an unlocking technology nor a production cost |
| Buildings | `corporations` for corporation buildings; era for technology unlocks; otherwise `religious` for belief unlocks or `other` |
| Projects | a single `projects` file in the buildings folder, as a special kind of building |
| Policies | Branch, or `other` without one |

Missing eras default to ancient; unknown eras go to `other` with a warning. Empty buckets have no files. Technologies, buildings, projects, and units sort by cost then name; policies sort by level then name.

Markdown uses the game's tooltips plus facts the tooltip lacks, such as a project's required policy or the projects a policy unlocks. JSON keeps the cleaned gameplay fields, excluding internal identifiers, advice, and fields already represented by the bucket or sorting. `src/knowledge/reference-format.ts` handles Markdown formatting. Unit, building, technology, and project help comes from the mod's [VoxDeorumReferenceTooltips](../../civ5-mod/lua-hooks.md); a missing tooltip fails the detailed listing and session setup. Policies use localized help and may omit it when empty.

### Reuse or rebuild

A stored reference is reused when it passes all three checks:

1. Its format marker is current.
2. `buildings/projects` has both a Markdown file and a JSON twin.
3. Every other listing has at least one Markdown/JSON pair in its folder, excluding the projects pair. Buildings therefore need a pair of their own.

An outdated or incomplete reference is replaced in one commit per store. All fetches finish before any store is written, so fetch failures preserve existing references. If a store cannot open or reference preparation fails, setup stops before player loops start and prepared players are disposed.

The reference is part of each recorded commit. Shared folders and `/tmp` remain outside the store.

## Timeline and reloads

`VoxPlayer.beginTimeline` in `src/strategist/seats/vox-player.ts` starts the timeline when a player is created and when a real turn notification arrives at or below the last processed turn. It cancels active runs, clears cached states and working memory, resets decision and event cursors, and rewinds the store. Records and notes from the reload turn onward leave the visible history.

The rewind retains discarded commits and carries the current reference into a new reload commit, including its current deletions. Reloads therefore preserve reference updates made after the restored save.

The lowest pending reload turn is applied before the next processed turn, even if the seat was busy when it arrived. A failed rewind leaves the reload pending for retry. The human seat's first real notification for its startup turn confirms startup; a DLL reconnection clears that confirmation so a recovered notification can trigger a reload.

## After the game is archived

When a game ends, the MCP server archives it and sends `PlayerVictory` with the seat telemetry databases it copied (see [victory and archives](../../mcp-server/knowledge/events.md#victory-and-archives)). Each seat keeps only its own entry, matched by full path, so a seat in a custom strategist folder matches the file it actually used. A later `PlayerVictory` replaces every seat's entry, and one for another game grants nothing.

When the seat closes (autoplay shutdown, the end of an interactive session, a game switch, or disposal of an unstarted seat), it stops new runs, waits up to 30 seconds for its runs and its pending game pause and resume calls to finish, flushes its last spans, and closes its telemetry connection and workspace store. Then, under the game's archive guard and only if the attempt ID still matches, it rebuilds the archive copy from the closed file and deletes the file with its `-wal` and `-shm` sidecars. The session waits for all seats to finish before it closes the game or disconnects from MCP.

The file is kept, with a logged reason, when:

- the seat has no matching entry, or a later archive attempt replaced the one that granted it;
- a run or a pause call did not finish, an export was still pending, a flush or close failed, or SQLite failed a workspace write. A commit refused before it writes, such as an invalid path or an aborted run, does not count;
- any Vox Deorum process has the file open, such as the telemetry page, a chat or `npm run telepathist -- -d <file>`, including an open that starts while the copy is rebuilt (see [how readers are detected](../../mcp-server/knowledge/events.md#deleting-working-databases-after-the-archive));
- the archive guard stays taken, or the rebuild, copy replacement or deletion fails.

A turn notification that arrives while the seat is busy pauses the game, and resumes it if the turn has ended by then; a stopping seat sends neither. If a run does not stop by its deadline, cleanup permission is revoked before teardown. Late spans keep their original database path; changing that seat's telemetry folder requires restarting Vox Agents. A seat that later reopens a deleted file, for example after a reload, starts a fresh database. Restore from the archive as described in [victory and archives](../../mcp-server/knowledge/events.md#deleting-working-databases-after-the-archive).

## Reading the store from outside

Export through the CLI or dashboard:

| Tool | Use |
| --- | --- |
| `npm run workspace -- materialize <telemetryDb> <outDir> [commit]`, from `vox-agents/` | Export the head or a specified commit of a seat telemetry database into a new or empty folder. |
| Files in the telemetry page's past-games table | Export a zip through `GET /api/telemetry/db/<path relative to the telemetry folder>/workspace`, with an optional `commit` query. The button shows for databases that hold a store (`hasWorkspace` is read from the file itself), and the zip is named `<gameID>-player-<playerID>-<commit>.zip`. |

Both use `src/agents/workspace/materialize.ts` to read a complete commit through a separate read-only connection in one transaction. Exports work during a session and include `records/`, `game/`, and `reference/`. Editing an export does not change the store.

For a batch export of agent notes, run `node --import tsx scripts/maintenance/extract-agent-notes.ts <input-folder> <output-folder>` from the repository root. The output folder must be new or empty. The script searches for `.db` files recursively and exports each store's current `game/` folder, including its guide and journal, under a folder named after the source database. Source subfolders are preserved. It reads databases without changing them and follows the current head, including reloads and deletions. Older note versions, records, reference files, and shared folders are outside this export.

The output's `index.json` lists each database, exported commit and file paths, skipped databases without a readable workspace store, and export errors. An export error is recorded while the remaining databases continue; any recorded error makes the command exit with a nonzero status.
