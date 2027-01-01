# Patrol in tactical air search

**Status: proposed.** With `MOD_VOX_TACTICAL_AIR_SEARCH` on, make [tactical air search](../../developers/civ5-dll/unit-ai/simulation/air.md) weigh a strike or sweep against healing and protecting friendly targets. Today three fighters can each take a 5-damage strike and leave their base undefended against four bombers. The [later patrol pass](../../developers/civ5-dll/unit-ai/tactics/air.md) only gets the fighters left over.

Give the fighter all the points for protection. Let ground units rely on a planned patrol for their final safety check. Keep newly planned patrols out of placement scores so a bomber threatening three riflemen earns protection credit only once per attack.

```mermaid
flowchart TD
    A[Search: strike, sweep or hold] --> B[Choose patrols on the final board]
    B --> C[Check safety with planned patrols]
    C --> D[Score placement without new patrols]
    D --> E[Replace hold estimates with patrol scores]
    E --> F[Run an accepted plan]
    F -->|All rows succeeded| G[Post patrols and process fighters]
    F -->|Interrupted| H[Replan with available fighters]
```

The sibling `vox-deorum-rl/docs/backlog.md` groups this work with extending aircraft threat range. Split those items when implementing this plan. Patrol scoring uses actual aircraft range. The danger map keeps its current five-tile limit and cargo exclusions until the range change, so some threats earn protection credit but never enter the safety check. Keep the option-off path unchanged.

## What a fighter gives up by attacking

Compare choices in damage points. A hold keeps the aircraft available. A patrol commits it for the enemy turn.

| Choice | Score |
| --- | --- |
| Strike or sweep | Current score less healing forgone on the first attack |
| Hold unused | 0 |
| Patrol | Added protection less expected sweep loss |

Charge healing to the first attack by any aircraft, including bombers. This keeps a fleet of resting aircraft from raising the score a plan must reach to pass the no-progress check. Keep the sweep bonus that helps the search explore follow-up strikes separate from the actual score.

**Healing forgone** is `min(missing HP, resting heal) − min(missing HP, attacking heal)`. Use the starting base for both rates, even if a carrier moves. Follow `CvUnit::ActualHealRate`: flat, terrain and area healing apply in both cases. Its movement flag only checks actual movement, so calculate the two cases explicitly. Charge zero if the aircraft cannot heal, always heals, already moved or intercepted, or already attacked in this branch.

For example, an aircraft missing 8 HP that heals 15 normally and 5 passively would recover 8 HP at rest and 5 after attacking. Its first attack costs 3 points. Its second costs zero.

## One protection score for cities and units

Use the same targets and formula inside and outside the search area. Read friendly units, cities, carriers and anti-air from the simulated board where available. Use live positions for everyone else. Remove dead units and aircraft whose base the plan captured or sank.

Count enemy strike aircraft in cities even under fog, plus aircraft on visible carrier tiles. Exclude undetectable aircraft. Include fighters and missiles, and respect their legal target types and range. Ignore whether the enemy sees a target now and whether it has better targets in another war.

For each available enemy attack, estimate the value of one interception as `flight chance × covered share × interception chance × (damage prevented + extra damage dealt)`.

| Term | Reads as |
| --- | --- |
| Flight chance | `(current HP / max HP)²`. Start with exponent 2 as a named estimate. |
| Covered share | `best covered damage / (best covered damage + best uncovered damage)`. Take the best strike on each side of this interceptor's range. No covered target gives zero. |
| Interception chance | Success probability after evasion, using the interceptor's projected HP after combat and end-of-turn healing. |
| Damage prevented | Damage to the best covered target from `GetAirCombatDamage`. A successful interception cancels that strike. |
| Extra damage dealt | Interception damage less the damage the target would have dealt back. Use zero for a spent missile. |

Use projected HP for combat, including passive healing after an attack. Keep any damage cache local to one board evaluation unless its key covers changes in damage, base, target tile and garrison. Start with the existing combat helpers and profile before adding a cache across positions.

### Sweep risk

Estimate **expected sweep loss** as `sweep chance × (our loss − enemy loss)`. Use average damage from `GetSimulatedAirSweepDamage`. Count a lethal hit on our fighter as its full max HP.

