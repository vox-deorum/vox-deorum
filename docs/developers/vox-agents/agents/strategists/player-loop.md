# Player loop

Each configured seat has a `VoxPlayer` (`src/strategist/seats/vox-player.ts`) with its own [context](../../framework/runs.md). The loop sets the seat's [strategist mark](overview.md#the-roster) before its first turn when its strategist controls strategy. When the game reports a finished turn, the loop refreshes the game state and uses pacing to decide whether to run the strategist.

A seat whose strategist declares that it does not control strategy, such as `none-strategist`, skips all of this. It uses `Strategy` mode, accepts each turn without holding the game, refreshing or deciding, logs the turn with the player loop's normal `Skipping ... on Turn ...` line (`reason=passive`, without pacing fields), and labels its model `VPAI` for the game and the narrators. Because it never holds the game, MCP can announce turns faster than the seat passes them, so the seat queues each notification on the current timeline and passes each turn once, in order. For example, if turns 81 to 100 arrive together, it passes all twenty. A reload at turn 90 discards the old connection's queue and starts again at turn 90. Its diplomat uses the newest recorded picture even while the seat is passing older turns. An explicit session pause still holds the seat. The server saves the newspaper's game data at turn end without any seat.

```
PlayerDoneTurn
   │
   ├─ restore a missing strategist mark, read recorded reports, write seat records
   ├─ waiting choice or pacing: decide now?
   │     ├─ no  ──► keep-status-quo   (events roll into the next decision)
   │     └─ yes ──► strategist run     (inline event window or workspace records)
   └─ on success, move the event window forward
```

## Pacing

A choice in the decision report's `Waiting` list from the seat's exact steered turn-end capture always runs the strategist on its usual model tier that turn. For example, if research finishes with nothing queued, the seat decides even between scheduled turns and without asking triage. It can queue a technology before the game AI picks next turn.

On other turns, pacing uses the schedule and the configured interruption strategy:

