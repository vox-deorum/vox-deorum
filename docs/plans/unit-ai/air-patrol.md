# Patrol in tactical air search

**Status: proposed.** With `MOD_VOX_TACTICAL_AIR_SEARCH` on, make [tactical air search](../../developers/civ5-dll/unit-ai/simulation/air.md) weigh a strike or sweep against healing and protecting friendly targets. Today three fighters can each take a 5-damage strike and leave their base undefended against four bombers. The [later patrol pass](../../developers/civ5-dll/unit-ai/tactics/air.md) only gets the fighters left over.

Give the fighter all the points for protection. Let ground units rely on a planned patrol for their final safety check. Keep newly planned patrols out of placement scores so a bomber threatening three riflemen earns protection credit only once per attack.

```mermaid
flowchart TD
    A[Search: strike, sweep or hold] --> B[Choose patrols on the final board]
    B --> C[Check safety with planned patrols]
    C --> D[Score placement without new patrols]
    D --> E[Add final patrol credit once]
    E --> F[Run an accepted plan]
    F -->|All rows succeeded| G[Post patrols and process fighters]
    F -->|Interrupted| H[Replan with available fighters]
```

Make the gameplay changes directly in this checkout and include them in the existing tactical AI PR package without adding project markers. Keep simulator changes in the sibling checkout. Gate patrol planning and the new cargo threat rules on air search.

## Shared aircraft reach

Keep the **five-tile limit** for enemy air threats. Danger, patrol scoring and simulator exposure must agree. A range-8 bomber counts at distance 5 and drops out at 6, even though it can still strike there. A fighter protects a threatened tile if the tile is within its own interception range.

| Question | Shared rule |
| --- | --- |
| Which enemy aircraft count? | For cargo, require a visible tile and a detected transport, even in port. For other aircraft, count city bases even under fog. Preserve aircraft stealth checks. Include fighters and missiles. |
| Can it strike here? | Measure plot distance from the aircraft's base to the target using `min(GetRange(), 5)` and legal target types. Ignore current target visibility for the forecast. |
| Can we intercept here? | Measure from the interceptor's base to the same target using `GetAirInterceptRange`. Use the carrier's simulated tile if it moved. |

Reuse the danger map's existing range limit for both covered and uncovered targets. Leave `GetPlotsUnderRangedAttackFrom`, reach cache bounds, actual strikes and `shouldHeal` unchanged. In the PR, flag full aircraft range for later review: test whether the wider danger area makes units too cautious and measure turn time before extending all three forecasts together.

Share the visibility check across `CvDangerPlots::ShouldIgnoreUnit`, patrol scoring and simulator exposure. For cargo, resolve `getTransportUnit()` first. Require the ship's tile to be visible to the observing team and `!ship->isInvisible(team, false)`. Only then check `!aircraft->isInvisible(team, false, false)` to ignore cargo concealment. Apply this check even when `bIgnoreVisibility` is true, including the vanished-unit passes at turn change and save restoration.

**Visibility changes.** The danger map can retain attackers after sight is lost mid-turn. Recheck cargo detection when reading aircraft from the map, before adding damage or emitting exposure. Invalidate cached danger for the observing team when transport visibility or detection changes. Rebuild before the next search so newly detected cargo is included too. A search can use one visibility snapshot.

**Lost bases.** When a plan captures a city or sinks a transport, mark all based aircraft, including bombers and missiles, with `markInterceptorBaseLost`. Use `isInterceptorBaseLost` to exclude them from patrol targets, exposure and planned danger before summing air damage. In `GetUnitDangerForPlot`, force the planned path even when no defender moved. Apply the same filter to direct danger reads in placement. Bypass shared danger lookup and storage for positions with lost bases. This avoids adding another cache key until profiling shows a need.

## What a fighter gives up by attacking

Award **one point per HP protected** and **ten points per HP traded in combat**. This gives the interception exchange and enemy sweeps the same weight as strikes. Protection is a fixed estimate. Placement scales danger by current HP and the RISK flavor, doubles it for isolated combat units and accounts for aircraft aboard ships. Embarked units pay ten points per damage. Keep those rules. A hold keeps the aircraft available. A patrol commits it for the enemy turn.

| Choice | Score |
| --- | --- |
| Strike or sweep | Current search score less 10 × HP of healing forgone on the first attack |
| Hold unused | 0 |
| Patrol | Added protection and interception exchange less expected sweep loss |

