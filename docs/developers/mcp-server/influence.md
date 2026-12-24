# mcp-server: Tactical AI Influence

Most MCP server tools observe the game. A smaller set changes it, most notably by steering Civilization V's own AI: setting preferences that the game turns into unit orders, builds, research, and diplomacy.

This page is for a developer new to the MCP server component. It answers two questions: which in-game AI decisions shift when an agent calls one of these tools, and whether a civilization the agent does not control can feel the effect. The tool surface is described in [tools.md](tools.md), with the full parameter reference in `docs/developers/mcp-server/tools.md`. The per-tool impact analysis, activation thresholds, and formulas live in `mcp-server/docs/tactical-ai-influence.md` and the `influence/` and `flavors/` folders.

```mermaid
flowchart TD
    CALL["Tool call from an agent"] --> FS["Flavors and strategies<br/>preference weights"]
    CALL --> DIP["Diplomacy<br/>persona and opinion"]
    CALL --> FC["Forced choices<br/>next tech or policy"]
    CALL --> PACE["Pacing<br/>when the game runs"]
    CALL --> LUA["lua-executor<br/>arbitrary Lua"]
    CALL --> STORE["Store-only<br/>knowledge records"]
    FS --> BR["Lua through the bridge"]
    DIP --> BR
    FC --> BR
    LUA --> BR
    BR --> DLL["DLL setters"]
    DLL --> AI["Game AI decisions"]
    PACE --> CLOCK["Turn pause and AI cooldown"]
    STORE --> DB["Knowledge store"]
    STORE -.->|"model-{N}"| BR
    DB --> READ["Agents read the record"]
```

| Family | Tools | What it changes | When it lands | How long it lasts | Outside the caller | Details |
| --- | --- | --- | --- | --- | --- | --- |
| **Flavors and strategies** | `set-flavors`, `unset-flavors`, `set-strategy`, `keep-status-quo` | Flavor values (preference weights) or strategy settings on the caller | At once for preference reads; the next AI decision for new orders | About 10 turns after the last call, unless cleared sooner | Only `FLAVOR_USE_NUKE` crosses | [flavors.md](../../../mcp-server/docs/influence/flavors.md) |
| **Diplomacy** | `set-persona`, `set-relationship` | Personality fields, or public (visible) and private (hidden) relationship modifiers | Next diplomacy calculation or opinion refresh | Persona until overwritten; modifiers until changed | Through `Estimate*` helpers and cached opinion | [diplomacy.md](../../../mcp-server/docs/influence/diplomacy.md) |
| **Forced choices** | `set-research`, `set-policy` | Separate queues for technology, policy, and first ideology tenet | Next eligible selection. Players with a strategist mark wait one turn if no usable pick is queued. | Cleared on use | No cross-civ getter | [forced choices](../../../mcp-server/docs/influence/forced-choices.md) |
| **Pacing** | `pause-game`, `resume-game`, `set-production-mode`, `set-strategist` | A per-player turn pause, the AI-turn cooldown, or the strategist mark | Next turn or AI-turn check | Until reversed | No preference change | [bridge.md](bridge.md) |
| **Escape hatch** | `lua-executor` | Arbitrary game state | Immediately | Until the script's effects are reversed | Script dependent | [tools.md](tools.md) |
| **Store-only** | `relay-message`; `set-metadata` except `model-{N}` | A knowledge-store record | Immediately for store readers | Stored for the game session | Other agents only | [event processing](knowledge/events.md) |

## Why steering, not commanding

Vox Deorum layers preferences onto the AI that already runs each civilization. A strategist sets intent in strategic terms, such as "favor expansion" or "prepare for war with this neighbor", and the game's systems translate that intent into unit orders, production, research, and diplomacy.

- **Reach:** one preference change flows into every subsystem the game already wires together, including city specialization, technology and policy choice, diplomacy, and military production.
- **Altitude:** the agent works with strategic intent, leaving unit and build scripting to the game.

The effect arrives indirectly: a tool writes a preference, and the game applies it on its own update cycle, so some changes land at once and others wait for the next reevaluation. The tables below record that delay for each family.

## The kinds of steering

The steering tools share `ActionTool` (`mcp-server/src/tools/abstract/action.ts`), an abstract base class for a Lua-backed state change. Each call names the player it acts on (and the target where relevant), records a source turn, and can log the action for replay. They fall into three families, each reaching the AI in a different way.