- **Schedule.** Every N turns (`everyTurns`, default 1).
- **Interruptions.** War or peace, completed research, policy adoption, or an important relayed message can trigger a decision.
- **[Strategist triage](../../models/tiers-and-triage.md#strategist-triage).** When enabled, an evaluator can skip or downsize turns between scheduled ones and raise a decision to the `large` tier.

On a skipped turn, the player still calls `keep-status-quo` to refresh the current AI settings.

## Failed refreshes

If the game-state refresh fails, the turn ends without a decision and the game resumes. The event cursor stays where it was, so the next turn fetches the missed events again.

Two failed refreshes in a row **pause the session**: without game state no seat can decide, so letting the game play on would waste turns. The second failure logs an error naming the player and the cause. The player's next turn is then held in the game until someone resumes the session from the dashboard or the console. A game crash fails the refresh in flight, and [crash recovery](game-session.md#crash-recovery) of the same game keeps the players, so the count restarts when the DLL reconnects or the player reloads to an earlier turn. A refresh cut short by cancellation does not count.

## One run per turn

Each processed turn runs in its own [run](../../framework/runs.md), carrying the event ID and timeline of the seat's `PlayerDoneTurn`. It calls `get-decision-reports` once, which selects the latest completed own turn end and reads the five state reports and consolidated events through that completion. If a section is missing, MCP uses its newest usable earlier section. Vox Agents verifies the returned game, connection and completion against the notice before publishing or recording any state. A newer own notice supersedes the old decision. A mismatched own completion on the same connection fails the turn; a replaced connection cancels stale work. Vox Agents drops each report's turn label before use. The reports make no observation reads from the live game and do not add history. Pausing, resuming and applying decisions still act on the live game.

If the strategist is still working through an older turn, a diplomat on the same seat can read newer recorded reports in its separate message cache. Neither run changes the other's cached data. See [Live envoys](../diplomacy/envoys.md#live-envoys).

## Event windows

The event cursor is the upper event ID of the last successful refresh and required record write. Each fetch starts strictly after that cursor and ends at the seat's turn end. For example, a war declared after Rome finishes turn 100 first appears in Rome's next decision. Separately, the pending decision window merges cached slices from skipped or failed decisions. [File-mode strategists](../../framework/prompts.md#file-mode) read events from workspace records and receive the last-decision turn to guide those reads.

For the proactive human startup decision before its first turn end, the upper ID is the actual ordinary event head from `get-report-context`. The eventual same-turn notification is acknowledged once, without a second decision or cursor advance. If that notification reports no steered capture, the seat still restores its mark. The next refresh includes the remainder of that startup turn.

A cancelled turn drops its own slice before the record write, and the cursor moves only after a successful record, so every event is fetched and recorded exactly once.

```
turn:      38    39    40    41
decided:   yes   skip  skip  yes
events seen by the turn-41 decision:  39 + 40 + 41
```

How the window moves:

- It starts at the seat's first turn and moves forward only after a successful decision.
- If the decision fails, is cancelled, or nothing fits, the decision is deferred and the window stays where it was.
- Its cached snapshots belong to the decision timeline and bound; chats use their own cache.
- It never reaches back further than the normal game-state cache. A seat that keeps failing drops its oldest pending turns with a warning instead of growing the cache.

Each refresh's own per-turn `events` slice never changes. The merged report is built separately.

### When the events do not fit

For inline decisions, `withEventWindowFallback` in `src/strategist/strategy-parameters.ts` builds a merged event report. On overflow it removes events by importance across the whole window and retries. A file-mode decision runs once; overflow leaves it incomplete for retry on a later turn.

Removal order, least important first:

1. noise (including unknown or malformed event types)
2. economy
3. combat detail
4. routine units
5. force changes
6. progress
7. diplomacy

**Turning points are never removed by these trims**, however old: war, peace, captures, messages, policy branches and ideologies, victory, and completed projects. If even they do not fit, one last attempt keeps only the current turn's turning points and logs the older turns it dropped.

Event types use the names stored by the MCP server. There is no ranking by payload.

Each failed attempt logs its window, the tiers dropped, and the event tokens it carried. Compare these with the agent's own overflow numbers (see [Compaction](../../framework/compaction.md)) to see whether events, the fixed state, or the tool loop filled the context.

Two other places use the same importance order:

- Briefers retry with the same trims (`retryWithFewerEvents`), starting from the exact report that overflowed. Retries never widen the slice or bring back removed events.
- The evaluator strategist trims before sending, mixing event tiers with report details (see [Evaluator trimming](evaluator-trimming.md)).

## Saved state

State that lasts across turns lives in the seat's base parameters, `StrategistParameters` (`src/strategist/strategy-parameters.ts`):

- Cached game-state snapshots for recent turns (older ones are dropped).
- Working memory, for things like briefing instructions and episode requests.
- The decision mode, the last-decision turn, and game metadata.

Each turn's run adds its own turn, timeline, completion ID and event range on top of this base. A cached decision state is reused only for the same completion and connection with sufficient event coverage. Its briefers and retries use the same state. The rolling event cursor belongs to the `VoxPlayer`.

## Reloads

Loading a save in the same game process clears the strategist marks, so a player's first turn after the reload may run unmarked. A turn-end notification without a steered capture tells the seat to restore its mark before refreshing reports, even when none are available. This works whether the save is from an earlier or later turn. The [session](game-session.md#lifecycle) handles marks on reconnect and shutdown.

Disconnecting or moving to a new timeline cancels stale runs and discards their queued notices and pictures. A forward reconnect keeps the cached event slices and the cursor, because the history up to the cursor is unchanged. For example, events from a paced skip at turn 101 stay in the turn-101 slice and record when turn 102 arrives on the new connection. When a reload returns to an earlier turn, the seat also rewinds the workspace and resets the event cursor at that turn. See [Timeline and reloads](../../workspace/store.md#timeline-and-reloads).

A turn cancelled by a connection change, or by a report that answers `TIMELINE_MISMATCH`, does not resume the game itself, because the new connection may already hold the seat for a newer turn. The seat remembers the hold instead. The [session](game-session.md#lifecycle) releases it once the new or restored connection is verified. A queued or running turn on that connection releases it through its own pause and resume.