Charge healing to the first attack by any aircraft, including bombers. This keeps a fleet of resting aircraft from raising the score a plan must reach to pass the no-progress check. Keep the sweep bonus that helps the search explore follow-up strikes separate from the actual score.

**Healing forgone** is `min(missing HP, resting heal) − min(missing HP, attacking heal)`. Use the starting base for both rates, even if a carrier moves. Follow `CvUnit::ActualHealRate`: flat, terrain and area healing apply in both cases. Its movement flag only checks actual movement, so calculate the two cases explicitly. Charge zero if the aircraft cannot heal, always heals, already moved or intercepted, or already attacked in this branch.

For example, an aircraft missing 8 HP that heals 15 normally and 5 passively would recover 8 HP at rest and 5 after attacking. Its first attack costs 3 HP of healing, or 30 search points. Its second costs zero.

## One protection score for cities and units

Use the same targets and formula inside and outside the search area. Read friendly units, cities, carriers and anti-air from the simulated board where available. Use live positions for everyone else. Remove dead units and aircraft whose base the plan captured or sank.

Ignore whether the enemy has better targets in another war.

For each available enemy attack, estimate the value of one interception as `flight chance × covered share × interception chance × (damage prevented + 10 × extra damage dealt)`.

| Term | Reads as |
| --- | --- |
| Flight chance | `(current HP / max HP)²`. Start with exponent 2 as a named estimate. |
| Covered share | `best covered damage / (best covered damage + best uncovered damage)`. Take the best strike on each side of this interceptor's range. No covered target gives zero. |
| Interception chance | Success probability after evasion, using the interceptor's projected HP after combat and end-of-turn healing. |
| Damage prevented | Damage to the best covered target from `GetAirCombatDamage`. A successful interception cancels that strike. |
| Extra damage dealt | Interception damage less the damage the target would have dealt back. Keep negative differences. Use zero for a spent missile. |

Use projected HP for combat, including passive healing after an attack. Keep any damage cache local to one board evaluation unless its key covers changes in damage, base, target tile and garrison. Start with the existing combat helpers and profile before adding a cache across positions.

### Sweep risk

Estimate **expected sweep loss** in search points as `10 × sweep chance × (our loss − enemy loss)`. Use average damage from `GetSimulatedAirSweepDamage`. Count a lethal hit on our fighter as its full max HP. Keep the sweep probability calculation in HP.

An enemy fighter's **sweep gain** is the positive part of damage dealt less damage taken, before the lethal penalty. As in `GetAirSweepPlots`, keep one legal tile per distinct responding fighter. Build the eligible interceptors in game priority order for each legal tile once per board. When the patrol set changes, use the first active responder on each tile. Ground or naval anti-air can take priority but yields zero gain because a sweep cannot damage it.

Forecast damage once per enemy fighter and responding fighter pair on that board. Reuse it across tiles and candidate patrol sets. Choose the highest gain, breaking ties by lowest plot index. No responder gives zero gain.

The sweep chance is `flight chance × sweep gain / (sweep gain + best strike damage)`, or zero with no gain. Charge only the selected interceptor. Use the remaining flight probability for that sortie's strike in the protection formula. Reevaluate the best sweep when the patrol set changes.

For the first version, leave the defender's interception capacity unchanged by possible sweeps. This overvalues protection when sweepers are present. Average rolls also miss deaths that require a high roll. Check both effects in live games.

### Example: one bomber and one fighter

| Input | Value | Source |
| --- | --- | --- |
| Best covered and uncovered strikes | 30 and 10 | Example bomber targets |
| Interception damage and target retaliation | 20 and 8 | Example combat forecasts |
| Interception chance after evasion | 50% | Example fighter after healing |
| Healing forgone and strike damage | 15 HP and 20 damage | Example first attack |

With no enemy sweeper or existing cover, the strike scores (20 − 15) × 10 = 50 points after healing, assuming no other bonuses or losses. A successful interception protects 30 HP and deals 12 extra damage, worth 30 + 120 = 150 points. The target can be a city or a rifleman.

| Bomber HP | Flight chance | Covered share | Patrol score | Choice |
| --- | ---: | ---: | ---: | --- |
| Full | 100% | 75% | 56.25 | Patrol |
| Half, same strike damage | 25% | 75% | 14.06 | Strike |
| Full, no covered target | 100% | 0% | 0 | Strike |

