# Strategists

Strategists are the agents that play the game. Each turn (or as often as pacing allows), a strategist reads its civilization's situation and steers it: grand strategy, research, policies, diplomatic stances, and AI flavors. It does this through the [MCP server's action tools](../../../mcp-server/tools.md).

Strategists do not move units or manage cities. The game's own AI keeps doing that. A strategist's choices act as _influence_ on the in-game AI (see [influence.md](../../../mcp-server/influence.md)), like a leader setting priorities for their generals.

```
StrategistSession (one game)
 └── VoxPlayer (one per AI seat)
      └── each turn: refresh game state ──► pacing: decide this turn? ──► strategist agent ──► action tools
```

Strategists bear the consequences of inaction. When a strategist has a chance to act and does nothing, any resulting disadvantage is intentional. Research or policy adoption can be delayed, the game AI can make the choice, and custom flavors can expire. A strategist that wants to keep its current priorities can call `keep-status-quo`.

## Pages in this folder

| Page | Covers |
| --- | --- |
| [Game session](game-session.md) | Starting a game, session configs, repeated games, crash recovery. |
| [Player loop](player-loop.md) | What happens each turn for one seat: pacing, event windows, and saved state. |
| [Human control](human-control.md) | Letting a person play a seat through the same controls the LLM uses. |
| [Direct strategist](direct-strategist.md) | A strategist that looks at the map and at rivals as a human player does. |
| [Evaluator strategist](evaluator-strategist.md) | A strategist that decides with one evaluation call instead of a chat. |
| [Evaluator trimming](evaluator-trimming.md) | How that strategist's input is shortened to fit the model. |

## The roster

All strategists extend `Strategist` (`src/strategist/strategist.ts`) and register in `src/agents/runtime/agent-registry.ts`. Each strategist declares whether it controls strategy through `controlsStrategy`, which defaults to `true`. The DLL's **strategist mark** identifies players with a strategist seat whose strategist controls strategy, including human and null strategists. Players without a seat and seats whose strategist does not control strategy stay unmarked. See [Game session](game-session.md#lifecycle) for how the mark is maintained.

A seat whose strategist declares that it does not control strategy uses `Strategy` mode and passes each turn without pausing the game, refreshing game state or deciding. It keeps its seat context so its diplomat can answer Converse. See [Player loop](player-loop.md) for the turn path and its log.

| Strategist | Role |
| --- | --- |
| `none-strategist` | Declares `controlsStrategy = false`. Leaves the seat unmarked, makes no strategic decisions and never holds the game. It measures what the game's own AI achieves, and its diplomat still answers Converse. |
| `null-strategist` | Resets the in-game AI to a neutral baseline every decision: clears strategies or balances flavors, sets persona values to the midpoint, and fills empty research, policy, and first tenet slots with independent random picks. This separates the effect of steering at all from the effect of good steering. |
| `simple-strategist` | The main strategist. It reads the game state and decides directly. |
| `simple-strategist-briefed` | Adds a [briefer](support-agents.md#briefers) that condenses the reports first, so the strategist's context stays small when the event history is long. |
| `simple-strategist-staffed` | Uses the simple briefer for small event windows or turn 1 and earlier; otherwise combines three specialized briefings in parallel. See [Briefers](support-agents.md#briefers). |
| `simple-strategist-learned` | The staffed strategist plus memory: `find-episodes` requests similar situations from the [archivist's](../oracle-and-archivist/archivist.md) database for the next decision's context. |
| `direct-strategist` | The simple strategist plus [direct controls](../../../mcp-server/direct-control.md). See [Direct strategist](direct-strategist.md). |
| `evaluator-strategist` | Decides with one evaluation call. Flavor mode only, and not offered in setup. See [Evaluator strategist](evaluator-strategist.md). |
| `human-strategist` | Puts a person in the seat. See [Human control](human-control.md). |

### The simple strategist

`simple-strategist` receives the formatted game state: players, cities, military, victory progress, events, and the options from `get-options`. It finishes with `set-strategy` (or `set-flavors` in Flavor mode) or `keep-status-quo`, and can adjust research, policy, ideology, persona, and relationships along the way.

### Briefings come first

Briefings must be in the opening prompt, so the briefed and staffed strategists request them in code before the first model call. They are not tool calls. Briefing generation, request sharing, and caching are covered on the [briefers](support-agents.md#briefers) page.

## Decision modes

The session config picks one of two modes:

| Mode       | Decisions set                    |
| ---------- | -------------------------------- |
| `Strategy` | Explicit strategies.             |
| `Flavor`   | The in-game AI's flavor weights. |

In Flavor mode, the strategist sees one `# Options` block. Grand strategies, flavors, technologies and policies are sibling sections. Under `## Flavors`, each category groups the available flavors with their descriptions and any current values.

Military Doctrine appears only when the game enables the five tactical flavors. Military Composition includes `Attackers` and `Defenders` in either case. Use the [advertised names](../../../mcp-server/influence.md#flavor-catalog) for tool calls. The [flavor reference](../../../../../mcp-server/docs/influence/flavors.md) explains what each priority changes.

## What a decision leaves behind

Every strategist tool call carries a `Rationale`, and that text travels on:

- It shows in the in-game replay log and top-panel updates (see the civ5-mod [ui.md](../../../civ5-mod/ui.md)).
- It is recorded in telemetry for the [telepathist](../diplomacy/telepathist.md) and [oracle](../oracle-and-archivist/oracle.md).
- The oracle fuzzy-matches it to find the right turn when replaying.

The strategist also reports which model is playing through game metadata, so observers can see who drives each civilization.

For how decisions reach the game engine, see the MCP server's [tools.md](../../../mcp-server/tools.md) and [influence.md](../../../mcp-server/influence.md).
