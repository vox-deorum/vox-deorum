# Unit AI: Tactical Simulation Scoring

The [command loop](../commands/overview.md) ranks its offers by [priority](../commands/value.md); tactical search then ranks plans for one fight or positioning task. Each plan is a sequence of unit actions, called **assignments** in `CvTacticalAI.cpp`.

The search uses an **assignment score** to choose what to explore and a **plan total** to choose among completed plans.

The assignment score arithmetic and clamp live in `CvTacticalAI.h`, the plan total in `CvTacticalAI.cpp` and `CvTacticalAI.h`, and the [trade score](#trade-routes) in `VoxTactical/CvTacticalTradeSearch.cpp`.

```mermaid
flowchart TD
    START["Score starting tiles for comparison<br/>Add zero to the plan"] --> TRY["Interim: rank actions on a partial plan<br/>Other units can still change the board"]
    TRY -->|"Move, attack, pillage, heal, or hold"| SCORE["Add damage and bonuses<br/>Store this unit's interim plot score"]
    TRY -->|"Release the unit: A_BLOCKED"| KEEP["Keep the plan total as it is<br/>Leave remaining moves available"]
    SCORE --> NEXT{"Plan complete?"}
    KEEP --> NEXT
    NEXT -->|"More actions to try"| TRY
    NEXT -->|"Yes"| CHECK["Final: check committed units for safety"]
    CHECK -->|"Safe or allowed"| PLACE["Replace interim positioning<br/>Compare ending and starting tiles"]
    PLACE --> RANK["Rank completed plans<br/>Damage, bonuses, positioning, and trade gain"]
```

This page covers land and naval combat. See the [simulation overview](overview.md) for the search procedure and [air search](air.md) for aircraft, which score strikes and sweeps without an end-of-turn plot score.

## Assignment score

The assignment score compares a proposed action with the unit's previous assignment, or with its starting plot score if it has not acted:

`assignment score = new plot score - old plot score + 10 * (damage delta + bonus)`

| Term | What it measures |
| --- | --- |
| Damage delta | Damage dealt minus damage received, plus credited healing. `ScoreAttackDamage` caps unit damage at remaining HP and allows limited city overkill. Combat strength uses the planned board for flanking, adjacency, auras and [support units](#support-in-attack-forecasts); splash and repeat attacks are approximated. |
| Bonus | Rewards for outcomes such as kills, captures and pillaging, or preferences such as focus fire. The [scale table](#scale-of-the-scoring-items) shows their size after the 10× weight. |
| Plot score | `ScorePlotForCombatUnitMove` combines ten times plot desirability with danger and smaller preferences such as staying near a friendly city or saving moves. An assignment uses the change in plot score; the plan stores the new value. |
| Score range | Components and the combined assignment score are clamped to the signed 16-bit range, so large penalties cannot wrap into rewards. |

An attack that deals 30 damage, takes 10, earns a kill, improves the plot score by 20 and earns no other bonus:

| Part | Calculation | Value |
| --- | --- | --- |
| Plot change | new plot score − old plot score | 20 |
| Damage delta and kill bonus | 30 dealt − 10 taken + 15 (kill bonus) | 35 |
| Weighted damage and bonus | 10 × 35 | 350 |
| Assignment score | 20 + 350 | 370 |

### What each action scores

| Action | Plot score | Damage or healing | Example bonuses |
| --- | --- | --- | --- |
| Move | Destination. Can gain points for closing on the target. | Damage on movement, if the unit has that ability. | Capturing a civilian or clearing a camp. |
| Melee attack | Current tile, or the target tile if the unit advances. | Damage dealt and taken. | Kill or city capture. |
| Ranged attack | Firing tile, evaluated after the shot. | Damage dealt. | Kill, shooting the requested target, or keeping moves to withdraw. |
| Pillage | Current tile after pillaging. | Healing or damage from pillaging. | Pillaging a damaging improvement, a strategic resource or a rough-terrain route. |
| Heal in place (`A_HEAL`), for an eligible damaged unit with full moves | Current tile after healing, with provisional danger and any frontline fortification credit. | HP restored, minus any expected damage from an adjacent enemy citadel. | A third of the fortification ability's damage per adjacent enemy. |
| Hold in place (`A_FINISH_TEMP`) | Current tile, with provisional danger and any frontline fortification credit. | Expected damage from an adjacent enemy citadel, if any. | A third of the fortification ability's damage per adjacent enemy, with full moves. |
| Release the unit (`A_BLOCKED`) | Keeps the provisional value until the plan is complete. | Adds none. | Adds none. Remaining moves stay available for later tasks. |

- The healing a unit would get takes its medic bonus from where the position has the search's units. A unit the plan has moved counts from its new tile and a unit it has killed gives nothing. Every other unit, including support units placed after the plan, counts from its current tile. The score keeps the value it had when the hold or heal was offered. The final safety check works it out again with the final positions.
- A unit whose planned damage kills it earns no credit for healing from a pillage (its own or a neighbor's), Repair Fleet or a placed medic, and a placed general or admiral earns no coverage points for it.
- A ranged unit gets a hold or heal offer only when no shot qualifies in the local search.
- A Withdraw search adds the hold or heal even when a shot qualifies, so staying still competes with a parting shot.
- In a Withdraw search, healing credit on a plot with danger is half, rounded down.
- The starting assignment (`A_INITIAL`) records the starting plot score as the reference for later candidates. The starting value cancels when the plan is complete.

Splash and area damage follow these rules:

- As in the game, only a shot splashes: a ranged attack, or ranged support fire on a unit that can defend. An air strike never does.
- Splash lands only on plots the attacker could strike. For example, an archer with splash shoots A from two tiles away: a wounded unit next to A dies only if it is also within the archer's range and sight.
- Splash is no larger than the hit that lands on the target, which stops at the target's remaining HP (a city keeps 1). Finishing a unit with 5 HP left splashes at most 5.
- Splash and area damage hit both enemy combat units on a tile. For example, a splash of 5 kills an embarked warrior with 4 HP while the ship above it survives.
- A ranged attacker with stationary tile damage (Siam's Suea Mop deals 15) also damages every enemy combat unit on the target's tile, up to the hit that lands. It must not have moved or attacked yet, in the game or in the plan. In a city this adds to the garrison's share of the hit: a garrison that absorbs 8 takes 23.
- An enemy that any of this damage kills leaves the planned board at once and counts as one kill. Later units can move through its tile and cannot target it. A unit stacked with it that survives stays a target, and a city stays hostile without its units.
- A plan with such a kill passes the progress test like one with a direct kill.

### Defender withdrawal

Before scoring a melee blow, the search checks the defender's withdrawal chance and the three directions away from the planned attack origin. It treats the escape as certain only when all of these hold:

- The chance beats the maximum roll of 90.
- We can see at least one tile that is a legal destination for the defender and any required escorts together. A prior move can block or free the last exit.
- In Vox Populi, the defender has not already withdrawn this turn.

A direction we cannot see never raises the chance. This matters only with the Community Patch alone, where each blocked direction lowers it.

For example, suppose the defender has 20 HP and the melee exchange would deal 30 and cost 15. With every exit blocked, the search scores the kill and the 15 damage taken. With a certain escape, neither unit takes melee damage. Ranged support fire resolves first: an 8 HP hit leaves the escaping defender with 12 HP, while a 20 HP hit kills it before withdrawal. Only the shot and its actual collateral damage count toward damage on an escape. A unit that damage kills, stacked with the defender or beside it, leaves the planned board and counts as one kill. A unit stacked with it that survives stays a target, unless it retreats along with the defender.

#### Where the defender goes

The normal unit AI, policy search, RL capture and the simulator all predict the retreat tile this way, so the search can follow the defender there.

- The search follows a sole legal exit that we can see, or a visibly legal exit with strictly fewer adjacent enemies of the defender than every alternative. It counts after support casualties and before the attacker advances. The search draws no random number.
- A tile under fog stays a possible exit unless the terrain, improvement or city we remember there rules it out, and it is never the predicted one.
- For that count, a tile we cannot see fully may hold as many units as the rules allow on any tile.

The search restarts instead of following the defender when:

- unseen units could change which exit wins, or two exits tie, even if the game could settle the tie by counting friends;
- the attacker might capture the defender;
- another unit shares the defender's tile or stands on the destination, such as an escort that retreats with it;
- the destination is outside the tactical plots; or
- the plan cannot show the move, for example when the defender provides an aura or the move changes embarkation.

The melee attack's mission still targets the original tile. When the retreat is predicted, a second unit can attack the same defender on its new tile in this plan. In the example above, an archer dealing 15 damage there earns the kill against the remaining 12 HP. Later actions also see the defender blocking movement and threatening units from its new tile.

#### What an escape is worth

The attacker normally advances, pays movement and keeps its attack. The defender still counts for danger and grants no kill rewards for escaping. If the danger map is out of date, planning around the moved defender refreshes it first. When the retreat tile is unknown, danger to a civilian on the vacated tile is worked out for that plan alone.

Support damage or a guaranteed advance counts as progress. In a Withdraw search the advance instead contributes to the usual placement comparison. Spending the defender's escape alone earns no bonus, and neither the attack nor its restart counts as progress.

### Support in attack forecasts

An attack forecast counts Great Generals, Great Admirals and siege towers (units with a sapper modifier) at the strength the game would use. `SCombatNeighborhood` carries each combatant's leadership modifier and the attacker's sapper modifier against an attacked city, so range, domain, embarkation and units that get no general bonus follow the game's rules. Several auras of one kind give only the strongest.

| Source | Counted when |
| --- | --- |
| Any great general, admiral or siege tower | Its aura covers the attack from its planned plot. A killed or captured provider stops counting. |
| The general, admiral and siege tower the search chose to move (`SSupportSlots`) | It can still reach a tile whose aura covers the attack this turn. See [support placement](overview.md#support-placement) for the choice. |

A general or admiral is measured to the tile the attack is made from, at full strength anywhere in range, and a siege tower to the city, at half strength on the edge of its range. Enemy support is never assumed to move, and aircraft get no assumed support.

Reach uses the freed plots at the time of the attack. Suppose an enemy unit blocks the only path from our general to the tile our swordsman will attack from. If the plan's archer kills that blocker first, the swordsman's forecast includes the general. If two defenders share that tile, it stays blocked until both are gone. If only the swordsman's own attack would clear the path, it does not. Reaching a tile is not a promise: one general that could reach either of two distant attacks counts for both, and placement can keep it off a dangerous tile.

A predicted [withdrawal](#defender-withdrawal) limits what an attack can count, because no support moves before it:

| Attack | Forecast |
| --- | --- |
| Its own forecast predicts the withdrawal | Only support already in place, including for the attacker's ranged support fire. |
| It comes before a later withdrawal, or a restart marker follows a withdrawal, and it counted a move | The [attack order is rejected](overview.md#support-placement). |
| The withdrawal happens only with moved support | The attack is rejected, even as the only attack. |

The last case arises when the supported support shot's splash kills the unit blocking the only exit and the weaker shot does not. Neither forecast then matches what placement can do.

### Why a hold has an interim score

`A_FINISH_TEMP` means the search has proposed that **this unit** stay where it is. Other units can still kill a threat or move next to it.

| Stage | Danger check | Effect |
| --- | --- | --- |
| Proposal (`EM_INTERMEDIATE`) | The lighter penalty, plus a quick safety check that can allow for friendly help. | A hold that another unit makes safe later in the plan is not rejected. |
| Completion (`EM_FINAL`) | Counts which enemies remain and which friendly units end their turns nearby. | Can double the danger penalty for an isolated unit even when the underlying danger is unchanged. |

If the unit's position is accepted, the search appends `A_FINISH`. A unit released with moves left can still withdraw, so its plot score affects ranking without imposing an end-turn safety check.

### Scale of the scoring items

These values come from `CvTacticalAI.cpp` and `CvTacticalTradeSearch.cpp` and include the 10× weight where it applies.

| Item | Points | Enters plan ranking? |
| --- | --- | --- |
| City capture | 1,000 | Yes |
| Civilian capture | 1,500, or 200 for a worker | Yes |
| Empty barbarian camp | 1,000 | Yes |
| Direct unit kill | 150 | Yes |
| Damage and credited healing | +10 per HP dealt or restored; −10 per HP taken | Yes |
| Enemy citadel | Interim, on any tile with hostile improvement damage of 25 or more unless the frontline citadel or city bonus applies: 134 with movement left, otherwise 67. At turn end or the starting reference, on any tile with hostile improvement damage: one-third of its improvement damage. | Interim, starting reference and final plot scores |
| Our frontline citadel or a frontline city | For a land unit, base 67, or 33 with range 1 or less when it has land friends beside it and no adjacent land enemy. Enemy distance must be below 3, and a city projected to fall loses the bonus. | Interim, starting reference and final plot scores, using the rules for each stage |
| One tier of enemy-distance desirability | 20 to 100 (land 40 to 100, sea 20 to 70), such as 120 adjacent and 60 at two plots for first-line land units | Yes |
| Move-time danger | Minus half the danger, minus 1 per 20% of current HP it represents | Interim plot score |
| Trade intercept | 15, scaled by gold flavor and health | As plan trade gain |
| Trade guard | 10, scaled by gold flavor and health | As plan trade gain |
| Staying near our cities | Up to 10 | Yes |
| Movement left | Adds 1 per full move left to interim plot scores for any move, fighting or not; at completion, reduces only the added danger of a move | Interim and completed plan scores |
| Turn-end danger | Danger as a percent of current HP, compressed above 225 and doubled with no friend beside | Starting reference and final plot score |
| Staying beside a friend | 8 to 13, or 11 per friend for carriers and city-bombard units | Starting reference and final plot score |
| Defensive terrain | 1 per 5% defense | Starting reference and final plot score |
| Pillage bonus | 10 per point of hostile improvement damage; plus 150 for a strategic resource when that damage is below 15, or else 100 for an owned tile with a route on hills, desert, marsh, forest or river when that damage is below 10; plus 10 per pillage XP on an un-pillaged improvement. | Yes |

In a friendly frontline city, the city hold weight scales the sum of the base bonus and the strength the garrison adds to the city. The turn-end danger penalty accounts for the damage the unit expects to take inside the city.

## Positioning and danger

With enemies present, the land desirability table peaks at 12:

| Movement strategy | Preferred distance from enemies                    |
| ----------------- | -------------------------------------------------- |
| First line        | Adjacent, or an advance onto a killed enemy's plot |
| Second line       | 2 plots                                            |
| Third line        | 3 plots                                            |

Naval units use a separate table. Without enemies, desirability follows distance to the tactical target.

When target distance matters, both distances are clamped to at least four. A move that would end farther away is rejected, and each step closer than the clamp earns 40 interim points. `UpdatePlotDistanceToTarget` builds these distances for both combat and positioning tasks.

A Withdraw search replaces the enemy-distance table with its own two rows, uses plain enemy distance for every unit and scores the pull home in the plot score, so the general target distance rule does not apply. See [Withdraw search](../commands/withdrawal.md#withdraw-search).

Intermediate moves receive provisional danger penalties. `ScoreCombatUnitTurnEnd` checks final positions against remaining HP, adjusts for experience, and penalizes isolation more heavily.

- Nearby friendlies, terrain, and citadels can improve the result. Interceptors in range lower the danger from aircraft.
- Formation and isolation count committed defenders by domain. A land unit and a ship sharing one tile, including a city, each count when the scorer uses both domains.
- Embarked units give no adjacent cover.
- Unsafe plots can be rejected outright.

## Search order and final ranking

Search order and final ranking use separate scores and checks:

```mermaid
flowchart LR
    G["Candidate generation<br/>assignment score orders moves"] --> Q["Search queue<br/>generation, then last-round rank"]
    Q --> A["Completed plans<br/>safety and progress checks"]
    A --> R["Final ranking<br/>plan total, highest first"]
```

| Stage | Score or check | Role |
| --- | --- | --- |
| Candidate generation | Assignment score | Prunes and orders candidate assignments. Rank bonuses from trade routes and air search join this order without entering the assignment score. |
| Search queue | Generation (search depth), then last-round rank | Favors shallow generations early and deeper ones later. Within a generation, favors the last-round score: the heuristic plus measured trade changes, with rank bonuses added for air units. |
| Completed plans | [Acceptance](overview.md#acceptance-and-replay) checks | Rejects unsafe or non-progressing plans. |
| Final ranking | Total with changes in final positioning | Ranks accepted plans, highest first. Ties use fewer assignments, then lower position ID. |

### Completed-plan score

`CvBasePosition::UpdateScore` accumulates damage and bonuses and keeps one provisional plot score per unit. At completion, each unit's positioning change replaces its provisional value.

The search also scores friendly units outside the search on or next to a changed tile. When an interceptor moves or dies, that includes units under air threat whose [cover](../concepts.md#our-interceptors) changes. `getScoreTotal` includes the [trade gain](#how-plans-keep-the-score) and [patrol credit](air.md#when-a-fighter-stays-on-patrol):

`plan total = 10 × (cumulative damage delta + cumulative bonuses) + sum of unit positioning changes + trade gain + patrol credit`

`positioning change = F − S + A × m / (1 + m)`

| Term | What it measures |
| --- | --- |
| `F`, `S` | Plot values with friendly units in their ending and starting positions, respectively. Both use the enemies that survived the plan and the unit's health after its actions. |
| `A` | Added danger: the ending tile's danger penalty minus the starting tile's penalty, floored at zero. Danger is already part of both plot values. |
| `m` | Usable moves left when released, including fractional moves. For a committed turn end, `m` is zero. The movement credit is rounded down to whole score points. |
| Patrol credit | With air search on, the gain over existing cover on the final board, rounded once in `iFinalPlotAdjustment`. Placement excludes new patrols so a single enemy attack cannot earn credit for protecting several units. |

| What the unit does | Ends its turn | Releases with one move | Releases with two moves |
| --- | ---: | ---: | ---: |
| Stays on its starting tile as a neighbor leaves, adding 30 danger | −30 | −15 | −10 |
| Moves to a tile worth 30 points less, all from added danger | −30 | −15 | −10 |
| Moves to a tile worth 30 points more, with no added danger | +30 | +30 | +30 |

- Nearby defenders that commit to staying provide formation and cover. Units released with moves do not provide that cover in either layout.
- A unit sharing a tile with the game's chosen defender pays only the share of danger that defender cannot absorb.
- A civilian pays a capture penalty only if a surviving enemy can enter its tile.
- Great Generals, Great Admirals and other support units keep the value of getting closer when the army gathers.
- Cities use their own danger rules.

A shot from the starting tile still earns damage and bonuses. If the friendly layout is unchanged, the shot adds no positioning gain. The safety check can still reject a committed finish.

Aircraft and special power actions have no positioning gain, and the separate support search keeps its own placement rules.

### Last-round heuristic quirk

The queue's last-round heuristic adds unscaled damage and bonus, plus new plot score minus old plot score. It also subtracts the acting unit's previous stored plot score when one exists. When the old score equals that stored entry, the previous value is subtracted twice: a plot score that goes from 20 to 30 with zero damage and bonus gives a last-round increment of −10.

This affects which branch the search explores next. Accepted plans rank by their plan total.

## Trade routes

Tactical trade search (`VOX_TACTICAL_TRADE_SEARCH`) scores where a plan leaves our units when trade units next move. The Vox Deorum Tactical Search game option turns it on, and its own row in `NewCustomModOptions.xml` defaults to 0. Set the row to 1 to keep trade search with the game option unticked; with both off, the search has no trade score. In the [operational loop](../commands/overview.md) the score helps choose assignments within a command. The loop's queue ranks commands separately.

The [scale table](#scale-of-the-scoring-items) shows where the two terms sit: around the size of the small end-plot preferences and, at neutral gold flavor, below one tier of enemy-distance desirability. They decide between nearby plots without pulling a unit out of its line.

| Term | Base | Where it applies |
| --- | --- | --- |
| Intercept | 15 per route | One of our units is the defender that native trade movement meets on a step of an enemy route whose trade unit we can see, and that unit can plunder there. |
| Guard | 10 per route | A penalty on our own route that has an endangered step. It is the full 10 when some endangered step has no guard, shrinks as the weakest guard's health rises and is zero when every endangered step is held at full health. |

For our own route, the trade unit's current tile counts as a step too. The trade unit moves at the start of our next turn, so it stands on that tile throughout the enemy's turn. Example: a caravan and its guard share tile A, the caravan's next step is B, and an enemy horseman can reach both. Moving the guard to B leaves the caravan open on A, so it earns nothing.

Plundering a trade unit where it stands takes a mission, so on that tile a threat must arrive with movement left. If tile A is a forest that uses up the horseman's movement, A is not endangered and moving the guard to B earns the bonus. The check ignores our zones of control, so it can count a threat that they would stop. (With `COMBATAI_TWO_PASS_DANGER` on, the danger map has already left some of those units out.) The threat may also be invisible on that tile, since the mission does not need our team to see it.

A step is **endangered** when a known enemy unit that could plunder there can move onto it. That unit must not be embarked there, must pass the ocean rule and, except on the trade unit's current tile, must not be invisible there. A **guard** is one of our combat units on the step that is not embarked, is not an aircraft and is visible there to every threat.

### Scaling

| Factor | Effect |
| --- | --- |
| Gold flavor | The player's `FLAVOR_GOLD`, read the way the [tactical flavors](../flavors/overview.md) read theirs, scales the whole trade score: half at 0, unchanged at 50, double at 100. |
| Health | Each unit counts with the square of its HP share after predicted damage. At half HP it earns a quarter, since a hurt unit holding a step takes more risk. |

### Interception and guarding

Native trade movement meets only the first defender on a plot, in the plot's unit order (`isBeforeUnitCycle`: lower player ID first, then sea before land, then higher combat strength).

`GetTradeStepTaker` applies the same rule to planned unit positions and to every other surviving unit on the step that we can see, whatever its player.

```mermaid
flowchart TD
    S[Trade unit reaches a step] --> D{First defender on the plot?}
    D -->|none| C[Route continues]
    D -->|present| P{That defender can plunder?}
    P -->|no| C
    P -->|yes| X[Route is plundered]
```

An enemy route is taken at its earliest step where the first defender can plunder, so a route pays once.

An embarked ally at war with the route team and with a lower player ID holds that first-defender slot on our ship's plot, so our ship cannot intercept there, as in native movement.

An enemy on any endangered step of our route plunders it: at once on the trade unit's current tile, or when the trade unit steps onto the tile where the enemy ended its turn. A route is therefore only as safe as its least-held endangered step, and holding one of two endangered steps earns nothing.

- A step outside the search keeps its starting state in every plan, so a route doomed by an unheld step there stays doomed.
- Killing the threat leaves no step endangered, which is worth the same as guarding every step at full health.

### How plans keep the score

| Part | Role |
| --- | --- |
| `TacticalAIHelpers::SetSearchTradeRoutes` | At the root, before the unit cap, picks the routes that have a step on the search's plots: our own, counting the trade unit's current tile, and those of teams at war with us whose trade unit we can see. It reads the threats to our steps from the danger map once and sets the gold weight and the root's trade score. |
| `CvTacticalPosition::computeTradeScore` | Scores those routes for the whole position. |
| `addAssignment` | Recomputes the trade score after a scored assignment that touches a route step, kills, heals, or damages a unit whose death matters to the score, splash included. The change goes into the plan's trade gain. Moves, attacks that advance, kills of a threat and captures all count, whatever order units move in. |
| `ScorePlotForCombatUnitMove` and melee attack scoring | Give every move and every melee attack its unit's own trade gain, judged by where the action leaves the unit, as a rank bonus. The rank bonus picks which moves each unit tries and their order, but never enters the plan score. |
| `isKillOrImprovedPosition` | Counts a higher trade score than the root's as one improvement in the progress test, so a sideways move onto a step can pass. A Withdraw search uses its own test and ignores it. |

| Situation | Rule |
| --- | --- |
| Capture | A route scores nothing once the plan captures its origin or destination, or a city on a sea route's path, since that capture cancels it. Enemy moves that would capture a city are left out of the threat list for the same reason. |
| Invisibility | Judged at the step plot, against the detection on the map when the search runs, for interceptors, guards and threats alike, except a threat that plunders the trade unit where it stands. A stealthy guard that a threat cannot see does not hold the step, since that threat may share the plot. Planned kills and moves of detectors do not change that detection. |
| Threat list | Built from `CvDangerPlots::GetPossibleCapturers` when the search starts, so plots revealed later change nothing. It lists units that can move onto a step in their own domain, melee or ranged; a ranged unit that can only shoot the step, a city and terrain damage do not count. The danger map leaves out units that cannot attack, though such a unit could still walk onto a step and plunder. |
| Step map | `TacticalAIHelpers::UpdateTradeSteps` rebuilds it only when a trade route changed since the last search. |

Recomputing the whole trade score after each qualifying assignment is cheap enough in practice. The `vox-deorum-rl` [native profiling guide](../../../../../../vox-deorum-rl/docs/extractor/native-profiling.md#trade-search-cost) records the measurements.

## Tactical flavor adjustments

[Military tactical flavor scoring](../flavors/scoring.md) can scale selected damage, bonus, and end-of-turn terms. It can reduce the pull into enemy territory, reward guarding cities and holding friendly ground, and change the danger penalty through RISK.

At neutral values of 50, these adjustments leave the rules unchanged.