**Allow baiting.** Score the targets on the board being evaluated, including units that just moved into range. Suppose the bomber initially has no target. A rifleman moves under fighter cover and becomes its only target. The patrol earns 15 points for protection and 60 for the exchange. At 100 HP, with a friendly neighbor and neutral RISK, the rifleman pays 30 points for danger. Moving and patrolling scores **75 − 30 = 45** over staying safe and doing nothing. A 50-point strike from safety still wins. A 40-point strike loses if the move passes safety.

Now suppose an enemy sweep would kill our fighter at 40 HP after healing, take 20 damage and give up a strike worth 10. At full enemy HP the sweep chance is two thirds and expected loss is 10 × (2/3) × (100 − 20) = 533.33 points. Even the first patrol loses to holding unused.

## Choose patrols on one board

Use one `ScoreAirPatrols` routine for hold estimates, completed plans and the leftover pass. A **sortie** is one potential enemy attack. Give an aircraft with two attacks two sorties. Use next turn's interception limits, since last turn's spent interceptions reset before the enemy moves.

1. Score existing cover from ground and naval anti-air and fighters already on duty. For each interceptor in `GetAirInterceptionValue` priority order, take the most valuable remaining eligible sorties up to its capacity. Break priority ties by distance to the target, then unit ID. A failed interception also spends a slot.
2. Consider available fighters in descending interception value, breaking ties by unit ID. Try adding each fighter to the accepted set. Repeat the same allocation including the candidate so a stronger fighter can displace weaker cover. Compare protection plus interception exchange less sweep losses before and after adding it.
3. Keep a fighter only for a positive improvement. Credit it with that difference. Rejected fighters consume no sorties. The sum of credits is the improvement over existing cover.

This greedy pass can miss a better allocation where ranges overlap. It gives a reproducible result regardless of hold order. With one bomber and two identical fighters covering the same targets, the first fighter takes the sortie and the second stays available.

## DLL implementation order

Work in `civ5-dll/CvGameCoreDLL_Expansion2`. Keep the scoring rules in `VoxTactical/CvTacticalAirSearch.cpp` so the simulator can extract them.

