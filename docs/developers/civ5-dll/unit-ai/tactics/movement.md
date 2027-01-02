# Unit AI: Tactical Movement

By default, the [operational loop](../commands/overview.md) handles [Army March](../commands/march.md), [reinforcement](../commands/reinforcement.md) and [withdrawal](../commands/withdrawal.md). This page covers the fallback movement in `CvTacticalAI.cpp`: operation movement for armies outside Army March, plus zone reinforcement and withdrawal when the loop is off. See the [tactics overview](overview.md) for turn order and [operation stages](../operations/stages.md) for army progress.

## Operation army movement

`PlotOperationalArmyMoves` runs after frontline healing and before garrison work. It prepares eligible combat armies for Army March and calls `DoTurn` for operations that use ordinary movement. In that path, land, naval and combined combat armies use `PlotArmyMovesCombat`, and escorted civilians use the escort path. Recruiting and gathering armies move around their muster point; moving armies follow their army goal.

Operation state and the current turn target control army behavior; [zone posture](targets-and-postures.md#postures-and-local-combat) controls independent-unit behavior. The table below records the routine, behavior, and simulation aggression for army movement. `PositionUnitsAroundTarget` is also used by non-army positioning passes.

| Army phase or condition | C++ routine | Behavior | Simulation and aggression |
| --- | --- | --- | --- |
| No reachable step path | `PlotArmyMovesCombat` | Record `AI_ABORT_LOST_PATH` for the operation. | None |
| Turn waypoint too dangerous while moving to destination | `PlotArmyMovesCombat` | Record `AI_ABORT_TOO_DANGEROUS` for the operation. | None |
| Enemy units can attack an army on ordinary movement | `CheckForEnemiesNearArmy`, called by `PlotArmyMovesCombat` | Fight with the army and nearby friendly attackers, as described in [army contact](engagements.md#army-contact). A fight holds the army at its center of mass this turn; a vetoed fight lets the operation continue. | Medium |
| Gather, advance, or hold formation | `ExecuteGatherMoves` → `PositionUnitsAroundTarget` | Move formation members toward the muster point, operation target, or current turn target, subject to reachable-plot and danger checks. | Initial simulation: Low. Subsequent positioning does not simulate. |
| Army member left unprocessed after positioning | `PositionUnitsAroundTarget` | A member in danger (danger above its heal rate, or a noncombatant without a defender) first tries to move to a safe healing plot or, failing that, the safest reachable plot. Every such member then finishes its turn. | No new combat simulation |
| Pre-move army maintenance | `CvArmyAI::UpdateCheckpointTurnsAndRemoveBadUnits` | Release members that are unfit to continue before moving the army. | None |
| Escort replacement | `SwitchEscort` | Remove the blocked escort from the army and add a suitable unassigned defender from the plot to its slot; nothing restores the old escort. A garrison its city needs stays, unless the city would fall even with it inside. | None |

`CvArmyAI::RemoveUnit` can return a surviving, movable member to the current-turn independent-unit pool. With the loop off, it receives posture work only if its zone has not already been processed. [Military organization](../operations/organization.md#membership-and-release) lists the removal triggers and operation effects.

## Tactical reinforcement

`PlotReinforcementMoves` redistributes available units around a zone's city. `ProcessDominanceZones` calls it for every zone after all posture attacks and deferred garrison work, before global middle-priority moves. Hedgehog also calls it immediately after its own attacks, so it can claim units before later zones fight and before deferred garrisons are held. That zone is considered again in the regular reinforcement pass. Coastal cities have separate land and water zone calls.

### Destination and recruitment

The destination and its recruits must clear these checks before positioning begins.

```mermaid
flowchart TD
    A[Destination city and zone checks pass] --> B[Scan recruit range]
    B --> C[Eligible recruits matching land or sea domain]
    C --> D{At least one recruit,<br/>and total force at least two?}
    D -->|no| X[No reinforcement]
    D -->|yes| P[PositionUnitsAroundTarget]
```

| Destination check | Requirement |
| --- | --- |
| City and withdrawal | The destination must have a city and must not be withdrawing. |
| Another team's city | The zone must contain enemies. |
| Zone dominance | A zone dominant in both overall and ranged strength is skipped unless it lacks a melee unit; in that case ranged recruits are excluded. Ranged dominance here needs more than twice the enemy's ranged strength, using land ranged strength in a land zone and naval ranged strength in a water zone. Around another team's city, the melee test looks for a friendly unit in the zone, a land unit in a land zone or a ship in a water zone, that can attack by moving. Ranged units do not count, because the siege needs a unit that can capture the city. Around our own city, any friendly land strength (naval in a water zone) is enough, so one archer keeps melee units from being called to a peaceful city. |
| Enemy-dominated zone | An enemy-dominated zone also needs a neighboring zone owned by the player. |

| Recruitment rule | Effect |
| --- | --- |
| Scan | The city's mixed-army pathfinder scans within the `GetRecruitRange` limit, including units already in the destination zone. |
| Visibility, territory and terrain | The scan sets no player, so it permits unrevealed plots, foreign territory, and any terrain; individual movement paths are checked later. |
| Eligibility and domain | A recruit must pass the normal Tactical eligibility checks and match the zone's land or sea domain. |
| Units in other contested zones | They generally stay there. Exceptions are withdrawing zones, embarked units, and land units in cities that are not in danger of falling. |
| Excluded units | Units needing healing, carrier-role ships, Great Generals and Admirals, civilian sappers, siege units entering enemy-dominated zones, and units with attack targets more than four plots from the destination city. |
| Friendly-civilian cover | A unit covering a friendly civilian stays and is processed. |
| Minimum force | At least one eligible recruit is required, and existing units plus incoming recruits must total at least two. Count recruits already in the zone only once. |

This plot scan has no Army ID exclusion. An eligible army member left unprocessed by operation movement can participate. Tactical reinforcement preserves formation membership; [army reserve recruitment](../operations/organization.md#recruitment) fills formation slots at setup and during Recruiting. Ordinary operations stop reserve scans on entering Gathering; later losses can leave slots open or cause an abort, while direct assignment paths have their own rules.

### Execution

`PositionUnitsAroundTarget` executes the reinforcement:

1. Try to reveal the destination with a spotter, then run coordinated search at Low aggression with the Reinforce intent. Nearby combat can therefore occur during reinforcement.
2. After a successful search, unprocessed units within four path steps of the destination stay available for later work; the rest count as distant. A unit three plots away in a straight line but ten steps around a lake is distant.
3. Move the distant units and, when the search failed, every unprocessed unit toward the city, aiming within two plots, with ordinary combat units before siege and civilian support. Approach moves check paths, embarkation safety, and danger at the first-turn path endpoint. Attack-capable units other than city-bombard units tolerate danger up to half their current hit points; other units require zero danger. Units sent through the approach move are marked processed, even when the move fails.
4. Remaining army members receive safety handling and finish their turn.

Army gathering and movement use this same positioning routine with the Gather intent. [Army contact](engagements.md#army-contact) can first borrow nearby attackers for a fight without adding them to the army. These routines compete with other passes for available units and can search enemies already considered elsewhere that turn.

## Tactical withdrawal

`PlotWithdrawMoves` runs during the zone loop for each Withdraw zone that extracted a target. It does not search: each unit takes its own path move.

The operational [Withdraw command](../commands/withdrawal.md#withdraw-search) is separate. It runs the loop's `PositionUnitsAroundTarget` with the `Withdraw` purpose: a search with retreat scoring, then a path move attempt for each recruit that the search left unprocessed or on its starting plot with movement left. After a successful search, a processed recruit on a plot with no danger stays there.

| Step | Rule |
| --- | --- |
| Units | Our usable units standing in the zone. Skipped: healthy units just deployed from an operation, a held garrison unless its city falls anyway, and, outside our territory, land units on our citadels and units on our plots not next to enemy land. |
| Order | Ranged and slow units first, melee last. |
| Destination | Per unit, the center of the neighboring city zone of the unit's domain with the best hospitality per travel turn. Without one, our nearest city by path (the capital for minor civs). |
| Move | `MoveToEmptySpaceNearTarget` on a safe path (`MOVEFLAG_AI_ABORT_IN_DANGER`). The path may not end a turn within the next two turns on a plot whose danger is above 1.5 times the unit's HP for a combat unit on its own terrain, or above half its HP for an embarked or civilian unit. |
| After the move | A ranged opportunity shot with movement off, then the unit is processed. |
| No safe route | Pillage in place when worthwhile, then move to the safest reachable plot: a city or citadel, a plot covered by a friendly unit, a plot without danger that needs no embarking, close to our cities, then the lowest cost among the rest. Embarking without cover belongs to the last group and costs about 25 danger extra. That cost is dropped when the water has no known danger and the threat cannot follow: only land melee units for a combat unit, only land units for a civilian, which also assumes that fog near known enemies on land hides land units. |
