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

Both attack paths add potential patrols after choosing spotters. A fighter can cover a threatened unit or city near the objective even if it cannot attack the objective. Patrol alone cannot start a fight. Groups with useful attacks get priority under the 19-participant limit. The search ranks patrol-only groups for spare places by what each would add to existing cover.

The first strike or sweep costs 10 points per HP of healing the aircraft gives up. Passive healing still applies. Standing down scores zero. A joint forecast for the retained roster gives holds a ranking bonus and sets the amount to subtract from both sides of the progress check. The search scores actual patrols once, on the final board.

`ScoreAirPatrols` starts with posted fighters and ground and naval anti-air. It tries each available fighter in interception priority order, keeping only improvements. Each enemy attack can earn credit once. A damaging interception cancels the attack before the target retaliates.

`credit = chance to strike × covered share × interception chance × (damage prevented + 5 × extra damage dealt)`

- Flight chance is 50% for bombers and 35% for fighters, estimated from three recorded AI games. Missiles use the square of their HP fraction. Subtract the chance of an enemy sweep to get strike chance.
- Covered share is the best covered strike divided by the sum of the best covered and uncovered strikes. Each fighter uses its own interception range.
- Extra damage is interception damage minus the retaliation the target would have dealt. It is zero for a spent missile. Preventing 30 damage and dealing 47 instead of 4 is worth 245 points before weighting.

Enemy fighters prefer sweeps with a favorable exchange. A sweep our fighter survives costs 1 point per net HP lost, the same as HP a patrol protects. If the highest damage roll could kill the fighter, the sweep costs 10 points per HP of its full health, less the damage it deals. For example, losing 38 HP and dealing 23 costs 15 points at full health, and 770 if the worst roll would be fatal. Sweeps consume the same interception slots as strikes. Three independent 50% sweeps against one slot leave a 12.5% chance of answering a later bomber. The forecast keeps the original responders and ignores damage between nonlethal sweeps.

Final safety can use selected fighters up to the usual 50% cover cap. It discounts danger for every covered unit even when interception slots are scarce. Placement and progress use existing cover. The search emits `A_AIRPATROL` for selected fighters, then posts those still eligible only after every row succeeds. Interrupted plans leave the fighters available.

## Interception and uncertain damage

Each position tracks used interceptions, damage, and lost air bases, keyed by unit ID, which is unique across players. City damage is keyed by the negated city ID. `GetBestInterceptorInPosition` selects among visible interceptors using the game's ranking rule, adjusted for what the plan has already done. Strike and sweep damage use both sides' projected HP. A strike uses the full combat modifiers at the proposed launch and target plots, including nearby cities, beliefs and defending generals. These bonuses come from the current board, so a planned move or kill does not update nearby auras. The search caches damage for a hit and applies interception separately. Every engagement spends an interception, even if interception fails.

The search keeps two damage records:

| Record | Purpose |
| --- | --- |
| Certain damage | Updates HP used for kill decisions. A planned kill requires enough damage and a strike with a sure landing. |
| Uncertain damage | Stores expected damage from strikes an interceptor may stop. It affects later damage rewards without allowing the search to assume the target is dead. |

`ScoreAttackDamage` credits unit damage up to the HP expected to remain after earlier uncertain strikes, then weights it by the landing chance. City damage is credited up to the expected city HP plus 2 for a ranged attacker or 10 for others, also weighted by the landing chance. A non-capturing strike clamps city damage to one below the city's previous HP, with a landing-weighted bonus of up to 3 for excess damage when the city had more than 1 HP. Kill bonuses also account for landing chance and the chance the target is still alive, preventing repeated rewards for the same kill. The bonuses for spreading a plague and for plundering a city are weighted by the landing chance too. Splash damage earns an aircraft nothing, since air strikes do not splash.

For example, a strike that would deal 40 damage to a unit with 30 HP, but has a 50% landing chance, receives credit for 15 expected damage. The search keeps the target alive so later actions cannot rely on that kill. The focus-fire bonus reads the target's HP after credited damage, which can be negative for a city: 40 credited melee damage against a 30 HP city leaves −10 HP and earns the full 40 as focus bonus.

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
