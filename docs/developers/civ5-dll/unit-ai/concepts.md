# Unit AI: Shared Concepts

Unit AI decisions share a small vocabulary: **flavors**, **strategy flags**, **UnitAI roles**, **supply**, **war states**, **danger**, and **dominance zones**. This page defines each term for contributors working on the **Vox Populi 5.5.1** baseline. The other unit AI guides use these terms in the decisions they own.

The implementation is in `civ5-dll/CvGameCoreDLL_Expansion2`, primarily `CvFlavorManager.cpp`, `CvGrandStrategyAI.cpp`, `CvEconomicAI.cpp`, `CvCityStrategyAI.cpp`, `CvMilitaryAI.cpp`, `CvHomelandAI.cpp`, `CvDiplomacyAI.cpp`, `CvPlayer.cpp`, `CvUnit.cpp`, `CvCity.cpp`, `CvDangerPlots.cpp`, `CvTacticalAnalysisMap.cpp`, `CvTacticalAI.cpp`, and `Lua/CvLuaPlayer.cpp`.

```mermaid
flowchart LR
    F["Flavors<br/>numeric preferences"]
    S["Strategy flags<br/>timed AI state"]
    R["UnitAI roles<br/>per-unit job"]
    C["Supply<br/>supported-unit caps"]
    W["War states<br/>per-enemy and overall"]
    D["Danger<br/>per-plot threat"]
    Z["Dominance zones<br/>regional balance"]
    P["Production and force sizing"]
    H["Operations and Homeland"]
    T["Tactical search"]
    F --> P
    F --> T
    S --> P
    S --> H
    S --> T
    C --> P
    W --> C
    W --> P
    W --> R
    W --> T
    R --> H
    R --> T
    D --> H
    D --> T
    Z --> T
```

| Concept | Scope | Main readers |
| --- | --- | --- |
| Flavors | Numeric preferences for AI decisions | City production, force sizing, tactical scoring |
| Strategy flags | Timed Boolean AI state with an optional flavor payload | Production, force sizing, operations, tactical gates |
| UnitAI roles | Per-unit job and per-type eligible roles | Army recruitment, Homeland passes, tactical recruitment, demand |
| Supply | Hard and soft caps on supported military units | City production, force sizing |
| War states | Per-enemy and overall war assessment | Recon, supply, scrapping and gifting, tactical priorities |
| Danger | Per-plot threat sources and per-unit damage | Civilian safety, Homeland, tactical movement, pathfinding |
| Dominance zones | Regional territory and force balance | Tactical posture and local combat |

Find a shared concept in the table, then follow the [unit AI overview](overview.md) to production, persistent operations, or per-turn control.

## Flavors

**Flavors** are numeric preferences. City production combines effective city flavors with a unit type's XML flavor affinities, then applies the current decision's rules. Other AI systems read personality flavors directly.

