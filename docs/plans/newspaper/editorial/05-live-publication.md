# Plan 5: live newspaper checks and storage

This plan covers the editorial work behind [live delivery](../reader/05-live-integration.md). Every living major civilization gets a newspaper check every few completed turns, with or without a strategist. The MCP database keeps the issues for the active game.

## Work units

1. **Move the store into MCP.** Move the issue store and its schema from `vox-agents/src/newspaper/replay/store.ts` to `mcp-server/src/newspaper/`, so one module serves live play and offline replay. MCP cannot import Vox Agents, so the store keeps issues, evidence, coverage and editorial checkpoints as opaque JSON keyed by run, receiver and cutoff turn. Vox Agents validates them with its own schemas. Offline replay calls the module directly on its separate output file, so recordings stay unchanged. Existing replay output files are not migrated.
2. **Add MCP tools on the game database.** Three tools use the store on the active game's database: save a check (its checkpoint, and its issue when one published), list the papers and issues a reader may open, and fetch one issue. The list tool takes the reading player or a pure observer, applies the access rules above, and leaves out issues whose cutoff is not before the current turn.
3. **Run checks in the background.** Add `vox-agents/src/newspaper/live/` with a publisher that listens to MCP notifications without a strategist session.
   - A round ends with the barbarian player's `PlayerDoneTurn`. Confirm at that point which turn is the newest cutoff `get-newspaper-evidence` accepts.
   - The interval is the existing default of five Standard speed turns, scaled by game speed.
   - Each due check runs `runEditorialCheck` with the authored editor for every living major, using the game ID as the campaign and one fixed live timeline. Checks run one at a time.
   - Each result is saved through MCP, including a skipped check, which advances the schedule.
   - On `GameSwitched`, drop pending results and reload each receiver's checkpoint from the new game's database.
4. **Handle loading an older save.** A receiver gets no new check while the game turn is at or before its last stored check. The stored later issues stay in the database and the list tool hides them until the game turn passes their cutoff. A link to a hidden issue uses the summary overlay.
## Verification

| Case | Expected |
| --- | --- |
| Issues stored to turn 60, game turn 30 | Later issues hidden; no check runs until the game turn passes 60 |
| Game switches while a check is running | The old result is not saved or announced |
| Skipped check | Schedule advances and no publish is announced |
| Moved store | The existing replay store behavior passes against the MCP module |
