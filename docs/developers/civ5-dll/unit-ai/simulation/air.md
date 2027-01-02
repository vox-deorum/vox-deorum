# Unit AI: Tactical Air Search

Tactical air search (`VOX_TACTICAL_AIR_SEARCH`) plans aircraft actions alongside ground and naval moves. The Vox Deorum Tactical Search game option turns it on, and its own row in `NewCustomModOptions.xml` defaults to 0. A single plan can move a carrier, sweep an interceptor, and follow an air strike with a ground attack. Set the row to 1 to keep air search with the game option unticked. With both off, the [operational loop](../commands/overview.md) and zone attacks run `ExecuteAirSweep` and `ExecuteAirAttack` before combat search.

See the [simulation overview](overview.md) for the shared combat search and [conventional air operations](../tactics/air.md) for aircraft ownership and the option-off path.

| Source | Responsibility |
| --- | --- |
| `NewCustomModOptions.xml`, `CustomMods.h`, `CustomMods.cpp` | Declare the option. |
| `VoxTactical/CvTacticalAirSearch.cpp` and `.h` | Air helpers, scorers, option cut, and per-position air and interceptor state. |
| `CvTacticalAI.h` | The position class's air members. |
| `CvTacticalAI.cpp` | Calls into air code during recruitment, expansion, and assignment application. |
| `VoxTactical/CvTacticalSearchShared.h` | Search internals shared with air scorers, and the declarations of the air strike and sweep scorers that the VDRL policy walk calls. |
| `CvPlot.cpp` | `GetBestInterceptor` selects for live combat. `GetInterceptorValue` checks eligibility and returns the same ranking value for the search's own selection. |

## Recruitment and actions

Aircraft use the `MS_AIR` strategy. They act from a base and have no end-of-turn plot score. A strike uses `A_RANGEATTACK`, or `A_RANGEKILL` for a certain kill; a sweep uses `A_AIRSWEEP`; standing down uses `A_FINISH_TEMP`.

Recruitment considers both the current base and eligible plots the carrying ship can reach this turn. If an aircraft needs that ship to move, the search recruits the ship too. Launch plots must fit the search area and its approach-to-target restrictions (`GetCargoLaunchPlots`). Once the ship moves in a simulated plan, its aircraft launch from the new plot, including for source-dependent combat modifiers.

`GetAirTargetPlots` uses the game's strike-validity check from the assumed launch plot through `CanAirUnitStrikeFrom`. After a [predicted withdrawal](scoring.md#defender-withdrawal), strikes also consider the defender on its new tile. Fighters can strike as well as sweep, so a fighter alone in reach can make a target ready for a zone attack or an operational fight. With air search off, fighters are reserved for sweeps, interception and patrol. If an unseen target first needs a fighter sweep for reconnaissance, `ExecuteSpotterMove` performs it before search; the fighter has then spent its attack and stays out of the plan.

## When a fighter stays on patrol

A **hold** leaves a fighter available. A **patrol** commits it to interception during the enemy turn. Native search waits for the final board to choose patrols because a later move can carry a fighter to a new base or move a threatened unit out of range.

```mermaid
flowchart TD
    A[Rank strikes, sweeps and holds] --> B[Select patrols on the final board]
    B --> C[Check safety with planned patrols]
    C --> D[Score placement and progress with existing cover]
    D --> E[Add patrol credit once]
    E --> F[Run the selected plan]
    F -->|Success| G[Post eligible patrols]
    F -->|Interrupted| H[Leave fighters available for replanning]
```

### Healing and holds

The first strike or sweep costs any aircraft, including a bomber, 10 points per HP of healing it gives up. `GetAirHealingCost` compares resting and attacking at the starting base, even if a carrier moves. Both rates include passive healing from flat bonuses, terrain and area effects and stop at full HP. An aircraft missing 8 HP that heals 15 at rest or 5 after attacking gives up 3 HP, costing 30 points. An aircraft that cannot heal, always heals, already moved, attacked or intercepted pays nothing.