An enemy fighter's **sweep gain** is the positive part of damage dealt less damage taken, before the lethal penalty. Its sweep chance is `flight chance × sweep gain / (sweep gain + best strike damage)`, or zero with no gain. Use the remaining flight probability for its strike. Charge the sweep to the first eligible interceptor in game priority order at the sweep target. Count each enemy action once.

For the first version, leave the defender's interception capacity unchanged by possible sweeps. This overvalues protection when sweepers are present. Average rolls also miss deaths that require a high roll. Check both effects in live games.

### Example: one bomber and one fighter

| Input | Value | Source |
| --- | --- | --- |
| Best covered and uncovered strikes | 30 and 10 | Example bomber targets |
| Interception damage and target retaliation | 20 and 8 | Example combat forecasts |
| Interception chance after evasion | 50% | Example fighter after healing |
| Healing forgone and strike score | 15 and 20 | Example first attack |

With no enemy sweeper or existing cover, the strike scores 5 after healing. The fighter can prevent 30 damage and deal 12 extra. The target can be a city or a rifleman.

| Bomber HP | Flight chance | Covered share | Patrol score | Choice |
| --- | ---: | ---: | ---: | --- |
| Full | 100% | 75% | 15.75 | Patrol |
| Half, same strike damage | 25% | 75% | 3.94 | Strike |
| Full, no covered target | 100% | 0% | 0 | Strike |

Now suppose an enemy sweep would kill our fighter at 40 HP after healing, take 20 damage and give up a strike worth 10. At full enemy HP the sweep chance is 67% and expected loss is 53.33 points. Even the first patrol loses to holding unused. A safe strike worth 5 still wins.

## Choose patrols on one board

Use one `ScoreAirPatrols` routine for hold estimates, completed plans and the leftover pass. A **sortie** is one potential enemy attack. Give an aircraft with two attacks two sorties. Use next turn's interception limits, since last turn's spent interceptions reset before the enemy moves.

1. Score existing cover from ground and naval anti-air and fighters already on duty. For each interceptor in `GetAirInterceptionValue` priority order, take the most valuable remaining eligible sorties up to its capacity. Break priority ties by distance to the target, then unit ID. A failed interception also spends a slot.
2. Consider available fighters in descending interception value, breaking ties by unit ID. Try adding each fighter to the accepted set. Repeat the same allocation including the candidate so a stronger fighter can displace weaker cover. Compare total protection less sweep losses before and after adding it.
3. Keep a fighter only for a positive improvement. Credit it with that difference. Rejected fighters consume no sorties. The sum of credits is the improvement over existing cover.

This greedy pass can miss a better allocation where ranges overlap. It gives a reproducible result regardless of hold order. With one bomber and two identical fighters covering the same targets, the first fighter takes the sortie and the second stays available.

## DLL implementation order

Work in `civ5-dll/CvGameCoreDLL_Expansion2`. Keep the scoring rules in `VoxTactical/CvTacticalAirSearch.cpp` so the simulator can extract them.

1. **Score attacks and holds.** Add the healing helper to `ScorePlotForAirStrike` and `ScorePlotForAirSweep`. Keep `A_FINISH_TEMP` for holding. In `ScorePlotForAirUnitMove` and `standDownAirGroup`, estimate the group's patrol value on the current board. Give the leader the value lost by removing one interchangeable fighter and distribute the balance over the other rows. Exclude estimates from `rankUnitGroups` so idle groups stay parked and patrols do not crowd land units out of the 19 slots.
2. **Find eligible fighters.** At the start of `addFinishMovesIfAcceptable`, include held fighters, fighters still available at an early finish, and survivors with moves after attacking. Read moves, damage and base from `SUnitStats`; `canUseForTacticalAI` reads the live unit. Exclude idle groups, spent aircraft and lost cargo. Make `moveCargoWithCarrier` update held aircraft too. Resolve existing patrols aboard moving ships from the ship's planned tile.
3. **Check safety.** Choose patrols on that board. Pass them explicitly to `GetSearchAirCover` only during final safety checks. The neighborhood cache omits off-duty aircraft, so check the selected list separately. Use the existing best-chance rule and 50% cap. Discard the selection on rejection. Intermediate moves still have to survive the search without promised cover.
4. **Score the plan.** Run ordinary placement, withdraw and operational progress checks with existing cover only. Leave `markCoverChanges` alone. Replace all estimated hold points with the selected patrol credits once in `iFinalPlotAdjustment`, using ten score units per damage point. Include early finishes with no estimate. A patrol alone makes no progress.
5. **Compare against standing still.** Calculate the added patrol value with no aircraft attacks on the starting board once per search, using the same eligible roster. Subtract it in plan score units from both scores before `ReachesNoProgressFloor` applies its 80% rule. Preserve the missing-floor sentinel and existing negative-score rule. Leave plan ranking unchanged.
6. **Execute.** Append `A_AIRPATROL` to `eUnitAssignmentType` in `CvTacticalAI.h` and add its log name. Replace the selected fighter's final `A_FINISH` or append a patrol for an early finish. Collect requests during execution. Only after all rows succeed, recheck eligibility, push `MISSION_AIRPATROL` and process those fighters. An interruption issues no patrols. Other held fighters remain available for later fights.
7. **Handle leftovers.** In `PlotAirPatrolMoves`, count posted fighters toward the base quota and use the same scorer on the live board for remaining slots. Leave fighters with no positive gain available to Homeland AI. Processing a patrol commits the fighter, so an earlier fight can still deprive a later fight of a useful attacker.