1. **Align reach.** Implement [shared aircraft reach](#shared-aircraft-reach) first. Verify danger and exposure before changing scores.
2. **Charge healing.** In `ScorePlotForAirStrike` and `ScorePlotForAirSweep`, charge only a grouped aircraft (`iAirGroup >= 0`). Recruitment assigns the group and applying either attack clears it, including sweeps that spend no attack. In `GetAirSweepRankBonus`, set `sweeperAfter.iAirGroup = -1` before valuing its follow-up strike. Check live movement separately. Pass the best pre-healing strike rank to the idle-group checks in `rankUnitGroups` and `IsAirGroupIdle`. The cutoff `TACTSIM_AIR_HOPELESS_RANK` is −100 rank units (−10 damage points). A +5 strike costing 20 healing must still be reconsidered after ground attacks weaken its target.
3. **Rank holds.** After `rankUnitGroups` parks idle groups and selects the roster, estimate patrols once on the starting board. Cache each group's marginal values by number of interchangeable fighters remaining. In `ScorePlotForAirUnitMove` give the leader the last member's contribution. In `standDownAirGroup` distribute the rest across the other members. Reuse the rank bonus field. In `STacticalAssignment::RankScore()`, add the bonus directly for `A_FINISH_TEMP`. Preserve the existing ×10 for sweep and trade bonuses. The heap counts one point per HP of strike damage. Pass the air hold bonus divided by 10 to `addRankBonusLastRound` (21 becomes 2). Pass sweep bonuses through unchanged. Keep every `A_FINISH_TEMP` score at zero so action order cannot break duplicate detection. Clear the estimates in `ResetAirSearchCaches`.
4. **Find eligible fighters.** At the start of `addFinishMovesIfAcceptable`, include held fighters, fighters still available at an early finish, and survivors with moves after attacking. Read moves, damage and base from `SUnitStats`; `canUseForTacticalAI` reads the live unit. Exclude idle groups, spent aircraft and lost cargo. Make `moveCargoWithCarrier` update held aircraft too. Resolve existing patrols aboard moving ships from the ship's planned tile.
5. **Check safety.** Pass the selected patrols to `GetSearchAirCover` only during final safety checks. For each planned fighter with interception capacity, check range directly and call `interceptionProbability` with projected damage. Both the neighborhood cache and `GetInterceptChanceAt` exclude aircraft still off duty. Combine the best planned and existing chances using the current 50% cap. Discard the selection on rejection. Intermediate moves still have to survive without promised cover.
6. **Score the plan.** Run ordinary placement, withdraw and operational progress checks with existing cover only. Leave `markCoverChanges` alone. Add final patrol credit once in `iFinalPlotAdjustment`, including early finishes. Round the summed net patrol value once to the nearest integer. Add it directly, without the combat multiplier. Rank bonuses require no subtraction. A patrol alone makes no progress.
7. **Compare against standing still.** Reuse the starting board's total added patrol value from step 3. Round it the same way as the final credit and subtract it directly from both scores before `ReachesNoProgressFloor` applies its 80% rule. Preserve the missing-floor sentinel and existing negative-score rule. Leave plan ranking unchanged.
8. **Execute.** Append `A_AIRPATROL` to `eUnitAssignmentType` in `CvTacticalAI.h` and add its log name. Replace the selected fighter's final `A_FINISH` or append a patrol for an early finish. Collect requests during execution. Only after all rows succeed, recheck eligibility, push `MISSION_AIRPATROL` and process those fighters. In `CvTacticalOperationalLoop::MarkDispositions`, treat patrol as a hold so an interrupted attempt cannot count that row as placing the fighter. Other held fighters remain available for later fights.
9. **Handle leftovers.** With air search on, replace the `PlotAirPatrolMoves` quota with the same scorer on the live board. Include posted fighters as existing cover. Post every remaining candidate with positive marginal value, even when the old quota would be zero. Leave the others available to Homeland AI.

**Accepted safety approximation.** The final safety check discounts every covered unit's air danger, even when one fighter faces four bombers. Only the score limits protection to available interceptions. Count plans that pass safety only with patrols and compare the number of units relying on them with interception capacity. Check their losses in paired games before adding a more complex safety rule.

## Simulator and reference updates

In the sibling `vox-deorum-rl` checkout, keep the policy's finish command. The native final board decides whether a hold becomes a patrol.

| Area | Change |
| --- | --- |
| Extraction | Update `simulator/extract/manifest/tactical/scoring.json` and related manifests for the shared helpers and changed callers. Check that recordings supply enemy bases, aircraft and friendly targets outside the search. |
| Exposure | Record interception chance and damage for threats within five tiles, including cargo on detected ships. Capture transport detection separately from tile visibility where needed. |
| Finish rows | In `replica/commands/plan_check.cpp`, give automatic patrol rows with zero remaining moves the same exemption from support matching as `A_FINISH`. In `recording/inspection/order.cpp`, recognize both as finishes. |
| Execution and checking | Mirror deferred posting in `simulator/src/execution/branch.cpp`. In `native_plan/checker.cpp` allow the new action type. In `finish_and_support.cpp` validate patrols as terminal rows. Update `combat.cpp` and `movement.cpp` for healing, zero-score holds, final credit and safety with patrols. Check placement without new patrols. |
| Teacher and reports | Map patrol to finish in `demonstration.cpp`, `observation.cpp` and `command_support.cpp`. Add names in `names.cpp`, `parity_cases.py`, `request_report.py` and `similarity_report.py`. |
| Documentation | Update `docs/execution/campaign/air-search.md`, `provider-engagements.md` and `docs/backlog.md`. In VD update both air references linked above and the fighter row in [unit AI concepts](../../developers/civ5-dll/unit-ai/concepts.md). |

Collect new teacher recordings before training. If old recordings lack required inputs, capture a common set with those inputs before comparing the two scorers.

## Verification

Add cases to `simulator/tests/execution/campaign/AirSearchTests.cpp`. Check these behaviors first:

| Case | Expected result |
| --- | --- |
| Range-8 bomber at distances 5, 6, 8 and 9; fighter at and just beyond intercept range | Only distance 5 counts in all three forecasts. Check both sides of the interception boundary and repeat after cache reuse and a carrier move. |
| Wounded friendly bomber that would heal, only target seven tiles away | The opposing forecast excludes the bomber at that distance. The bomber's `shouldHeal` decision stays unchanged. |
| Missile aboard a submarine on a visible tile | Danger, exposure and patrol ignore the missile until the submarine is detected. Lose detection or tile visibility after warming the cache. All three drop the threat mid-turn and keep it out through vanished-unit replay and save reload. |
| Two branches with identical unit damage and defender positions, only one captures the air base | Only the intact base contributes danger, exposure and patrol credit. Evaluate in both orders and repeat with a sunk transport. |
| A strikes then B holds, or B holds then A strikes | Both orders compare equal and deduplicate even with different hold rank bonuses. Group splits and early finishes give the same patrol set and final credit on the same board. |
| One bomber, several equal targets, including one across the search boundary | One sortie earns credit once. Changing the search boundary alone leaves protection unchanged. |
| 100 HP rifleman with a friendly neighbor and neutral RISK is the only target, 50% interception, 30 damage and 12 extra | Starting safe, moving into range scores +75 for patrol and −30 for danger, a net gain of 45. With no extra damage the move loses 15. Starting exposed, the hold adds 75 to `RankScore()`, 7 to the heap and 75 to the standing-still allowance. |
| Stationary rifleman safe only under patrol | Final safety passes with patrol and fails without it. Placement and progress stay the same. Patrol alone cannot qualify a withdraw or operational plan. |
| Existing anti-air, overlapping fighters, two attacks or two interceptions | Only added cover earns points. Last turn's interceptions do not reduce next turn's capacity. A stronger interceptor can replace a weaker one. |
| Wounded bomber, missile, enemy fighter, unseen city or carrier | Check the HP curve, legal targets, evasion, missile retaliation and carrier visibility. A captured base stops contributing. |
| Wounded friendly aircraft with two attacks | Pay lost healing once. Check passive healing near full HP, always-heal and last turn's interception. Unrelated resting aircraft do not change plan acceptance. |
| Sweep that spends no attack, then strike; marginal strike after ground damage | Charge healing only on the sweep in both the rank forecast and the actual sequence. Reconsider the wounded aircraft when its target weakens. |
| Several sweep tiles share a fighter, with ground anti-air first on some tiles | Forecast the fighter pair once. Tiles answered by ground anti-air yield zero gain. |
| Automatic patrol row with zero remaining moves | Simulator inspection counts a finish, support matching skips it, and the DLL counts the hold only on completion. |
| Two sweep tiles with different defenders; two enemy fighters and no bombers | Charge the responder on the most profitable tile. The leftover pass posts a useful patrol despite the old zero quota. |
| Lethal sweep or healthy interceptor ahead of a weak fighter | Charge the fighter that answers. The leftover pass respects the same risk. Remove the sweeper and the weak fighter can patrol again. |
| Fighter holds before its carrier moves or sinks | Score from the final base or remove the fighter. Check a fighter with and without moves after attacking. |
| Successful plan, interruption, option off | Only success posts and processes patrols. With air search off, preserve current plans and patrols. |

Build once per batch in the RL checkout, run the harness with the `air search` filter, then check downstream copies:

```powershell
cmake --build build/llvm-mingw --target vox_tactical_harness --parallel 6
./build/llvm-mingw/simulator/vox_tactical_harness.exe "air search"
python simulator/scripts/check_downstream.py
```

Build with `.\build_vd.cmd --dll` from `civ5-dll/`. For live comparisons use a full Release build in a separate checkout and the [isolated Windows headless checks](../../developers/testing.md#isolated-windows-headless-checks). Do not deploy.

**Replay the same recordings** to compare attack, patrol and unused rates for fighters with attack options. Count how often the 16 candidate plans disagree on holding, how often a hold wins, and how often an earlier patrol removes a later attack option. Measure time per completed position, completed positions per search and search time per turn. Compare the current search with the proposed search on the same machine and seeds. Use a provisional budget of 10% more median tactical search time per turn over baseline on turns with eligible fighters. If exceeded, profile final-board evaluations before expanding the model. Report changes in how often the search hits its position limit.

**Run paired games with the same seeds** to compare actual interceptions, sweep losses, aircraft losses and damage taken from air attacks. To check the HP curve, join turn-start aircraft and legal targets to `TacticalCombats.csv`, including aircraft that stayed home. Compare observed flight rates by HP band with the estimate before adding predictors such as last turn's interceptions.