**Flavors** are preferences that guide city development, production, diplomacy and combat. The [strategist flavor reference](../../../mcp-server/docs/influence/flavors.md) traces each choice to its game effects and explains why the lowest setting can still allow an action.

### Flavor catalog

[flavors.json](../../../mcp-server/docs/strategies/flavors.json) groups original flavor keys by category. Strategists see the JSON order. The human panel uses Lua table order. Restart MCP after editing. Each entry accepts:

- A description string to keep the original name.
- A pair such as `["Defenders", "Favor defensive units and promotions."]` to advertise a different name.
- An object with `default` and `whenPresent`. Both the default and each override accept either format. The first matching original key in `whenPresent` wins. For example, `Offense` appears as `Attackers` with either tactical setting. Its description mentions combat risk only when `Risk` is unavailable.
- An object with `hidden: true` to hide the key and always apply 50. For example, `"Infrastructure": { "hidden": true }` forces 50 over any earlier value.
- An object with `deriveFrom` to hide the key and copy one visible canonical flavor. For example, `"NavalTileImprovement": { "deriveFrom": "NavalGrowth" }` copies `NavalGrowth` into `NavalTileImprovement`. The source must be a visible canonical key; derived keys cannot source another hidden key.

Hidden keys stay out of options, listings, conditional visibility and change summaries, and direct set attempts are ignored. `set-flavors` and Flavor mode `keep-status-quo` apply hidden rules, deriving from the effective visible value after merging updates with current game values. The game and snapshots keep the canonical keys.

Describe the intended priority in plain language. Refer to unit roles and building functions so the text still fits when mods change the roster. Keep native scoring rules in the reference because learned tactical policies can choose differently.

Use unique names across categories. Reports group descriptions in `Options.Flavors` and current values in `Strategy.Flavors`. The strategist sees both together under `Options` in the prompt. Send a flat map of advertised names such as `{"Attackers": 70, "Defenders": 40}` to `set-flavors`. The tool ignores unknown names, including the original keys when they have aliases.

### Flavor and strategy tools

| Tool | What it sets | What shifts | Override lifetime |
| --- | --- | --- | --- |
| `set-flavors` | Custom flavor values (0 to 100, 50 balanced) and an optional grand strategy | Every flavor consumer; the grand strategy adds its own yield targets, victory pursuit, and production weights | Custom flavors expire about 10 turns after the call |
| `unset-flavors` | Clears custom flavors | Back to the leader's baseline flavors | Ends the override at once |
| `set-strategy` | Grand, economic, and military strategies | Flavor deltas, plus the grand strategy's yield targets, victory pursuit, and production weights | The in-game AI can override after about 10 turns |
| `keep-status-quo` | Re-applies the current grand strategy and flavors or strategies | Reapplies hidden rules in Flavor mode | Resets the timer |

### Diplomacy tools

These tools change a leader's personality or its attitude toward one other civilization. `set-persona` changes the caller's personality fields, which its own diplomacy AI reads directly. `set-relationship` adds public (visible) and private (hidden) modifiers toward one target; positive values mean friendlier intent. The negotiation and deal tools have their own page: [diplomacy.md](../diplomacy.md).

| Tool | What it sets | What shifts | When it lands |
| --- | --- | --- | --- |
| `set-persona` | Personality fields on the caller, each clamped 1 to 10. The 26 fields include `DiplomaticBalance`, which maps to the DLL's `DiploBalance` field. | Approach selection, war and peace tendencies, friendship, denouncement, deal pricing, victory-pursuit scoring | Next diplomacy reevaluation; values persist until overwritten |
| `set-relationship` | Public and private modifiers toward one target | Peace scoring, approach scores, and cooperative-war desire first, then the opinion cascade into deals, voting, trade, settlement, and tactical decisions | Direct readers on their next calculation; opinion bands on the next `DoUpdateOpinions` |

### Forced choices

These tools let a strategist queue the AI's next technology, policy, and first tenet. If a marked player has no usable pick when a choice comes due, `get-options` reports the live wait in `Waiting`. The game uses a pick queued during that turn or chooses on its own next turn.