| Source | Contribution |
| --- | --- |
| Leader personality | Base personality flavors |
| Active Economic and Military strategy flags | The player-flavor payload adjusts personality flavors; the city-flavor payload adjusts city flavors |
| Active city strategy flags | City-flavor payload |
| Production specialization | City-flavor adjustments |
| Vox Deorum custom flavors | Adjustments described under [Scale and conversion](#scale-and-conversion) and [Recipients](#recipients) |

A strategy changes city flavors only when its definition has city-flavor rows. Outside custom flavors, direct personality reads follow the normal personality and grand-strategy rules.

### Scale and conversion

Vox Deorum **custom flavors** use a 0 to 100 scale, with 50 as neutral. `CvFlavorManager::FlavorToGameScale` converts each value through the fixed exponential `FLAVOR_GAME_SCALE` table.

| Custom value | Game-scale value | Reads as                   |
| ------------ | ---------------- | -------------------------- |
| 0            | -300             | Strong negative adjustment |
| 50           | 0                | Neutral                    |
| 100          | +300             | Strong positive adjustment |

Steps near neutral are small and grow toward the ends. `FlavorFromGameScale` returns the nearest 0 to 100 value, with ties toward 50.

### Recipients

A **flavor recipient** is an AI object registered with `CvFlavorManager` to receive flavor values. `SetCustomFlavors` adds the converted adjustments to the active personality and both recipient groups:

| Recipient group | Examples                                                |
| --------------- | ------------------------------------------------------- |
| City            | City strategy AI, which supplies production preferences |
| Non-city        | Tech, policy, and wonder-production AI                  |

City strategy AI and production specialization adjustments add to those values.

### Lifetime

Replacing custom values first removes the previous adjustments. The expiration check removes them when the current turn reaches the set turn plus ten.

### Direct personality reads

While custom flavors are active, `GetPersonalityIndividualFlavor` scales the custom value to the configured personality maximum, normally 10, and rounds it. `CvGrandStrategyAI::GetPersonalityAndGrandStrategy` omits the active grand-strategy modifier on this path.

### Strategy flags under custom flavors

`CvLuaPlayer::lSetCustomFlavors` uses thresholds to rewrite selected Economic and Military AI [strategy flags](#strategy-flags).

| Aspect | Rule |
| --- | --- |
| Payload | The rewrite changes flags without broadcasting their XML flavor adjustments. |
| Gates and bonuses | The flags still affect gates and bonuses. |
| Later native transition | A native start or end still applies or removes the XML flavor payload. |
| Re-adoption | A strategy left disabled through Lua waits ten turns before native AI can adopt it again. |

### Tactical flavors

Vox Deorum adds five military tactical flavors. The [flavor switch](flavors/overview.md#the-flavor-switch) is on by default.

| Slot | Flavor | General default outside the operational loop |
| --- | --- | --- |
| RISK | `FLAVOR_RISK` | [Mapped](flavors/overview.md#how-risk-is-mapped) from the player's `FLAVOR_OFFENSE` and `FLAVOR_DEFENSE` |
| OCCUPATION | `FLAVOR_OCCUPATION` | 50 |
| ATTRITION | `FLAVOR_ATTRITION` | 50 |
| HOLD_CITY | `FLAVOR_HOLD_CITY` | 50 |
| HOLD_GROUND | `FLAVOR_HOLD_GROUND` | 50 |

Tactical flavors apply while the switch is on. Outside the operational loop, each search resolves the five slots from the player's general vector through the civ, operation, and zone modifiers and the search purpose's intent default. [Military tactical flavors](flavors/overview.md) explains custom flavors, the resolution order, and the operational loop.

Read the owning guide for a decision's specific flavor effect: [production weights](production/overview.md#candidate-sources-and-base-weights), [force sizing](production/military.md), [civilian demand](production/civilian.md), or [Tactical AI risk and scoring](flavors/scoring.md).

## Strategy flags

A **strategy flag** is a named Boolean AI state from `AIEconomicStrategies`, `AIMilitaryStrategies`, or `AICityStrategies`, such as `ECONOMICAISTRATEGY_ENOUGH_EXPANSION`, `ECONOMICAISTRATEGY_LOSING_MONEY`, or `MILITARYAISTRATEGY_AT_WAR`.

XML supplies the timing, thresholds, prerequisites, obsolete technology, and flavor payload. `CvEconomicAI.cpp`, `CvMilitaryAI.cpp`, and `CvCityStrategyAI.cpp` provide the trigger predicate selected by the row type.

| Stage | Rule |
| --- | --- |
| Inactive | Tests every eligible turn. |
| Start | When the trigger fires, the AI sets the flag, then applies its flavor payload. |
| Active | Tests for ending only at its configured cadence and never before its minimum duration, preventing rapid switching. |
| End | Clears the flag, then removes the same payload. |
| Thresholds | Personality can modify them. |

## UnitAI roles

A **UnitAI role** (`UnitAITypes`) is the job a unit performs, such as attack, defense, exploration, or settling. A unit type declares a **default role** and an eligible role set.

The live role belongs to the individual unit and defaults to the XML value when its creator supplies none.

| Reader | Use of the role |
| --- | --- |
| Army recruitment | Matches a formation slot against the unit's live role or its type's eligible role set. [Military organization](operations/organization.md) owns the matching rules. |
| Tactical recruitment | Excludes land and naval explorers, which Homeland handles, and carrier and nuclear roles, which persistent operations reserve. |
| Homeland role passes | Recruits civilian units by live role. [Civilian operation](operations/civilian.md) lists the passes. |
| Demand and force sizing | Counts roles such as explorers and settlers. |

### Recon state

`CvEconomicAI::DoReconState` keeps explorer counts near its target once per turn, just after the player's danger refresh and before tactical work.

| Part | Rule |
| --- | --- |
| Target | Scales with the frontier and the domain's recon flavor (`FLAVOR_RECON` or `FLAVOR_NAVAL_RECON`). The at-war strategy halves demand. Each domain with exploration plots left then gets a minimum of one. A [losing overall state](#overall-state) sets both targets to zero and skips role changes. |
| Hysteresis | Separate promote and demote thresholds (half a unit on each side of the target) limit rapid role changes. Land recruitment favors native explorers. Naval recruitment favors scouting rewards or exotic goods. |
| Movement | Each domain promotes at most one unit below target and demotes at most one above it, so a call moves at most one land and one naval unit. |
| Tactical effect | Tactical recruitment excludes explorers, so a promotion removes an ordinary combat unit from that turn's tactical pool. Recon flavors shape tactical play indirectly, by changing which combat units stay available. |

### Role changes

| Event | Role result |
| --- | --- |
| Homeland opportunistic settlement | A city-founding unit gets the settler role. |
| Leaving an army | The XML default role, which can differ from the role held before recruitment. |
| [Upgrade](upgrade.md) | The replacement takes its target type's default role. |

## Supply

| Cap or target | Function | What it bounds |
| --- | --- | --- |
| Hard supply cap | `CvPlayer::GetNumUnitsSupplied` | Units supported without penalty |
| Soft supply cap | `CvEconomicAI::GetSoftSupplyCap` | Units affordable at a minimum gold rate |
| Force targets | `CvMilitaryAI::SetRecommendedArmyNavySize` | Land and naval targets inside the soft cap |

### Hard cap

The **hard supply cap** is the number of military units supported without penalty.

| Part | Rule |
| --- | --- |
| Composition | Handicap and start-era supply, city and population supply, and expended Great People, adjusted by era, city count, handicap, and war weariness. Base supply drops one per era, and city and population supply are multiplied by 100 and divided by 100 plus team technology progress (0 to 100), so full progress halves them |
| Counted units | Military-support units count; no-supply and contract units are free |
| Over the cap | Food and production penalties, each capped at 70 percent |
| Build block | For non-barbarian players, cities not under human production control refuse supply-consuming combat units at or over the hard cap. A second check refuses those units for any non-barbarian city at fourteen or more units over the cap (70 percent maximum penalty divided by 5 percent per unit). Both checks cover builds and purchases |

### Soft cap

The **soft supply cap** is an affordability target. Its base count is the hard cap plus supply-free units, minus military-support units without the no-supply flag that fall outside the land and naval combat forces.

The cap starts at two units per city, or its base count when lower. It rises up to the base count while projected gold stays at or above a minimum rate:

| Situation | Minimum gold per turn |
| --- | --- |
| Ancient era | 2 |
| Classical through Medieval | 5 |
| Renaissance onward | 10 |
| Human diplomacy: at war. AI diplomacy: war approach or non-phony war against a met major | 1 |
| Same wartime conditions, [losing overall](#overall-state) | -5 (a deficit), with three extra units in the soft cap calculation |

### Force targets

For major civilizations, `CvMilitaryAI::SetRecommendedArmyNavySize` reserves part of the soft cap for explorers and divides the rest between land and naval targets using defense, attack-target, coastal-city, and flavor weights.

`CvMilitaryAI::UpdateDefenseState` compares the actual forces to those targets. A besieged city raises the matching defense state to critical unless that state is already enough.

## War states

A **war state** (`WarStateTypes`) is the per-enemy assessment produced each turn by `CvDiplomacyAI::DoUpdateWarStates`.

### Per-war states

| Severity, worst first | State           |
| --------------------- | --------------- |
| 1                     | Nearly defeated |
| 2                     | Defensive       |
| 3                     | Troubled        |
| 4                     | Stalemate       |
| 5                     | Calm            |
| 6                     | Offensive       |
| 7                     | Nearly won      |

The update weighs danger to each side's cities, including siege, falling cities, capitals, wonders, and holy cities, then uses war score and danger thresholds. Calm is less severe than stalemate and requires war score within its thresholds, no serious danger, and no city capture by either side in the last ten turns.

### Overall state

The same update combines major-civilization wars into an overall state, read through `GetStateAllWars`, and rates it winning, neutral, or losing.

| Per-war state     | Contribution                                       |
| ----------------- | -------------------------------------------------- |
| Nearly won        | +4                                                 |
| Offensive         | +2, or +4 when only the enemy is in serious danger |
| Calm or stalemate | 0                                                  |
| Troubled          | -1, or -2 when the player is in serious danger     |
| Defensive         | -2, or -4 when the player is in serious danger     |
| Nearly defeated   | Forces losing overall; no score contribution       |

A total above +2 is winning, below -2 is losing, and otherwise neutral. A defensive major-civilization war also forces losing when the player has no capital, or when the current capital is at 75 percent health or lower.

This aggregate controls explorer demand, surplus-unit scrapping and influence gifting, the soft-supply emergency allowance, and Tactical AI priorities.

## Danger

The **danger map** (`CvDangerPlots`, one per player) records which enemies could attack a plot, bombard it, capture a civilian there, or threaten it from fog. `CvPlayer::GetPlotDanger` and `CvUnit::GetDanger` turn those sources into damage for the unit asking.

The same plot can be safe for a tank and lethal for a worker. The map simulates known hostile movement and range, city bombardment, nearby hidden threats, and adjacent citadel damage.

The map refreshes in `CvPlayer::doTurnPostDiplomacy`. A dirty map rebuilds on the next player danger query during a game core update.

The map remembers a surviving enemy for one turn after losing sight of it, even across a save and load. In a revealed but unseen city or barbarian camp, the AI counts land units. When units leave unseen, the AI forgets those it only guessed at. It never guesses at ships or aircraft.

When tactical search predicts a defender retreat, it recalculates attack and capture reach from the retreat tile. Civilian danger checks use the planned occupant where available, so a retreating defender no longer occupies its original tile.

### Special cases

| Case | Danger reading |
| --- | --- |
| Air unit | An interceptor faces the strongest potential sweep. Sweeps and strikes face the best interceptor. Suicide units return 0. |
| Civilian with an enemy on its plot, in a friendly city in danger of falling, or outside a friendly city within capture reach | Maximum. |
| Civilian in a safe friendly city | 0. |
| Garrisoned combat unit | A share of city damage plus improvement damage. Maximum when projected city damage reaches remaining city HP plus 50. |
| `MOD_COMBATAI_TWO_PASS_DANGER` (off by default) | Normally reach ignores zone of control. With two passes, the first respects it and the second ignores plots of friendly combat units whose danger exceeds their HP. |

### Known aircraft

With [air search](simulation/air.md) on, danger, patrol scoring and simulator exposure use the same known aircraft, including fighters and missiles outside the engagement. A known range-8 bomber threatens a rifleman seven tiles from its base. A fighter with interception range 3 can protect that rifleman from three tiles away. Both distances end at the rifleman.

| Question | Rule |
| --- | --- |
| Which aircraft count? | `CvDangerPlots::GetKnownAircraft` uses the danger map's attackers. A sighting at a city can survive one turn out of sight. A revealed city alone gives no evidence of a bomber. |
| What about cargo? | `IsAircraftDetected` requires a visible tile and a detected transport, even in port. It then checks the aircraft's own stealth, ignoring only cargo concealment. The check runs again on reads, so losing sight of a submarine removes its missile threat mid-turn, including from remembered attackers and after a reload. |
| How far can they strike? | `CvDangerReachCache::CollectAttackTiles` checks legal targets across the full `GetRange()` without requiring current sight of the target. Cached and uncached forecasts count each tile once across map seams. The cache watches that range plus one tile for changes. Actual strike targeting and `shouldHeal` keep their own rules. |
| What if the plan destroys a base? | Capturing a city or sinking a transport removes its aircraft from planned danger, patrol scoring and exposure. `GetUnitDangerForPlot` uses planned danger even if no defender moved and bypasses the shared danger cache so a plan with the base intact still sees the threat. |

### Our interceptors

Danger adds up the damage of every aircraft in range, then takes off the share our interceptors are expected to stop:

`danger = full danger - aircraft damage x min(50%, best chance)`

For example, two bombers that would each deal 30 damage to a rifleman add 60 danger. With an anti-air gun in range that has a 30% chance to intercept, they add 42.

| Question | Rule |
| --- | --- |
| Which interceptor counts | The one with the best chance in range, or the unit itself. Its chance falls with its health. In a plan, its health after the plan counts: a gun that drops to 20 HP covers at a fifth of its full chance. |
| Aircraft with evasion | Only the damage left after its evasion chance can be stopped. |
| Interceptions already made | Ignored, because they reset before the enemy moves. |
| Jammed land units | They give no cover while we can see the jammer. In a plan, a jammer that the plan kills no longer counts. |
| Embarked units | They give no cover. |
| Fighters | Posted fighters count for placement. With air search on, [planned patrols](simulation/air.md#when-a-fighter-stays-on-patrol) also protect units during the final safety check. The AI reconsiders duty each turn. |
| Several bombers and one interceptor | Every bomber is reduced by the full chance. Danger already counts each bomber on every tile it can reach, so the estimate usually stays high. The 50% limit keeps one strong interceptor from making a tile look safe. |
| Cities, garrisons and captures | Unchanged. City danger has its own interception rule. |

Tactical search caches the full danger and the aircraft part together, then applies the cover of each plan, so moving a gun does not recalculate any strike.

Danger steers civilian safety, Homeland positioning, and movement costs. [Pathfinding](pathfinding.md#danger-in-path-cost) covers how danger affects movement.

## Dominance zones

A **dominance zone** is a Tactical AI region with territory, nearby military strength, and a combat assessment. `CvTacticalAnalysisMap.cpp` builds it lazily when the map is out of date, normally once each game turn for each player's view.

### Territory

Revealed plots near a city join that city's land or water zone. Connected cityless areas form wilderness zones; small islands and lakes can merge nearby areas. Unrevealed plots share one unknown zone.

| Zone                                                  | Territory |
| ----------------------------------------------------- | --------- |
| City zone owned by the player's team                  | Friendly  |
| City zone whose team is at war with the player's team | Enemy     |
| Other city zone                                       | Neutral   |
| Wilderness zone                                       | Neutral   |
| Unknown zone                                          | None      |

### Strength and dominance

Zones collect melee, ranged, naval, and naval-ranged strength.

| Unit owner | Zone side |
| --- | --- |
| Team at war with the map player's team | Enemy |
| Map player's team | Friendly |
| Allied major when the map player is a city-state | Friendly |
| Any civilization with the same set of wars when the map player is a major (two peaceful players also match) | Friendly |
| Other player | Neutral, counted separately from friendly and enemy strength |
| Barbarian | Ignored |

Combat units, ranged attackers (including air units), and cities contribute strength; civilians do not. Visibility, embarked or wrong-domain status, mobility, proximity to the zone city, and citadels modify that contribution.

Dominance uses the `AI_TACTICAL_MAP_DOMINANCE_PERCENTAGE` setting (70). Enemy territory raises the friendly threshold by 30 points. The comparison uses strength ratios rounded to whole percentages. The one-enemy tie rule takes precedence over those ratios.

| Reading | Condition |
| --- | --- |
| Friendly | No enemy strength with a friendly unit present, or a friendly strength advantage above 70 percent (100 percent in enemy territory). |
| Even | Neither side passes its advantage threshold, or one enemy unit faces at most one friendly unit. |
| Enemy | An enemy strength advantage above 70 percent. |
| No units visible | No friendly or enemy strength. |

Tactical AI uses dominance zones to choose a **posture**. By default, the operational loop uses those postures to shape commands and ranks battlefield offers in one queue. See [postures and local combat](tactics/targets-and-postures.md#postures-and-local-combat).
