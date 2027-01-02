# Unit AI: Tactical Simulation

**Tactical simulation** chooses a coordinated plan for nearby units to carry out this turn. [Military tactics](../tactics/overview.md) supplies the units, target plot, and aggression level. The simulation tries sequences of actions, checks whether their final positions are acceptable, and replays the best complete plan as real missions.

```mermaid
flowchart TD
    A[Caller supplies units, target, and aggression] --> B[Build initial position]
    B --> C[Explore action sequences<br/>generate, rank, expand, prune]
    C --> G[Keep complete plans<br/>that pass safety and progress]
    G -->|search budget remains| C
    G -->|search ends| H[Select best complete plan]
    H --> I[Insert support moves and replay missions]
    I -->|interrupted or new enemy| B
```

[Coordinated combat search](#coordinated-combat-search) covers this process. [Scoring](scoring.md) explains how plans are ranked, including how they protect or intercept trade routes. [Air search](air.md) explains how aircraft join the plan. [Pathfinding](../pathfinding.md) explains how the shared pathfinder supplies reachable plots and controls movement risk, both inside and outside combat search. Return to the [unit AI overview](../overview.md) for the surrounding systems.

The source files are under `civ5-dll/CvGameCoreDLL_Expansion2`:

| File | Responsibility |
| --- | --- |
| `CvTacticalAI.cpp` and `CvTacticalAI.h` | Search state, action scoring, plan acceptance, support placement, and replay. |
| `VoxTactical/CvTacticalAirSearch.cpp` and `.h` | The air search: air targets, launch plots, interception, air scoring and the option cut, and aircraft and carrier state. `CvTacticalAI.h` includes the header. |
| `VoxTactical/CvTacticalTradeSearch.cpp` | [Trade route scoring](scoring.md#trade-routes) for friendly and enemy routes. |
| `VoxTactical/CvTacticalSearchShared.h` | Search internals shared by `CvTacticalAI.cpp`, the air and trade searches, the [operational loop](../commands/reference.md#code) and the VP64 command walk in `VoxDeorumRL/inference/`. It also declares the [policy switch](#policy-switch) and the move, attack and support scorers, trade step plunder and defender rules, rule and unit helpers, lookahead and search pool sizes that the VDRL policy walk calls. |

## Coordinated combat search

A **position** (`CvTacticalPosition`) is a hypothetical battle state. It records unit locations, remaining moves, expected damage, killed enemies, freed plots, and the actions taken so far. An **assignment** (`STacticalAssignment`) records one unit's move, attack, special action, or decision to stop acting.

The search builds a tree of positions by adding assignments. Child positions reuse unchanged state from their parents, and a preallocated pool allows up to 10,000 positions per search (6,000 with air search off). A unit committed by the selected plan becomes processed under the shared [operation lifecycle control state](../operations/lifecycle.md#control-state). A unit assigned a blocked fallback remains available to later Tactical passes.

### Search procedure

| Step | Behavior |
| --- | --- |
| Build initial position | Collect the target area, nearby enemies, and participating units. Remove duplicates, inactive units, and wrong-domain stacks outside cities. |
| Assign movement strategy | Default [UnitAI role](../concepts.md#unitai-roles) and attack range select first line, second line, third line, support, or embarked, defining preferred enemy distance. |
| Limit participants | Keep up to 19 participants, ranked by their best single moves, with each [aircraft group](air.md#aircraft-groups-and-limits) counting once. A group that needs its carrier to move takes a second slot for its carrier unless the carrier is already kept. With air search off, keep up to 13 land and naval units. Block excess units for later passes. |
| Propose actions | Query [reachable plots](../pathfinding.md#reachable-plots) and ranged targets. Try moving, staying, attacking, pillaging, other valid special actions, and a blocked fallback. Scores and provisional safety narrow choices; friendly blockers can trigger a limited swap or one-step chain. |
| Expand and prune | Start broad and best-first, then follow promising lines more deeply with fewer choices. Difficulty bounds branches, choices per unit, and complete positions. Discard equivalent positions reached through different action orders. |
| Reveal a new enemy, capture a city or force a withdrawal the search cannot follow | Add a restart marker if any unit remains available or a land or naval unit on a temporary hold still has movement and survives the simulated actions. |

After expanding a position, the search keeps its damage record for duplicate checks when air search is on or a defender has withdrawn. Plans with a withdrawal must agree on where the enemies ended up and how much damage each took.

If no acceptable complete plan exists, the wrapper can drop unusable units and retry. [Acceptance and replay](#acceptance-and-replay) describes when a plan succeeds and how retries work.

### Entry points and aggression

The caller chooses aggression. By default the [operational loop](../commands/overview.md) replaces the zone passes for every civ except the barbarians, so the rows marked "loop off" run for other civs only when the loop is off.

| Work | Entry point | Aggression |
| --- | --- | --- |
| Operational loop commands | `CvTacticalOperationalLoop` | [Mapped from the command's RISK](../commands/execution.md#aggression-levels). Withdraw and Army March stay at Low. |
| Independent-unit combat (loop off) | `ExecuteDestroyEnemyUnits` → `ExecuteAttackWithUnits` | [Posture](../tactics/targets-and-postures.md#postures-and-local-combat) sets work order and aggression: Low for Attrition and Hedgehog, up to High for Steamroll. |
| City capture (barbarians; others with the loop off) | `ExecuteCaptureCityMoves` → `ExecuteAttackWithUnits` | Medium with up to two non-ranged recruits; High with more. |
| Army gathering | `PositionUnitsAroundTarget` | Low |
| Zone reinforcement, camp clearing (loop off) | `PositionUnitsAroundTarget` | Low |
| [Army contact](../tactics/engagements.md#army-contact) | `CheckForEnemiesNearArmy` | Medium |
| Mobile ranged opportunity | `PerformRangedOpportunityAttack` | Low. With air search on, aircraft always attack directly. Otherwise uses search if movement or post-attack repositioning is possible; otherwise chooses a direct ranged attack. |
| Barbarian unit attack | `ExecuteAttackWithUnits` | Braveheart |

[Search engagements](../tactics/engagements.md) describes when the zone and army callers run a search, which units they recruit, and which units they leave out. For the loop, see [command recruitment](../commands/recruitment.md).

An enemy-unit target records the last aggression used against it. A later pass retries it only at a higher level.

Aggression changes provisional danger tolerance and a **melee trade veto**. When a melee attack takes counter-damage and the unit has a safe reachable alternative, the veto compares damage dealt with damage received. It scales damage dealt by the friendly-to-enemy force balance, the database damage weight, and the multiplier below. An unfavorable non-killing trade is rejected when either threshold is crossed:

| Level | Trade multiplier | Reject an unfavorable trade when… |
| --- | --- | --- |
| Low | 0.7× | Projected HP is below 40 or danger exceeds maximum HP. |
| Medium | 1.1× | Projected HP is below 20 or danger exceeds maximum HP. |
| High | 2.3× | Danger exceeds maximum HP. The HP threshold is 0. |
| Braveheart | 4.2× | Danger exceeds maximum HP. The HP threshold is -5. |

Within this veto block, every level except Braveheart also rejects an attack below three projected HP, even if it kills the target. The multipliers affect this decision only; they do not change ordinary attack scores. Ranged attacks without counter-damage skip the veto. Final-position safety checks still apply as described below. No current simulation entry point uses the None aggression level.

The RISK [military tactical flavor](../flavors/scoring.md#risk-thresholds) can allow one casualty for a large group and changes the HP threshold below which wounded units stop following preferred-line positioning scores. Higher RISK accepts more risk. Its default is [mapped](../flavors/overview.md#how-risk-is-mapped) from the player's offense and defense flavors; with the [flavor switch](../flavors/overview.md#the-flavor-switch) off, the search reads `FLAVOR_OFFENSE` directly. Final danger validation still applies.

While building a plan, the search discounts danger because later moves may remove a threat. If a unit at or above median XP repeatedly fails the final safety check, the search reduces its discount. With a branch limit of five, five failures halve the original discount and ten leave one third. Counts freeze at the first accepted candidate and reset for each new search. Final safety checks use the full danger.

### Acceptance and replay

A position completes when all starting enemies are dead or all units have exhausted their options. It then has to pass two checks:

1. **Safety:** final positions permit limited casualties, with one allowance per enemy killed and a bias toward protecting experienced units.
2. **Progress:** without a kill, restart, or great-person power use, the plan must improve more units' distance to their preferred line than it worsens. With enemies present, a trade gain counts as one more improved item, and ties also accept movement toward the target, attacks in place, pillage that restores HP, or ordinary healing by multiple units or all available units. Pillage healing cannot outweigh a net loss in formation progress. Without enemies, movement toward the target, ordinary healing or a trade gain counts as progress. In operational loop searches (fights, city attacks, city defense, reinforcement and gathering), two more things count, with or without enemies in the search: a net reduction in final danger penalties, and a surviving unit that can garrison moving into one of our cities that has no garrison. For example, a spearman beside an empty city may enter it even when no enemy can reach either tile. The danger total includes nearby friendlies outside the plan, so losing cover can offset the benefit of moving another unit to safety. Other placement bonuses alone do not qualify. A [Withdraw search](../commands/withdrawal.md#withdraw-search) replaces this test with its own: a kill, a ranged or melee attack, a heal, or a positive sum of placement gains.

Final safety does not become more permissive from Low through High. Every level checks adjacent-enemy death traps and the edge of known visibility. The visibility-edge check skips cities, allowing a lone siege unit to capture a city there. Braveheart bypasses the remaining extreme-danger block. Frontline land cities and friendly citadels also have specific exemptions, but a city projected to fall even with its garrison loses its frontline bonus and related exemptions.

With air search on, [planned patrols](air.md#when-a-fighter-stays-on-patrol) help final safety. Placement and progress use existing cover only. Posting a patrol alone cannot qualify a plan, including in operational and Withdraw searches.

Among the explored complete plans, the highest score rejected only for lack of progress sets a minimum for selection. `ReachesNoProgressFloor` first subtracts the patrol value the same roster could earn by standing still from both scores. This adjustment affects only the cutoff. If the adjusted rejected score is nonnegative, the adjusted accepted score must reach 80% of it. Otherwise it must match or beat it. For example, +100 sets a cutoff of +80, and −100 sets a cutoff of −100. Equality passes in both cases. With no progress rejection, there is no cutoff.

If no accepted plan reaches the cutoff, the search returns no assignments and leaves its participants available. The comparison happens before [support placement](#support-placement). Army gathering, reinforcement, and camp clearing can then use their usual approach fallback after an empty search.

`ExecuteUnitAssignments` replays the selected plan after support placement. Mission-bearing assignments follow this loop:

```mermaid
flowchart LR
    C[Check expected positions<br/>and target state] --> M[Issue mission]
    M --> V{Can the plan continue?}
    V -->|yes| N{Assignments remain?}
    N -->|yes| C
    N -->|no| F[Plan replay complete]
    V -->|no| R[Wrapper retries from current state]
    M -->|interrupted or new enemy| R
```

Bookkeeping rows issue no mission: initial state, temporary finish, wait, double move and the second half of a swap. Blocked, heal and finish rows of aircraft issue none either. A restart marker returns to the wrapper. For example, if an archer holds and a scout spends its last move revealing an enemy, the scout stays where it moved and the next search can give the archer a shot.

After a [certain defender withdrawal](scoring.md#defender-withdrawal), replay checks that the expected defender survived and left the target and that the attacker reached an allowed endpoint. A matching prediction lets replay continue up to the next restart marker. If the defender escaped elsewhere or the attacker ended on another tile than planned, replay stops immediately. As with an unresolved escape at a marker, the search starts again from the live board with the same settings, once per distinct defender without spending one of the four attempts. Death or failure to escape uses the ordinary retry rule. The restart itself counts as progress only if the action also revealed an enemy.

Replay ignores ordinary danger stopping because planning has already evaluated danger. A plain ranged shot or air strike can unexpectedly kill its defender and still continue if no later row targets that tile. For example, another unit can finish on a different tile, but a planned follow-up attack on the same defender triggers a retry. A planned ranged kill that leaves the target alive also triggers a retry.

A failed check before or after a mission returns to the wrapper, which tries up to four times and can drop unusable units when planning finds no complete position.

What a replay leaves behind:

| Rule | Effect |
| --- | --- |
| A unit's rows are actions such as a move, attack or pillage, a finish (end the turn in place), or a blocked fallback that releases the unit. | A released unit stays free for later passes. |
| Replay runs rows in order and stops at the first that fails, for example when a move reveals a hidden enemy. | Rows already run stay done. Rows after the failure never run. |
| A hold takes effect immediately. When the plan succeeds, replay checks each surviving surface unit's need to heal on the final board before marking any units processed. | If an ally kills the last adjacent enemy, a wounded unit with moves left can still seek healing even if it held before the attack. Barbarians and exhausted units are done. |
| A restart or a yield after an action leaves holds in place without marking the units processed. | A formation refusal before a row commits earlier finishes using the decisions made when each hold ran. |
| Each retry looks up its units by ID and builds positions from the current state. | It sees newly revealed enemies and drops units lost during replay, such as a civilian killed by a retreating enemy. |

#### Execution report

Pass a caller-owned `STacticalExecutionReport` from `VoxTactical/CvTacticalExecutionReport.h` as `pReport` to `ExecuteUnitAssignments`, before the optional `pEscaped` argument. Each call clears the report. It records how replay ended, the zero-based stopping row, each confirmed action with its row, unit effect, movement and attacks spent and swap partner, and, on completion or formation refusal, the IDs passed to `UnitProcessed` before any upgrade replaces a unit. The header lists the fields and `-1` placeholders. The optional `pnAssignmentsConsumed` count includes skips and moves that passed their initial checks. A queued move that took no step and spent no movement adds no action, and a move that stopped one tile short records its actual endpoint and cost even if that row failed.

### Support placement

Great Generals, Great Admirals, and siege towers have a separate search after the combat plan is selected. `AddSupportMoves` follows the selected combat tree and inserts support moves before attacks so the relevant aura is present.

Moving support before a [predicted withdrawal](scoring.md#defender-withdrawal) could block or change the retreat, so support moves go only after the plan's last withdrawal. A plan with a restart marker after a withdrawal gets no support moves.

[Attack forecasts](scoring.md#support-in-attack-forecasts) follow the same timing, so `TacticalAIHelpers::CheckSupportTiming` rejects an attack order in which an attack counts a move that placement cannot make. For example, swordsman A needs the general to move up, and swordsman B forces a spearman to withdraw:

| Plan | Result |
| --- | --- |
| B, then A | Accepted. The general moves after B and before A. |
| A, then B | Rejected. The general would have to move before B's withdrawal. |
| B, then A, then a restart marker | Rejected. No support moves follow. |
| Any of these, with the general already covering A | Accepted, since nothing moves. |

Native search discards the child position that completes such an order and keeps its parent and siblings. A lost weaker variant of the order is accepted: the forecast is not revised in place.

When a battle has a general, admiral or siege tower and at least one land or naval combat unit, a complete combat plan is accepted only if every support unit still available has an acceptable move. The search checks this before accepting the plan's finish moves.

Attack recruitment admits civilian support that can reach within two plots of the target. Army contact searches retain it even without an attack target of its own. During support planning, a move must add useful coverage: generals help land attackers, admirals help naval attackers, and siege towers help city attacks. None of these bonuses apply to aircraft, so an air strike does not count support that has yet to move. With air search on, an air strike also triggers no support checkpoint. The combat plan's [attack forecasts](scoring.md#support-in-attack-forecasts) already count the general, admiral and siege tower this search can bring into range. Waiting needs no new coverage. Support units still face final safety checks; a friendly defender's projected damage adds a support danger penalty only above two-thirds of its maximum HP.

The search moves at most one general, one admiral and one siege tower. `CvTacticalPosition::chooseSupportUnits` picks them once on the combat search's root, before any attack is scored. Forecasts, the safety check and placement all use that choice, and a new search chooses again. The candidates are the battle's support units that can move and may end their turn where they stand. A lone candidate is taken without comparison. Several are compared by the bonus each could add by moving this turn, beyond what units already give from where they stand:

| Mover | What is compared |
| --- | --- |
| General | For each land unit that could attack this turn, how far the best bonus among its firing tiles would rise, summed over those attackers. |
| Admiral | The same for naval units. |
| Siege tower | The largest rise for an attack on any enemy city in the battle: none, half or full strength. |

The largest gain wins. On equal gain, a candidate that covers none of these attacks from where it stands goes first, then the earlier one in the unit list. A candidate with no safe tile in reach is passed over unless every candidate of its kind is trapped. For this test a battle unit covers the tile it stands on, within the two-thirds damage limit above.

The choice is an estimate from the starting board. It does not foresee routes that a kill opens, and two attacks can count on the same mover. Forecasts still check reach before each attack.

Support the search does not move stays where it stands, so it is counted as **stationary** support. `CvSupportPosition::initFromTacticalPosition` lists every general, admiral and siege tower of the player that placement does not move, including units outside the battle, from its current tile. Units carried as cargo are left out. The list does not change during the search.

- Before an attack, a stationary unit covers it when the native rules put its aura in reach.
- A general or admiral must not be embarked, must be in its own domain and must be within range.
- A siege tower has no domain or embarkation test, so an embarked tower beside a city still gives full strength, as the native city attack does. At the edge of its range it counts half, as a moved one does.
- At the end of the turn, a general or admiral earns coverage points only for units that a stationary one of the same kind does not already cover. The moved unit counts only at its planned tile.

Placement reads each combat unit as the finished plan leaves it: its tile, planned damage and remaining moves.

- A placed medic counts a damaged unit only if it has full moves or the always-heal ability, and earns points for the healing it adds to the unit's own heal rate (`CvUnit::ActualHealRate`).
- In Vox Populi's data, the Mongolian Khan and the Assyrian siege tower are the support units with Medic. For example, a badly wounded swordsman that stays put draws the Khan for 10 HP. One that has moved draws it only if it always heals, and one that already heals 10 HP from another medic does not draw it.
- A unit the plan kills earns a medic, general or admiral no end-of-turn placement points. It still counts toward the army's center, which placement stays close to.

The search uses attack **checkpoints** to decide when coverage matters. Each checkpoint retains the combat position's last attack, its plots, and attacker domain, even when finish or stay-put assignments follow it. Support moves form one **group** per checkpoint. A group ends when every support unit still available has waited; the search then records where the group ended and moves on to the next checkpoint. `AddSupportMoves` places each group right before the attack it was planned for, so a support move that routes through a plot an earlier attack freed comes after that attack. Duplicate pruning compares combat states too.

A final attack bundled with another unit's stay-put action can get a different candidate score from the same actions in separate positions because the checkpoint falls at a different point in the plan. The completed support plan ranks finishing units by their final placement and keeps the coverage bonuses earned for earlier attacks.

## Policy switch

`gVoxPolicyExpansion` lets the VDRL policy walk list and forecast every legal attack. It defaults to off. Each walk operation restores the previous setting before it returns. While it is on, the search skips two preferences:

- `ScoreAttackDamage` keeps a melee city attack that the "too early" check would reject, such as a wounded swordsman attacking a strong city. The forecast, including the attacker's predicted death, is unchanged.
- The root position leaves `gSafePlotCount` empty, so the [melee trade veto](#entry-points-and-aggression) and other checks that need a safe retreat cannot reject a risky attack.

Legality, visibility, movement and damage rules stay the same, and support placement keeps its own safe plot count.

A separate flag, `gVoxSkipSweepRankBonus`, defaults to off. Only discarded trials that ignore rank set it, including checks for a legal action during admission. The trial restores the previous setting on exit, so accepted sweeps and ordinary search still compute the ranking bonus.

The shared command adapter, native plan checker and local token reader have friend access to `CvTacticalPosition` in `CvTacticalAI.h`; only the plan checker has it to `CvSupportPosition`. The plan checker runs only in the simulator. The command adapter and token reader are also built into the 64-bit game DLL for learned-policy inference.