Attacking clears the aircraft's group even on a sweep that spends no attack. This keeps the follow-up strike from paying twice. [Idle checks](#idle-groups) use the pre-healing strike rank so a wounded aircraft can reconsider a marginal strike after ground attacks weaken its target.

A hold scores zero. After [recruitment](../tactics/air.md#recruiting-patrol-fighters) and the [participant cut](#aircraft-groups-and-limits), `InitAirPatrolEstimates` scores all retained fighters together on the starting board. The sum sets the [standing-still allowance](overview.md#acceptance-and-replay). Each fighter's contribution helps rank holds without changing the score or making equivalent plans differ by action order.

### Choosing patrols

`ScoreAirPatrols` evaluates holds, completed plans and the [later patrol pass](../tactics/air.md#patrol-selection). It uses our cities and surface units inside and outside the engagement, with planned positions and damage where available. It takes enemy aircraft from the [danger map](../concepts.md#known-aircraft). It does not estimate whether an enemy has better targets in another war.

1. Start with posted fighters and ground and naval anti-air. A **sortie** is one possible enemy attack. An aircraft with two attacks contributes two sorties. Use fresh interception limits for the enemy turn.
2. Forecast sweeps first. Allocate the most valuable remaining strikes in `GetAirInterceptionValue` priority order, breaking ties by distance to the covered target, then unit ID. Each sortie can earn credit once. Even a failed interception uses a slot.
3. Try each candidate fighter in descending interception value, then unit ID. Recompute sweep choices and strike allocation with that fighter, so stronger cover can replace weaker cover. Keep it only if the total after sweep losses improves. Credit it with the difference.

This greedy selection can miss a better combination where ranges overlap. It gives the same result regardless of hold order. With two identical fighters covering one bomber's only attack, one patrols and the other stays available.

### Value of stopping a strike

`credit = chance to strike × covered share × interception chance × (damage prevented + 5 × extra damage dealt)`

| Term | Reads as |
| --- | --- |
| Chance to strike | [Flight chance](#measured-flight-rates) less the chance of sweeping instead. |
| Covered share | Best covered damage divided by the sum of the best covered and uncovered damage, using this interceptor's range. No covered target gives zero. |
| Interception chance | Chance after evasion, using the interceptor's projected HP after combat and healing. Zero damage earns no credit. |
| Damage prevented | Damage to the best covered target, including the garrison's share of a city strike. A missile targets a unit even in a city. |
| Extra damage dealt | A damaging interception cancels the strike before retaliation. Subtract the retaliation the target would have dealt, keeping negative differences. A spent missile earns no exchange credit. Each extra HP is worth half the 10 points of a direct attack. |

### Measured flight rates

Three recorded AI games counted enemy aircraft with a target in reach from turn 335 onward. `SPatrolBoard::forecast` uses the last column for each sortie. The old estimate was the square of the aircraft's remaining HP fraction.

| Aircraft | Cases | Observed strike rate | Old estimate | Flight chance |
| --- | ---: | ---: | ---: | ---: |
| Bombers | 1,521 | 46% | 80% | 50% |
| Fighters | 1,267 | 12% | 91% | 35% |

Wounded bombers flew at least as often as healthy ones. Fighters get a higher chance than their observed strike rate because they can also sweep. Missiles were unmeasured and still use the HP estimate. Human players may fly more often.

### Sweep risk and interception capacity

For each enemy fighter, `SPatrolBoard` records responders in game priority order for each sweep tile, keeping the lowest plot index for each distinct order. It forecasts damage once per fighter pair on this board. Each trial uses the first active responder on each tile. Ground or naval anti-air can shield a fighter because a sweep against it deals no damage.

The enemy chooses the highest positive gain in average HP dealt minus HP lost, breaking ties by lowest plot index. With no gain, sweep chance is zero. Otherwise `sweep chance = flight chance × gain / (gain + best strike damage)`. The risk of losing our fighter affects the cost we assign, while the enemy chooses using average HP.

| Highest damage roll against our fighter | Cost per answered sweep | Example: 100 max HP, 38 lost, 23 dealt on average |
| --- | --- | ---: |
| Fighter survives | HP lost − HP dealt | 15 points |
| Fighter could die | 10 × (max HP − HP dealt) | 770 points |

`answerSweeps` tracks the probability of each remaining slot count. It processes independent sweeps by descending gain, then enemy ID and sortie order. For a sweep of probability `p`, fraction `p` of each positive count moves down one slot, or to zero for a lethal response. Only that fraction pays the cost. The forecast keeps the original responders and ignores HP changes between nonlethal sweeps.

For example, three independent 50% sweeps costing 100 points each leave these chances for a later bomber:

| Starting slots | Expected cost by sweep | Total cost | Chance of a free slot |
| --- | --- | ---: | ---: |
| 1 | 50 + 25 + 12.5 | 87.5 | 12.5% |
| 2 | 50 + 50 + 37.5 | 137.5 | 50% |

Weight the kth assigned strike by the chance that at least k slots remain. Omit that sortie's own possible sweep when computing availability. A fighter that flies for certain and sweeps half the time still has a 50% chance to strike into full cover if it is the only enemy.

### Example: attack or patrol

Suppose our fighter can attack for 20 damage at a cost of 16 HP of healing, worth 40 points. It could instead answer one bomber. Assume no sweeps, other cover or other score changes.

| Input | Value | Source |
| --- | --- | --- |
| Bomber flight chance | 50% | Recorded-game estimate above |
| Best covered and uncovered damage | 30 and 10 HP | Example rifleman and alternative target |
| Interception damage and rifleman retaliation | 47 and 4 HP | Example combat forecast |
| Interception chance after evasion | 50% | Example fighter after healing |

Stopping the strike protects 30 HP and deals 43 extra damage, worth 245 points. The covered share is 75%, giving 45.94 expected points before rounding. Patrol beats the 40-point strike. With no covered target, patrol earns zero and the fighter attacks.

Now start with no target in reach and move the rifleman under cover as the bomber's only target. Assume safety passes and placement costs 30 points. The covered share rises to 100%. The search can favor drawing the bomber into range:

| Interception chance | Protection | Exchange | Patrol credit before rounding | Net after placement |
| --- | ---: | ---: | ---: | ---: |
| 33% | 4.95 | 35.48 | 40.43 | +10 |
| 50% | 7.50 | 53.75 | 61.25 | +31 |

### Final safety and orders

`selectAirPatrols` considers surviving, unblocked fighters with moves left, including holds, unused fighters at an early finish and eligible aircraft after attacking. It follows the planned carrier position even for fighters already on duty and drops cargo lost with its ship.

`GetSearchAirCover` checks the planned fighters' ranges and projected interception chances directly because they have yet to go on duty. Final safety takes the best existing or planned chance up to the [50% cap](../concepts.md#our-interceptors) for every covered unit, even when slots are scarce. Intermediate moves still need to survive without promised cover. Only the [completed-plan score](scoring.md#completed-plan-score) limits credit to available interceptions.

For each selected fighter, the search replaces `A_FINISH` with `A_AIRPATROL` or adds a zero-move row at early finish. `ExecuteUnitAssignments` collects these requests and rechecks eligibility after every row succeeds. Only then does it issue `MISSION_AIRPATROL` and process the fighters. The operational loop treats a patrol as a hold during an interrupted attempt.

## Interception and uncertain damage

Each position tracks used interceptions, damage, and lost air bases, keyed by unit ID, which is unique across players. City damage is keyed by the negated city ID. `GetBestInterceptorInPosition` selects among visible interceptors using the game's ranking rule, adjusted for what the plan has already done. Strike and sweep damage use both sides' projected HP. A strike uses the full combat modifiers at the proposed launch and target plots, including nearby cities, beliefs and defending generals. These bonuses come from the current board, so a planned move or kill does not update nearby auras. The search caches damage for a hit and applies interception separately. Every engagement spends an interception, even if interception fails.

The search keeps two damage records:

| Record | Purpose |
| --- | --- |
| Certain damage | Updates HP used for kill decisions. A planned kill requires enough damage and a strike with a sure landing. |
| Uncertain damage | Stores expected damage from strikes an interceptor may stop. It affects later damage rewards without allowing the search to assume the target is dead. |

`ScoreAttackDamage` credits unit damage up to the HP expected to remain after earlier uncertain strikes, then weights it by the landing chance. City damage is credited up to the expected city HP plus 2 for a ranged attacker or 10 for others, also weighted by the landing chance. A non-capturing strike clamps city damage to one below the city's previous HP, with a landing-weighted bonus of up to 3 for excess damage when the city had more than 1 HP. Kill bonuses also account for landing chance and the chance the target is still alive, preventing repeated rewards for the same kill. The bonuses for spreading a plague and for plundering a city are weighted by the landing chance too. Splash damage earns an aircraft nothing, since air strikes do not splash.

A missile targets the unit on the planned plot, even inside a city. Without a unit it has no target. A bomber strikes the city itself, so incidental garrison damage earns no uncertain kill bonus.

For example, a missile dealing 30 damage to infantry with 15 HP at a 60% landing chance earns 9 expected damage and 60% of the kill weight. The infantry stays alive in the plan. A second identical strike adds only 24% kill weight (60% of the remaining 40%). Neither missile damages the city.

The focus-fire bonus reads the target's HP after credited damage, which can be negative for a city: 40 credited melee damage against a 30 HP city leaves −10 HP and earns the full 40 as focus bonus.

Sinking a ship or capturing a city marks the base of its visible enemy aircraft as lost, so they no longer intercept or threaten friendly units. A ship sunk inside a city that holds still takes its cargo down, as the game kills a transport's cargo wherever it dies. Sinking an enemy ship also scores its visible aircraft cargo.

An air strike, ranged attack or melee attack that kills the garrison without taking the city leaves the city hostile. The search can still target it, and pathfinding respects its zone of control. A later capture counts the city once and skips the dead garrison.

The search declines a strike or sweep that costs HP and could leave fewer than 3 HP, counting damage from earlier planned sorties. This check uses the highest damage roll of the target or swept interceptor. For example, a city that deals 29 to 38 damage turns away a bomber with 40 HP and accepts one with 41 HP. A damaged aircraft follows the same rule, with no separate HP limit, so a bomber with 20 HP can still attack a target that deals at most 10. Missiles and other expendable aircraft can still attack, as can aircraft under `AL_BRAVEHEART`. The same rule applies to strikes valued by a sweep. Scoring and later sorties use the average roll, weighted by the chance of each outcome. If a visible interceptor could destroy the aircraft, the survival check alone squares the chance of getting through. For example, at 50% interception risk, the check gives the lethal outcome 75% weight. An interception can still destroy an aircraft that passes this check. The rule guides planning only; command legality stays the same.

## Why a sweep can be worth choosing

A sweep earns a plan score for the damage it trades with its interceptor. Its main benefit may come from helping later strikes, so it also gets a separate **ranking bonus**: the best improvement in strike value available to each remaining aircraft, including the sweeper's interchangeable group mates and the sweeper's own remaining attack, scored from its state after the sweep. Sweep damage is calculated from the assumed launch plot, so a planned carrier move changes it. That improvement includes both a better landing chance and lower interception losses. Strike value comes from the strike scorer itself, so a missile gains nothing against a city with no unit in it.

`RankScore()` uses this bonus when pruning and ordering choices. The bonus never enters the final plan score, so the search must actually follow the sweep with useful actions to realize that value. `GetAirSweepPlots` offers one sweep per distinct interceptor covering an enemy plot in range, using the covered plot nearest the tactical target.

A missile at a base likely to be lost gets a strike bonus. The test checks only the two base-loss conditions from `ShouldRebase`, a city in danger of falling or a carrier projected to die next turn; it skips the other `ShouldRebase` triggers, such as moving a wounded aircraft that can heal. This encourages firing the missile before it is destroyed. Reusable aircraft get no such bonus because they can rebase. Fired missiles and aircraft predicted to die leave the available-unit list.

### Sweeps without an interceptor

A fighter with ground attack damage also hurts parked aircraft and anti-air units when no interceptor meets its sweep. `GetUnopposedSweepPlots` offers such a sweep over an enemy plot in range when the plan expects no interceptor there and the sweep would damage at least one unit we know of. Of the plots with the same victims, it keeps the one nearest the tactical target. Both the offer and the damage need the `BALANCE_AIR_UNIT_CHANGES` mod option, which Vox Populi turns on.

| Part | Rule |
| --- | --- |
| Victims | Enemy aircraft and units able to intercept, on the target plot and the plots next to it. The plot must belong to somebody else. Missiles and carried aircraft are spared. The plan leaves out units we cannot see, though the real sweep hits them too, and units it has already killed. A defender the plan has pushed away counts on its new plot. |
| Damage | The fighter's ground attack damage to each victim, up to the HP the victim has left. |
| Score | The total damage × planned HP / max HP of the fighter, at least 1. A hidden interceptor is a bigger risk to a wounded fighter. Each victim counts only up to the HP expected to remain after earlier uncertain strikes. The plan records the damage in full. |
| Minimum HP | The fighter needs the [minimum HP from RISK](../flavors/scoring.md#risk-thresholds), counting damage from earlier planned sorties. |
| Cost | A move and no attack. Without the ability to move after attacking, the fighter is done for the turn. A kill heals a fighter with that promotion, unless the fighter cannot heal. |
| Sight | Shows the target plot and its neighbors for this turn. Each plot that was out of sight earns 1 point, once per plan. An enemy unit or enemy city found there makes the search execute the plan so far and start again. |

For example, a fighter on 60 of 100 HP with 10 ground attack damage sweeps a city with two parked bombers on 100 HP and 5 HP. The sweep removes 10 + 5 = 15 HP and scores 15 × 60 / 100 = 9.

A sweep that expects an interceptor follows the rules above instead and ignores the minimum HP.

## Keeping the search bounded

### Aircraft groups and limits

Aircraft are interchangeable when they share owner, type, base, promotions, HP, moves, attacks made, and whether they need their carrier to move. Base means the carrying ship when aboard, otherwise the plot. Only the lowest-ID available member proposes actions. Standing that member down also stands down the rest of the group in ID order. The expansion loop adds each combo move through `addAssignmentsWithAirGroups`, which applies the one or two rows and then this group rule, so the rule lives in one place.

| Limit | With air search enabled |
| --- | --- |
| Participants | 19 land units, sea units, and aircraft groups combined; each aircraft group counts once. A group that needs its carrier to move takes a second slot for its carrier unless the carrier is already kept, and is dropped if the carrier cannot be kept. An idle group (below) counts like any other. |
| Positions | Up to 10,000 positions per search. |
| Assignments | The shared pool has 3,000 rows per expansion. Each aircraft leader keeps at most the per-unit choice limit plus a stand-down action, regardless of how many targets it can reach. |

`getPreferredAssignmentsForAirUnit` scores each candidate once into reusable scratch rows outside the pool, then copies only the retained choices into the pool. `getUnitsToDropWithAircraft` enforces the participant cap.

Useful strikes and sweeps compete normally. Ordinary participants and their required carriers take priority over patrol-only groups. For spare places, `rankUnitGroups` estimates one fighter from each group against existing defenses. An idle group can still patrol. A group with no positive option or viable follow-up drops out.

For example, two groups covering the same bomber might rank at 75 and 60 separately. If both fit, the joint forecast can give them 75 and 0. If only the second remains, it earns 60. The group leader gets the last remaining member's credit and `standDownAirGroup` distributes the rest. A hold bonus of 75 adds 75 to `RankScore()` and 7 to the [queue heuristic](scoring.md#last-round-heuristic-quirk).

### Idle groups

An **idle group** offers only stand-down. The importance pass records the best strike rank before healing costs and nearby interceptors for land-based groups with no positive option. Spending an interception, losing a base or damaging a recorded interceptor makes the search score the group again.

| Best strike at the root | When the group can stay idle |
| --- | --- |
| Below -100 rank (a loss of more than 10 damage points), or no acceptable strike | Until an interceptor changes. |
| -100 through 0 | Only while no target has taken planned damage (including uncertain damage), no uncertain kill is pending, and no enemy city is surrounded. |
| Positive, but ruled out by survival | Always rescore. |

A carrier move can change which strikes a sweep helps, and a jammer move can change coverage. Searches with carrier aircraft, or by a player with a jamming unit, skip the middle shortcut. Teammates' jammers do not move during a search. Aircraft aboard ships always get full scoring.

Carrier danger includes all aircraft aboard, even those outside the search, except cargo the plan has already spent.

Equivalent-position pruning compares interceptor state and damage records as well as the normal combat state (`airStateEquals`). It also compares the damage each sweep dealt and took, since only a sweep that meets an interceptor spends an attack. These records survive expansion so later comparisons can still use them.

### Air caches

Ranking a sweep rescores other groups' strikes, so the search caches values for the lifetimes below. Expanding a root position or calling `ResetAirSearchCaches` clears the interception-damage, interceptor-value and air-option caches.

| Cached value | Kept for | Notes |
| --- | --- | --- |
| Strike damage | One search | Stored in the attack cache that land ranged attacks use. Damage never depends on interceptors, so the landing chance is still computed on every call against the interceptors the position has left. |
| Interception damage | One search tree | Keyed by interceptor, attacker, target plot, the damage the position assumes for each, and the damage roll. |
| Interceptor value over a plot | One search tree | Keyed by interceptor, target plot, and the damage and interceptions the position assumes for the interceptor. |
| Positive air options per state | One search tree | Unsorted positive options for all leaders scored in one air state. Each expansion starts with no selected slot. A key longer than 1,024 integers bypasses the cache; the 512 slots collide by hash and a key mismatch clears the selected slot, so collisions discard rows rather than mixing states. |
| Strike value per aircraft and target | One expansion | Leaders fill these values as they score strikes. Every sweep compares against them. |
| Best interceptor per attacking player and target | One position | Strikes and sweeps share the choice, including no interceptor. Concealed and stealth aircraft check visibility individually. Each hypothetical sweep uses a separate cache for follow-up strikes. |
| Strike gain per aircraft and swept interceptor | One expansion | For a certain sweep that damages only the interceptor, other aircraft reuse their best gain for the same damage. Different damage also gives the same gain when the sweep spends the last interception and the interceptor cannot take direct or splash damage from a strike. The sweeper always uses its own remaining moves, attacks and HP. |
| Target and interceptor candidates | One search | Which plots an aircraft can reach and which units could intercept there. The best interceptor is still chosen per position. |
| Carrier reach | One recruitment or search | Executed moves can change routes. |

`makeNextAssignments` marks each expansion with `BeginAirExpansion` and `EndAirExpansion`, and only marked expansions use the interception and strike-value caches. Callers outside a search, such as the simulator's command checks, compute these values directly because executed moves change the real units.

## Support and execution

Aircraft receive no support-placement moves: their final positions and strikes are omitted from support checkpoints. A plan with only aircraft needs no support search.

Replay issues `MISSION_RANGE_ATTACK`, which `CvUnit::PushMission` validates and converts to a move mission for aircraft. A sweep runs only if it meets an interceptor or damages a unit we can see (`HasVisibleGroundSweepTarget`). Replay skips aircraft that died earlier and leaves aircraft that did not act unprocessed so later patrol work can use them. Strike result checks still apply, including the [surprise kill rule](overview.md#acceptance-and-replay) for ranged shots: a strike that unexpectedly kills its target lets the plan continue if no later row targets that tile.

`PerformRangedOpportunityAttack` handles aircraft through its stationary, greedy branch. They reach the learned policy only through coordinated attack search.
