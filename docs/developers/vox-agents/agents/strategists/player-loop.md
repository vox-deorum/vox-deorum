# Player loop

Each configured seat has a `VoxPlayer` (`src/strategist/seats/vox-player.ts`) with its own [context](../../framework/runs.md). The loop sets the seat's [strategist mark](overview.md#the-roster) before its first turn when its strategist controls strategy. When the game reports a finished turn, the loop refreshes the game state and uses pacing to decide whether to run the strategist.

A seat whose strategist declares that it does not control strategy, such as `none-strategist`, skips all of this. It uses `Strategy` mode, accepts each turn without holding the game, refreshing or deciding, keeps its timeline and reload handling, logs the turn with the player loop's normal `Skipping ... on Turn ...` line (`reason=passive`, without pacing fields), and labels its model `VPAI` for the game and the narrators. Because it never holds the game, MCP can announce turns faster than the seat passes them, so the seat queues every notification and passes each turn once, in order. For example, if turns 81 to 100 arrive together, it passes all twenty; a turn 90 notification after them then starts a new timeline, as after loading a save. The seat stays so its diplomat can answer Converse, and a chat fetches game state when it needs it. An explicit session pause still holds the seat. The server saves the newspaper's game data at turn end without any seat.

```
PlayerDoneTurn
   │
   ├─ refresh game state, restore a missing strategist mark, write seat records
   ├─ waiting choice or pacing: decide now?
   │     ├─ no  ──► keep-status-quo   (events roll into the next decision)
   │     └─ yes ──► strategist run     (inline event window or workspace records)
   └─ on success, move the event window forward
```

## Pacing

A choice in `get-options`'s live `Waiting` list always runs the strategist on its usual model tier that turn. For example, if research finishes with nothing queued, the seat decides even between scheduled turns and without asking triage. It can queue a technology before the game AI picks next turn.

On other turns, pacing uses the schedule and the configured interruption strategy:

- **Schedule.** Every N turns (`everyTurns`, default 1).
- **Interruptions.** War or peace, completed research, policy adoption, or an important relayed message can trigger a decision.
- **[Strategist triage](../../models/tiers-and-triage.md#strategist-triage).** When enabled, an evaluator can skip or downsize turns between scheduled ones and raise a decision to the `large` tier.

On a skipped turn, the player still calls `keep-status-quo` to refresh the current AI settings.

## Failed refreshes

If the game-state refresh fails, the turn ends without a decision and the game resumes. The event cursor stays where it was, so the next turn fetches the missed events again.

Two failed refreshes in a row **pause the session**: without game state no seat can decide, so letting the game play on would waste turns. The second failure logs an error naming the player and the cause. The player's next turn is then held in the game until someone resumes the session from the dashboard or the console. A game crash fails the refresh in flight, and [crash recovery](game-session.md#crash-recovery) of the same game keeps the players, so the count restarts when the DLL reconnects or the player reloads to an earlier turn. A refresh cut short by cancellation does not count.

## One run per turn

Each processed turn runs in its own [run](../../framework/runs.md), carrying that turn's events. This keeps the strategist's turn separate from chats on the same seat. If the strategist is still working through an older turn, a diplomat can chat about the current turn at the same time without either one disturbing the other.

## Event windows

For inline strategists, a rolling cursor tracks the last completed decision so events from skipped turns fold into the next decision's report. [File-mode strategists](../../framework/prompts.md#file-mode) read events from workspace records and receive the last-decision turn to guide those reads.

```
turn:      38    39    40    41
decided:   yes   skip  skip  yes
events seen by the turn-41 decision:  39 + 40 + 41
```

How the window moves:

- It starts at the seat's first turn and moves forward only after a successful decision.
- If the decision fails, is cancelled, or nothing fits, the decision is deferred and the window stays where it was.
- Its cached snapshots are kept even when concurrent chats refresh a newer turn.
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

Each turn's run adds its own turn and event bounds on top of this base. The rolling event cursor belongs to the `VoxPlayer`.

## Reloads

Loading a save in the same game process clears the strategist marks, so a player's first turn after the reload may run unmarked. When the turn loop refreshes `get-options` and sees `IsStrategist: false`, a seat whose strategist controls strategy restores the mark before applying pacing. This works whether the save is from an earlier or later turn. The [session](game-session.md#lifecycle) handles marks on reconnect and shutdown.

When a reload returns to an earlier turn, the seat also starts a new timeline: it cancels runs, clears caches, and rewinds the workspace. See [Timeline and reloads](../../workspace/store.md#timeline-and-reloads).