## Simulator and reference updates

In the sibling `vox-deorum-rl` checkout, keep the policy's finish command. The native final board decides whether a hold becomes a patrol.

| Area | Change |
| --- | --- |
| Extraction | Update `simulator/extract/manifest/tactical/scoring.json` and related manifests for the shared helpers and changed callers. Check that recordings supply enemy bases, aircraft and friendly targets outside the search. |
| Execution and checking | Mirror deferred posting in `simulator/src/execution/branch.cpp`. In `native_plan/combat.cpp` and `movement.cpp`, check hold estimates, final patrol credit and safety with patrols. Check placement without new patrols. |
| Teacher and reports | Map patrol to finish in `demonstration.cpp`, `observation.cpp` and `command_support.cpp`. Add names in `names.cpp`, `parity_cases.py`, `request_report.py` and `similarity_report.py`. |
| Documentation | Update `docs/execution/campaign/air-search.md`, `provider-engagements.md` and `docs/backlog.md`. In VD update both air references linked above and the fighter row in [unit AI concepts](../../developers/civ5-dll/unit-ai/concepts.md). |

Collect new teacher recordings before training. If old recordings lack required inputs, capture a common set with those inputs before comparing the two scorers.

## Verification

Add cases to `simulator/tests/execution/campaign/AirSearchTests.cpp`. Check these behaviors first:

| Case | Expected result |
| --- | --- |
| Same board, different hold order, group split or early finish | Same patrol set and final credit. Three fighters can split between strike, patrol and unused. |
| One bomber, several equal targets, including one across the search boundary | One sortie earns credit once. Changing the search boundary alone leaves protection unchanged. Check that moving a unit into danger does not profit from patrol credit alone. |
| Stationary rifleman safe only under patrol | Final safety passes with patrol and fails without it. Placement and progress stay the same. Patrol alone cannot qualify a withdraw or operational plan. |
| Existing anti-air, overlapping fighters, two attacks or two interceptions | Only added cover earns points. Last turn's interceptions do not reduce next turn's capacity. A stronger interceptor can replace a weaker one. |
| Wounded bomber, missile, enemy fighter, unseen city or carrier | Check the HP curve, legal targets, evasion, missile retaliation and carrier visibility. A captured base stops contributing. |
| Wounded friendly aircraft with two attacks | Pay lost healing once. Check passive healing near full HP, always-heal and last turn's interception. Unrelated resting aircraft do not change plan acceptance. |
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

**Replay the same recordings** to compare attack, patrol and unused rates for fighters with attack options. Count how often the 16 candidate plans disagree on holding, how often a hold wins, and how often an earlier patrol removes a later attack option. Measure time per completed position, completed positions per search and search time per turn.

**Run paired games with the same seeds** to compare actual interceptions, sweep losses, aircraft losses and damage taken from air attacks. To check the HP curve, join turn-start aircraft and legal targets to `TacticalCombats.csv`, including aircraft that stayed home. Compare observed flight rates by HP band with the estimate before adding predictors such as last turn's interceptions.