| Tool | Queues | When the choice is due |
| --- | --- | --- |
| `set-research` | A technology | When current research finishes or the turn starts with no active research. Science carries over during a marked player's one-turn wait. |
| `set-policy` | A branch, policy, or tenet | When an adoption slot opens. For a marked player, a queued branch or unaffordable normal policy stays queued while a free tenet is pending. |
| `set-policy` | A [first tenet](../../../mcp-server/docs/influence/forced-choices.md#first-tenet), in its own slot | When ideology unlocks. The game adopts the tenet's ideology and spends the first free tenet on the pick. |

## Pacing and escape hatches

Five tools handle pacing and escape hatches: four control pacing and one is an escape hatch. The pacing tools change only when the game runs.

| Tool | Effect | Scope |
| --- | --- | --- |
| `pause-game` / `resume-game` | Holds or releases one named player's turn | Turn timing, through the bridge's per-player pause ([bridge.md](bridge.md)) |
| `set-production-mode` | Toggles the DLL's AI-turn cooldown | AI turn timing, through the bridge to the DLL |
| `set-strategist` | Marks or unmarks one player as run by a strategist. The mark is not saved and lapses when the connection drops. | The player's mark in the DLL |
| `lua-executor` | Runs arbitrary Lua in the game | Any game state; the universal escape hatch |

`lua-executor` is a trust boundary for the whole system: it runs anything the caller sends, and the bridge accepts requests on localhost without authentication. Keep the stack on a machine you trust.

Two other tools record their work in the knowledge store:

| Tool | What it writes | Reaches the game when |
| --- | --- | --- |
| `relay-message` | A synthetic `RelayedMessage` event in the knowledge store | Never: only an agent reading the store sees it |
| `set-metadata` | A metadata key in the knowledge store | The key matches `model-{N}`: it calls `pushPlayerInfo` (`mcp-server/src/utils/lua/player-actions.ts`), which runs Lua through the bridge to fire a player-info event for observer mods. Every other key stays in the store. |

## Cross-civilization reach

Most steering stays inside the civilization the agent controls. A foreign AI reads another leader through estimates and cached opinion, so only the systems the game shares carry an effect outward.

| Steering | Path to another civ | Effect |
| --- | --- | --- |
| Flavors | Only `FLAVOR_USE_NUKE` (the AI's willingness to use nuclear weapons) is read cross-civ | A high nuke-use flavor shifts foreign approach scores toward AFRAID or GUARDED |
| Persona | `Estimate*` helpers | Teammates get live values; other civs usually get XML or default estimates |
| Relationship modifiers | `GetCachedOpinionWeight` and `GetCivOpinion` after the opinion refresh | The cascade reaches deals, voting, trade, settlement, and tactical decisions |
| Forced research or policy | No cross-civ getter | Other civs see the active research or adopted policy through normal visibility |
| Pause and production mode | Timing controls only | No preference change reaches another civ |

## The invariants the analysis rests on

The reference analysis holds while these structural assumptions stand:

| Invariant | Rule | If violated |
| --- | --- | --- |
| Caller scope | Steering scripts act on the player named in the call, and on the target where relevant. They do not iterate every player. Generic Lua can still touch any player. | Reach claims in the impact tables stop holding |
| Player ID checks | Most steering tools require a major-civ `PlayerID`. `set-relationship` accepts nonnegative caller and target IDs. `set-metadata` takes no player argument. | Tool contracts and the reference diverge |
| No game-event hooks | The Vox Deorum setters do not fire `GAMEEVENTINVOKE_HOOK`. | Other systems may react in ways the impact tables do not list |
| Localhost bridge | The bridge runs on localhost with no authentication. Both `lua-executor` and the global pause endpoint rely on that isolation. | Exposing it turns those paths into remote code execution and denial-of-service risks |

The full statements are in `mcp-server/docs/tactical-ai-influence.md`. If a server or DLL change violates one, revisit the impact claims there.

## Where the details live

This page is the conceptual map. The exact reference lives inside the component:

| Reference | Holds |
| --- | --- |
| `mcp-server/docs/tactical-ai-influence.md` | Impact matrix and invariants |
| `mcp-server/docs/influence/` | Per-family deep dives: `flavors.md`, `diplomacy.md` (including the three-audience visibility table: VPAI, the game's C++ AI; other LLM agents; and the human UI or raw Lua), and `forced-choices.md` |
| `mcp-server/docs/flavors/` | Background on native AI consumers. For active custom values, use the [strategist flavor reference](../../../mcp-server/docs/influence/flavors.md). |
| `mcp-server/docs/diplomacy/` | Deal impossibility and war planning that the relationship tools interact with |
| [tools.md](tools.md) | Tool organization and the framework behind them |
| `docs/developers/mcp-server/tools.md` | Full per-tool parameter reference |
