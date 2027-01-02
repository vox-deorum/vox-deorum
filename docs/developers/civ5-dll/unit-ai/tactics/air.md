# Unit AI: Conventional Air Operations

The [operational loop](../commands/overview.md) uses [tactical air search](../simulation/air.md) by default to plan fighter, bomber, and missile actions alongside ground and naval moves. A reconnaissance sweep can still spot a hidden target before search. With air search off, enemy fights run separate sweep and strike passes first. ICBMs follow the [nuclear campaign path](../operations/campaign.md#nuclear-campaigns).

Air work splits between three owners:

| Owner | Job |
| --- | --- |
| Military AI | Creates persistent operation goals. |
| Tactical AI | Executes operation movement, including carrier movement, and runs strikes, sweeps, and patrols. |
| Homeland AI | Rebases aircraft to a safer or more useful base. |

Aircraft aboard a carrier are assigned independently, even when the carrier belongs to an operation army, so its aircraft can join a fight while its army remains deployed. Air search also adds the ship carrying each recruited aircraft to the search, if the ship can still act, so it can move before the aircraft launches.

The relevant code is split by concern:

| Concern | Source |
| --- | --- |
| Tactical recruitment, strikes, patrol, and the rebasing decision | `CvTacticalAI.cpp` |
| Homeland base scoring and rebase execution | `CvHomelandAI.cpp` |
| Interception selection and air cover | `CvPlot.cpp` |
| Air combat resolution | `CvUnitCombat.cpp` |
| Unit eligibility | `CvUnit.cpp` |
| Enemy air counts | `CvMilitaryAI.cpp` |
| Zone strength from aircraft | `CvTacticalAnalysisMap.cpp` |

These files live under `civ5-dll/CvGameCoreDLL_Expansion2`. See the [tactics overview](overview.md) for turn order.

## Turn pool and ownership

`CvTacticalAI::Update` refreshes visibility, focus areas, and targets. It then calls `RecruitUnits` once per turn, before operation and zone processing. Neither operations nor zones call it again, so target collectors draw from the resulting current-turn pool.

```mermaid
flowchart TD
    U["CvTacticalAI::Update"] --> F[Refresh tactical targets]
    F --> R[RecruitUnits once<br/>build current-turn pool]
    R --> P[ProcessDominanceZones<br/>operation and tactical work]
    R -. aircraft ownership .-> Q{ShouldRebase?}
    Q -- no --> T[Tactical AI<br/>current-turn pool]
    Q -- yes --> H[Homeland AI<br/>choose a base and rebase]
    C[Military AI<br/>operation goal] --> P
    P --> Z[Operational fights or zone attacks]
    T -. available aircraft .-> Z
    T -. mid-priority .-> A[Air patrol]
    N[ICBM] --> NC[Operational nuclear path]
```

For each aircraft that passes `canUseForTacticalAI`, `RecruitUnits` applies `ShouldRebase`. The first matching row wins:

| Owner | Condition |
| --- | --- |
| Homeland | Its city may fall, its carrier is projected to die, or it is healing at a city or carrier with danger above zero. |
| Tactical | Wartime fighter with an enemy aircraft near its base or a target from `GetBestAirSweepTarget`. |
| Tactical | Wartime bomber or conventional missile with an `ENEMY_COMBAT_UNIT` target in range of its base. A city target alone does not qualify. |
| Homeland | Otherwise, including at peace. |

Ownership decides which AI considers the aircraft. The sections below decide whether it receives a mission.

## Zone attacks and target selection

When the operational loop is off, a **zone attack** picks its target from the zone's posture. Aircraft still come from the turn's shared pool and can strike a reachable target in another zone. With air search on, aircraft join the combat plan after spotting. The separate sweep and strike sequence below applies only with air search off.

```mermaid
flowchart TD
    A[Posture-selected<br/>zone attack] --> C[FindUnitsWithinStrikingDistance<br/>collect attackers and sweep fighters]
    C --> S[ExecuteSpotterMove]
    S -- failure --> X[Abort attack]
    S -- success --> R{Air search on?}
    R -- yes --> J[Search with aircraft]
    R -- no --> SW[ExecuteAirSweep]
    SW --> SA[ExecuteAirAttack]
    SA --> K{Original non-city target<br/>has no defender?}
    K -- yes --> D[Finish attack]
    K -- no --> U[Search with ground and naval units]
```

### Recruiting patrol fighters

With air search on, `FindUnitsWithinStrikingDistance` keeps a separate list of fighters whose current base covers one of our cities or surface units under air threat near the objective. A fighter can qualify even if it cannot strike or sweep the objective. Patrol candidates contribute no expected attack damage and cannot start a fight or serve as spotters on that basis alone.

After spotting, both `ExecuteAttackWithUnits` and the operational loop's `ExecuteFight` call `AppendAirPatrolUnits` before collecting carriers. Each fighter joins once. Operational admission filters patrols on retries too. City defense already recruits aircraft in range of the city.

The [participant limit](../simulation/air.md#aircraft-groups-and-limits) can leave fighters out. The [later patrol pass](#patrol-selection) can still use them, including for distant targets or after a carrier has moved into range.

### Attack sequence

With air search off, a strike can select an enemy combat unit or city within three plots of the requested target.

| Step | Rule |
| --- | --- |
| Collect | `FindUnitsWithinStrikingDistance` gathers attackers and sweep fighters from the current-turn pool. |
| Spot | `ExecuteSpotterMove` must reveal the target. A failed spot aborts the attack. |
| Sweep | `ExecuteAirSweep` sends reserved fighters before the strike. |
| Strike | `ExecuteAirAttack` uses only aircraft that still have moves and more than 30 HP, attacking through `FindAirTargetNearTarget`. |
| Shortcut | If the original non-city target has no defender left, the attack ends. |
| Simulate | Otherwise `FindAndExecuteBestUnitAssignments` plans the land and naval fight. |

### Operation contact

An operation army's [contact battle](engagements.md#army-contact) (`CheckForEnemiesNearArmy`) runs only for an army on ordinary movement. It bypasses `ExecuteAttackWithUnits` and sends gathered attackers and nearby allies straight to `FindAndExecuteBestUnitAssignments`, the combat search described in the [simulation overview](../simulation/overview.md).

With air search on, any eligible aircraft already in the contact group can join that search. This caller does not separately recruit aircraft from the army's carriers. With air search off, the search skips aircraft.

### Zone work after deployment

[Operation completion and cleanup](../operations/lifecycle.md#completion-abort-and-cleanup) release deployed army members for independent zone work. Aircraft are recruited independently of army membership, so they can join zone attacks while their carrier's army remains deployed.

A bomber or missile can carry out a zone attack even when no independent ground unit joins it, subject to range, target, damage, and visibility checks. A fighter can also qualify on its own with air search on. With air search off, defense fighters remain available for interception, sweeps, and patrol.

Air strikes alone cannot capture a city.

### Sweep quota

With air search off, `FindAirUnitsToAirSweep` recruits sweep-capable aircraft from the current-turn pool when an attacking aircraft is selected. With air search on, it recruits every eligible sweeper and leaves the choice to search.

| Item | Rule |
| --- | --- |
| Quota | `max(1, visible eligible enemy interceptor count)`; the minimum keeps one fighter for possible recon. |
| No visible interceptor | `ExecuteAirSweep` issues no sweep mission. If the target is still hidden, `ExecuteSpotterMove` can instead send the reserved fighter on a last-resort recon sweep. |
| Spend | A completed sweep spends the defending interceptor's allowance. Later strikes can still meet other ready interceptors. |

### Strike scoring

The separate strike pass uses `FindAirTargetNearTarget` to score expected damage, distance, defensive retaliation, and visible interception risk. It skips a city with less than 10 hit points left.

Missiles follow their own rules:

- Score damage to the defender.
- Add 21 for a kill.
- Add 6 when the defender is in a city.
- Skip an ungarrisoned city.
- Ignore distance and retaliation penalties; interception risk still scales the score.

### Simulator and dominance map

With air search off, the simulator plans ground and naval actions from the damage and survivors left by the separate air passes.

The dominance map uses aircraft more coarsely. `CvTacticalAnalysisMap` adds their ranged strength to a zone's land or naval ranged strength, based on whether the base plot is land or water. Aircraft add no unit count, which can change a zone's posture.

## Interception and air superiority

Interception protects a plot, while patrol puts fighters on duty where enemy aircraft are likely. Air decisions draw on four signals:

| Signal | What the code measures |
| --- | --- |
| Nearby enemy aircraft | `GetNumEnemyAirUnitsInRange` counts enemy aircraft without requiring visibility. The distance limit is `min(enemy aircraft range, 12) + floor(querying aircraft range / 2)`. Sweep-capable or air-defense aircraft count as fighters; other aircraft count as bombers. |
| Eligible interceptor | `CvPlot::GetBestInterceptor` filters by war status, attacker stealth, neutral airspace, range, intercept capability, and remaining allowance, and skips a land interceptor on a plot jammed by the attacker's team. It ranks by attack strength with interception modifiers, times intercept chance and health (health counts twice for aircraft), then breaks ties by distance. Planning uses visible interceptors only; actual combat can select one that is not visible. |
| Air cover | An interceptor in range lowers the [danger](../concepts.md#our-interceptors) that enemy aircraft pose to a unit in the field, by at most 50%. `CvPlot::GetAirCoverChance` finds the best chance on the live board. Tactical search uses the positions its plan gives interceptors, so moving an anti-air gun changes the danger to the units it leaves and joins. |
| Base patrol with air search off | In the mid-priority pass after the battlefield queue or zone combat, `PlotAirPatrolMoves` sets a patrol quota per base: `floor(bombers / 2) + floor(fighters / 4)`. A lone bomber counts as two, so a single bomber sets a quota of one. Both counts refer to nearby enemy aircraft; a quota of zero selects no patrol. |

### Patrol selection

With air search on, both the combat plan and the later patrol pass use the [same patrol score](../simulation/air.md#when-a-fighter-stays-on-patrol). After combat, `PlotAirPatrolMoves` evaluates the live board with posted fighters and surface anti-air already in place. It posts each remaining fighter that improves cover after sweep losses, even if the old base quota would be zero. Fighters left over remain available to Homeland AI.

| Item | Rule |
| --- | --- |
| Selection with air search off | Takes unprocessed, patrol-capable aircraft from the current-turn pool in iteration order until each base's quota is filled, without ranking strength or promotions. |
| Mission | `ExecuteAirPatrolMoves` issues `MISSION_AIRPATROL` and marks each selected aircraft processed. |
| Spent aircraft | A sweep or strike marks the aircraft processed once it has no attacks left. That removes it from the current-turn pool before patrol. |
| Wake | AI aircraft on intercept duty wake each turn so their assignment is reconsidered. |
| Fallback | Homeland also attempts patrol when a combat-ready aircraft considered for rebasing gets no rebase destination. |

### Interceptor requirements

An interceptor needs all of the following:

| Requirement | Rule |
| --- | --- |
| Range | Positive intercept range. |
| Chance | Positive intercept chance. |
| Allowance | An unused interception. |
| Embarkation | Not embarked. |
| Duty | Aircraft must be on intercept duty, which patrol missions establish. Land and naval anti-air units need no patrol mission. |

```mermaid
flowchart TD
    S[Air strike] --> E{Interceptor in range<br/>and ready?}
    E -- no --> H[Target takes damage]
    E -- yes --> V{Attacker evades?}
    V -- yes --> H
    V -- no --> C{Interception<br/>deals damage?}
    C -- no --> H
    C -- yes --> X[Bombing run ends<br/>target takes no damage]
```

During actual air combat, `GenerateAirCombatInfo` checks evasion and interception chance. If interception deals damage, the bombing run ends before target damage.

A strike spends the defending interceptor's allowance even when evasion or the interception roll prevents a hit, and a sweep spends it as well.

## Homeland rebasing

For aircraft that `ShouldRebase` leaves to Homeland, `CvHomelandAI::ExecuteAircraftMoves` scores owned cities and ships that can carry aircraft with `ScoreAirBase`. Each base score starts at 1 and assumes a 7-plot aircraft range. A score of -1 marks a base to avoid or leave.

| Term | Adjustment |
| --- | --- |
| City border | Adds the land-zone and water-zone `GetBorderScore` values. |
| Air defense | +1 under siege when `GetFlatDefenseFromAirUnits` is nonzero. |
| Air needs | +1 when `GetNeedsModifierFromAirUnits` is nonzero. |
| Enemy combat unit | +8 for each such target within 7 plots. |
| Enemy city | +20 for each one within 7 plots that is not in danger of falling. |
| Unsafe base | Set to -1 for a city in danger of falling, a city acquired less than 3 turns ago, a razing city below 3 population, or a ship with no defender or a defender projected to die next turn. |

### Destination choice

Each aircraft chooses by its healing state:

| Aircraft | Destination |
| --- | --- |
| Healing | Moves only when its current base scores above zero. Scans cities in ascending `ScoreAirBase` order and takes the first city it can rebase to, directly or by path, stopping at its current city, so an aircraft already in a city moves only to an equal- or lower-scoring base that accepts it. A score of -1 never qualifies. A carrier-based aircraft never meets its own plot, since only cities are destinations. |
| Combat-ready | The highest-scoring base above the current base that accepts the aircraft: `canRebase`, `canLoad`, and `IsGoodUnitMix` all pass. |

`IsGoodUnitMix` keeps a base's fighter and offensive counts at most three apart.

### Multi-leg rebase

When a direct rebase is not possible, Homeland asks the air pathfinder for a multi-leg route and executes its first leg. Reaching a distant base can take several turns.

Tactical AI moves the carrier for its campaign operation while the aircraft follow the Tactical and Homeland decisions above.
