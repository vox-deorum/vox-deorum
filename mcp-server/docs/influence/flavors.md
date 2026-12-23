# Strategist flavors

Use this reference to trace a choice in [the strategist's options](../../../docs/developers/vox-agents/agents/strategists/overview.md) to the game decision it can change. A **flavor** is a preference. Several preferences can favor the same unit, and the game still checks whether that unit makes sense to build.

```mermaid
flowchart TD
    C["Catalog and tactical switch"] --> V["Visible names and descriptions"]
    V --> O["get-options and get-flavors"]
    O --> S["set-flavors<br/>Changed priorities"]
    S --> M["Merge with current values<br/>Apply hidden rules"]
    K["keep-status-quo<br/>Flavor mode"] --> M
    M --> D["SetCustomFlavors<br/>Original game keys"]
    D --> P["Production and personality weights"]
    D --> F["Strategy flags and dates"]
    D --> T["Tactical scoring when enabled"]
```

[Development](#expansion-and-development) · [Economy](#economy-priority) · [Doctrine](#military-doctrine) · [Composition](#military-composition) · [Hidden keys](#hidden-keys) · [Strategy flags](#auto-activation-thresholds) · [Recheck a mod set](#recheck-the-data)

## How flavors steer AI

The [catalog](../strategies/flavors.json) has 39 **canonical keys**, the names used in saved instructions and `FlavorChanges`. The [resolver][Aliases] offers 35 choices with tactical flavors on and 30 with them off. The [catalog format](../../../docs/developers/mcp-server/influence.md#flavor-catalog) covers aliases and visibility rules.

1. Read the available names from `Options.Flavors` and the previous choices from `Strategy.Flavors` in [get-options](../../src/tools/knowledge/get-options.ts). Both group entries by category.
2. Send a flat map of changed values to [set-flavors][Set]. For example, `"Flavors": {"Attackers": 70, "NavalGrowth": 80}` sets `Offense` to 70 and both coastal priorities to 80. Replace old `Offense` and `Defense` inputs with `Attackers` and `Defenders`: the tool ignores unadvertised names.
3. The [Lua setter][Lua] keeps omitted values, starting at 50 for a new override. The [flavor manager][Manager] removes the last adjustment before applying the new one to the player and cities. [Keeping the current settings](../../src/tools/actions/keep-status-quo.ts) also reapplies hidden rules and refreshes the timer. [Clearing flavors](../../src/tools/actions/unset-flavors.ts) or reaching the [expiry check][Player] ten turns after the last refresh removes the custom adjustment.

Flavor expiry is intentional. If the strategist takes no action, the timer keeps running. To keep the same priorities, call `keep-status-quo` in Flavor mode. When pacing skips a decision, the scheduler makes that call automatically.

### Reading a value

The same input has different meanings depending on the reader. In particular, 50 adds zero to production weights but can replace a leader's natural preference. The tool's “forbid” label at zero means the strongest discouragement available. Some actions, including [nuclear strikes](#nuclear-strikes), remain possible.

| Input | Source | Scale |
| --- | --- | --- |
| Custom value | Strategist, clamped by MCP; default 50 | 0 to 100 |
| Personality maximum | [Community Patch define][Defs] in the [audited setup](#recheck-the-data) | 10 |
| Production adjustment | [`FLAVOR_GAME_SCALE`][Manager] lookup | −300 to +300 |
| Item weight | [Unit][Units] or [building][Buildings] data after mods load | Points per flavor |

| Custom value | Personality, rounded to nearest | Production adjustment |
| ---: | ---: | ---: |
| 0 | 0 | −300 |
| 30 | 3 | −36 |
| 50 | 5 | 0 |
| 70 | 7 | +36 |
| 100 | 10 | +300 |

[Personality reads][Grand] use the custom value scaled to the configured maximum while the override is active. Grand strategy still affects victory pursuit and city specialization. For production, the [city AI][City] rebuilds the scores. Both [unit][BuildUnit] and [building][BuildBldg] scoring add one contribution per flavor: `weight × sign(total) × floor(sqrt(10 × abs(total)))`.

| Part | Reads as |
| --- | --- |
| `weight` | The item's weight for this flavor. |
| `total` | The city's accumulated preference, including the custom adjustment and local influences. |
| Signed square root | Diminishing returns applied to each total before multiplying by the item weight. The factor 10 is the DLL's scaling constant. |

## Expansion and Development

| Flavor | What a higher value favors | Where to check |
| --- | --- | --- |
| Expansion | Producing units that found cities and accepting lower-quality sites. | [Unit production][BuildUnit], [site acceptance][Player] |
| Growth | Buildings that boost food and growth, cities specializing in food and settling near food-rich tiles. | [Buildings][Buildings], [specialization][Specialize], [site evaluation][Sites] |
| TileImprovement | Producing more units to improve tiles before cities report having enough. Also increases the gold weight in site evaluation. | [Units][Units], [city strategies][City], [sites][Sites] |
| NavalGrowth | Coastal buildings that support growth, industry and trade. More cities qualify for the naval growth strategy, and [a second building preference](#hidden-keys) follows this value. | [City strategies][City], [buildings][Buildings] |

### Which sites qualify?

Expansion affects production and site selection. The [production score][BuildUnit] for a unit with the default role `Settle` starts at `30 × (personality − 5)` before site quality and other adjustments. The [site evaluator][Sites] can also shift the preferred spacing between cities outward.

Once the player has a city, [settlement operations][SettleOp] and [opportunistic settlement][Homeland] reject targets below the minimum quality. [`GetMinAcceptableSettleQuality`][Player] sets the minimum to `−3 × clamp(Expansion personality, 0, 12)`. The separate `HaveGoodSettlePlot` check requires a site strictly above it.

| Expansion input | Personality | Minimum internal quality | Quality shown at that minimum |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 70% |
| 50 | 5 | −15 | 59% |
| 100 | 10 | −30 | 44% |

For example, a site with quality −20 fails this check at 50 and passes at 100. The [player summary](../../lua/get-player-summary.lua) shows it as 54% in `BestSettlementLocation`. The [Lua formatter][Lua] converts the internal score, which ranges from −50 to 50, to `floor(100 × sqrt((quality + 50) / 100))` percent. Rounding can give different scores the same displayed percentage.

### Local development

The two city checks still run with custom flavors. In `AI/CIV5AICityStrategies.xml`, the threshold and personality coefficient determine when each applies. The following endpoints use the [merged values](#recheck-the-data).

| City check | At 0 | At 50 | At 100 |
| --- | ---: | ---: | ---: |
| Tile improvement units per city needing improvements | 1.25 | 1.75 | 2.25 |
| Minimum non-lake water share of owned, workable, non-city plots for naval growth | 40% | 35% | 30% |

Recently disbanding a tile improvement unit can override the first check. The second adds 10 local NavalGrowth and 5 WaterConnection and raises the [food process modifier][ProcessAI] by 20. Vox Populi [removes the dedicated sea improvement unit][Boats] and [assigns sea resources to land builders][Workers]. Neither coastal flavor directly orders a tile improvement. The [builder's yield checks][WorkersAI] for feature removal value the natural yields lost or gained by chopping.

## Economy Priority

Food, production, gold, science, culture and faith compete for [city specializations][Specialize]. The [building weights][Buildings] and [trade route scores][Trade] provide other ways to pursue the same goal. The strategist chooses research and policies separately through [forced choices](forced-choices.md).

| Flavor | What a higher value favors | Other effects and limits |
| --- | --- | --- |
| Production | Buildings that increase production, cities specializing in production and settling near productive tiles. | [Site evaluation][Sites] scores potential yields before founding. |
| Gold | Income buildings, trade units and profitable routes. | Higher Gold makes the AI more willing to [demand gold tribute from city-states][Diplomacy] when it takes a hostile approach. It also raises the [value of pillaging][Operations]. |
| Science | Research buildings, science cities and science from trade. | Also affects [settlement scores][Sites]. |
| Culture | Cultural buildings, guilds, culture cities and culture from trade. | Affects both local production and [trade][Trade]. |
| Happiness | Buildings and [projects][Projects] that ease unhappiness, plus settling near new luxuries. | Can activate [happiness strategies](#auto-activation-thresholds). [Settlement scoring][Sites] gives an unclaimed luxury five times its usual happiness value if the empire lacks it. |
| GreatPeople | Buildings and [beliefs][Beliefs] that grant Great Person points. | The investment produces the points. |
| Wonder | [Wonder production][Wonder] and specialization. | The next available wonder caps the specialization weight. Critical defense halves it. |
| Religion | Faith cities, religious buildings, pressure from trade and [purchases to spread religion][Beliefs]. | Purchases depend on conversion targets. |
| Diplomacy | Diplomatic units, [gold gifts to city-states][Diplomacy] and [embassies in city-states][PlayerAI]. | The [diplomat strategies][Strategies] address demand for units. |
| Spaceship | The space program, its [projects][ProjectAI], parts, supporting buildings and eligible production cities. | The four parts each carry weight 150 in the [unit data][Units]. |
| Espionage | Security buildings. Once espionage starts, more leading science cities qualify for extra investment. | The [city check][City] adds 20 local Espionage and raises the [research process modifier][ProcessAI] by 30. Spy assignments are separate. Also affects [specialist scoring][Citizen]. |

When choosing between a [diplomatic mission and an embassy in a city-state][PlayerAI], higher Diplomacy favors the embassy and higher Espionage favors the mission. A civilization pursuing diplomatic victory builds the embassy whenever eligible.

## Military Doctrine

Doctrine expresses combat priorities. The scoring details below describe **native tactical search**. A [learned policy](../../../docs/developers/civ5-dll/unit-ai/simulation/overview.md#policy-switch) can replace engagement search and choose different moves. Keep native thresholds out of the strategist's descriptions.

The [five tactical flavors][VD] appear together when the [game switch][Switch] is on: either the Vox Deorum Tactical Search game option or `VOX_TACTICAL_FLAVORS` enables them. With custom flavors active, [tactical search][Tactics] and the [operational loop][Operations] read all five raw values before situational adjustments. An omitted initial value is 50. See [flavor resolution](../../../docs/developers/civ5-dll/unit-ai/flavors/overview.md) for native estimates and modifiers against a civilization, operation or zone.

| Flavor | What a higher value favors |
| --- | --- |
| Risk | Accepting more danger and potential losses in combat. |
| Occupation | Damaging and capturing enemy cities. Post-capture management is separate. |
| Attrition | Damaging and killing enemy units, including immediate kills. The zone posture of the same name is a separate decision. |
| HoldCity | Holding threatened friendly cities and damaging units that threaten them. Extra threat credit starts above neutral. |
| HoldGround | Fighting on friendly territory, holding citadels and attacking enemy land units on home ground. For attacks on enemy land units there, the effective value is `max(Attrition, 50 + (HoldGround − 50) / 2)`. The two preferences do not stack. |

**When doctrine is off**, the category disappears. Native search then uses the personality value of Attackers for its [risk thresholds](../../../docs/developers/civ5-dll/unit-ai/flavors/scoring.md#risk-thresholds). That is why the Attackers description mentions combat risk only when Risk is unavailable.

## Military Composition

These preferences shape the forces a civilization prepares. [Military reports](../../src/tools/knowledge/get-military-report.ts) and [events](../../lua/event-visibility.lua) describe a unit by name and its [current AI role](../../src/database/enums/UnitAITypes.ts). The [report collector](../../lua/get-military-report.lua) takes one representative per unit type for Unit Stats. For example, player 0's turn 96 military report and promotion events in recorded game `7b1d0f43` show one unit type under both `Explore` and `FastAttack`. Its production weights stay the same.

| Flavor | What a higher value favors | How to distinguish it |
| --- | --- | --- |
| Mobilization | [Dedicating more cities to military production][Specialize]. Each personality point above or below 5 changes the training weight by 80, with a floor of zero. | Production must win the yield choice first. `AI/CIV5CitySpecializations.xml` gives the training city +20 Offense, +20 Defense, +10 Ranged and +75 MilitaryTraining. |
| Attackers (`Offense`) | [Producing reinforcements to fill army formations][City], offensive units, training cities and [city attack promotions][Unit]. | Also raises the offensive weight in [land and sea force planning][Military]. Risk controls losses separately when enabled. |
| Defenders (`Defense`) | Land and sea defense, defensive units and promotions. | At 60 and 80, [emergency unit production](#auto-activation-thresholds) gains priority. |
| CityDefense | Fortifications and promotions for friendly territory or capital defense. | In the audited data, 20 buildings and no units carry this weight. HoldCity affects combat. The [Defense process][Processes] starts at 100 independently in the [city AI][City]. |
| MilitaryTraining | Training buildings and [saving gold for unit upgrades][Homeland]. | War increases the savings priority. Mobilization changes the city role. |
| Recon | [Land explorer demand][Economy] and units suited to reconnaissance. | [Supply limits][Military] still apply. |
| Ranged | Ranged and siege units, extra range and indirect fire. | Includes both `Ranged` and `CityBombard` roles. |
| Mobile | Mobile units and [open-terrain promotions][Unit]. | The `FastAttack` assignment alone does not identify a mobile unit. |
| Naval | A larger fleet, ranged warships, naval infrastructure and coastal settlement. | The naval share of attacking forces depends on coastal city share. At 75 the personality value reaches 8 and qualifies for the [settlement bonus][Sites] coastal civilizations already receive. |
| NavalRecon | [Sea exploration][Economy], melee warships, submarines and [visibility promotions][Unit]. | Both flavors favor many of the same ships. The [relative weights](#overlapping-unit-weights) explain the difference. |
| Air | Offensive and defensive aircraft and air infrastructure. | Covers `AttackAir` and `DefenseAir`. |
| AirCarrier | Ships that carry aircraft. | One ship type has only this [unit weight][Units]. |
| Antiair | Ground and air defenses and interception promotions. | Matches `NeedAntiair`. Covers both `Counter` on land and `DefenseAir` in the air. |
| Nuke | The nuclear program, weapons and some delivery ships. | Like the space program, the enabling project carries weight 250 in `GameInfo/CIV5Projects.xml`. |
| UseNuke | Willingness to launch a [nuclear strike](#nuclear-strikes). | Paired with Nuke so the strategist can weigh production and use separately. |

### Overlapping unit weights

Attackers and Defenders can favor the same unit. All 134 unit types weighted for Defense also have Offense, but 66 have different weights. Naval and NavalRecon share 36 unit types with 33 different weight pairs. Air and Antiair share five types of defensive aircraft. These are [raw weights][Units] in the [audited mod set](#recheck-the-data), before any eligibility checks.

Each row shows one unit type by its default role. Other units with that role can have different weights.

| Example by default role | Attackers | Defenders | Other weights |
| --- | ---: | ---: | --- |
| `Counter` | 2 | 4 | |
| `FastAttack` | 6 | 2 | Mobile 4 |
| `CityBombard` | 4 | 1 | Ranged 6 |
| `AttackAir` | 18 | 10 | Air 18 |
| `DefenseAir` | 8 | 14 | Air 14, Antiair 16 |

**NavalRecon affects both production and scouting.** In the audited data, 37 ship types have a NavalRecon production weight. Compare the two columns in [the unit data][Units] to see which ships gain more from each preference.

| Combat class | Types with NavalRecon | NavalRecon weight | Compared with Naval |
| --- | ---: | ---: | --- |
| Naval melee | 18 | 7 to 40 | Higher for 14, equal for 1, lower for 3 |
| Naval ranged | 15 | 5 to 25 | Lower for all 15 |
| Submarine | 3 | 30 to 36 | Higher for 1, equal for 2 |
| Carrier | 1 | 40 | No Naval weight |

The [economic AI][Economy] separately estimates how many ships should explore the coast and ocean. When it reassigns an existing ship to `ExploreSea`, it checks the default role, skips ranged ships that cannot hide and checks availability and ocean access. A ship can therefore gain production priority without becoming an explorer.

### Nuclear strikes

[DoNuke][Military] can request a strike without a roll when defeat looks imminent or either side has already used nuclear weapons against the other. Otherwise only some wartime situations trigger a roll. The [diplomacy reader][Manager] rounds UseNuke divided by 10 and clamps the cutoff to 1 through 10. The [roll][Game] ranges from 0 through 9 and succeeds on equality. A request still needs a feasible attack.

| UseNuke input | Cutoff | Successful rolls out of 10 when tested |
| ---: | ---: | ---: |
| 0 | 1 | 2 |
| 50 | 5 | 6 |
| 85 | 9 | 10 |
| 100 | 10 | 10 |

[Rivals][Diplomacy] can read this preference too. In the ordinary estimate they multiply the cutoff by 10. When only the other side has nuclear weapons, an estimate of at least 60 increases the observer's Afraid score. When both have them, at least 30 increases the Guarded score. These scores compete with other diplomatic considerations.

## Hidden keys

[The resolver][Aliases] omits these keys from the choices. Both partial updates and Flavor mode refreshes calculate their values from the current game and any submitted changes. A fixed 50 removes the custom adjustment while leaving local strategy bonuses in play.

| Canonical key | Applied value | Why it shares a control or stays fixed |
| --- | --- | --- |
| Infrastructure | 50 | Only two buildings and one unique unit carry this weight. The [builder AI][WorkersAI] has no direct road-building preference for it. |
| Airlift | 50 | Its single building already has weights of 30 each for Air, Antiair and Airlift. Copying Air would add no new target. |
| WaterConnection | 50 | The two [connection buildings][Ports] already get both coastal preferences. This avoids a third adjustment at the cost of separate control over connections. |
| NavalTileImprovement | Copy NavalGrowth | Covers every NavalGrowth building plus three more. The [unit weights][Units] have no matching entry. |

Setting NavalGrowth to 80 also sets NavalTileImprovement to 80. The five shared buildings get two increases, the other three get one. Below 50 the overlap amplifies the penalty instead. These [building weights][Buildings] show the tradeoff without relying on the names of buildings a modmod might replace.

| Building group | Types | NavalGrowth | NavalTileImprovement | WaterConnection |
| --- | ---: | ---: | ---: | ---: |
| Water connections | 2 | 20 | 20 | 40 |
| Other shared coastal buildings | 2 | 20 | 20 | 0 |
| Power generation | 1 | 10 | 30 | 0 |
| Coastal industry | 1 | 0 | 50 | 0 |
| Corporate buildings | 2 | 0 | 30 or 60 | 0 |

[Isolation unhappiness][City] in a major civilization's city can add [60 locally][Connection] to Infrastructure, TileImprovement and WaterConnection. With at most one coastal city, a separate [native economic strategy][Economy] can subtract 10 WaterConnection at player and city level (`AI/CIV5AIEconomicStrategies.xml`). The [Lua setter][Lua] leaves that strategy under native control.

## Auto-activation thresholds

[SetCustomFlavors][Lua] updates **strategy flags** that the game checks directly. It sets the flags and their adoption dates without applying the XML flavor adjustments associated with normal strategy adoption. For example, Defenders at 80 enables both defensive flags. [City specialization][Specialize] reads those flags directly when it next evaluates production.

| Raw input or condition | Flags or decisions |
| --- | --- |
| Expansion below 30 | Enough expansion. At exactly 30 this flag clears. |
| Expansion at least 60 | Check early expansion, then expansion to other continents if the first check fails. |
| Happiness at least 60 / 80 | Need happiness / critical need. |
| Religion at least 60 | Developing religion. |
| Recon or NavalRecon at least 70 | Need land or sea exploration, respectively. |
| Diplomacy at least 70 / 90 | Need diplomats / critical need. |
| Spaceship at least 90 | Final spaceship push. |
| Defenders at least 60 / 80 | Empire defense adds 250 emergency production weight. Critical defense adds another 1,250 and halves wonder specialization weight. |
| Naval at most 25 | Enough naval units. Zero the sea production specialization weight. |
| Naval at least 60 / 80 | Need naval units adds 50 sea weight. Critical need adds another 250. |
| Game state | Check losing money, the four victory pursuits and ordinary or critical barbarian eradication. |

### Why refresh timing matters

Each call stamps enabled strategies with the current turn plus ten and disabled ones with the current turn, even when the flag stayed unchanged. The [military][Military] and [economic][Economy] AI wait at least ten turns after a disable stamp before testing adoption again. A refresh on turn 100 allows a restart no earlier than 110. Refreshing on turn 105 moves that to 115. The exceptions in `IsEconomicStrategyBlacklisted` and local city strategies continue to use their own checks.

A strategist refreshing every five turns can therefore keep native demand checks for ranged, mobile, air, antiair, carrier and nuclear units inactive. For example, the city bonus of 75 Ranged in `AI/CIV5AIMilitaryStrategies.xml` belongs to native adoption of `NEED_RANGED`. Raising Ranged still changes production and promotion scores without setting a target unit ratio.

The same distinction applies to `AT_WAR`, `WINNING_WARS`, `LOSING_WARS` and `WAR_MOBILIZATION`. The setter clears these military flags. Diplomatic war status remains independent. For example, the [exploration calculation][Economy] halves demand on the `AT_WAR` flag, while a separate check can stop exploration when losing a war. While the flag is set, the AI only tries to [buy the last unit of an operation][Military] when winning its wars.

### Strategy mode and grand strategy

In Strategy mode, the [Lua strategy setters][Lua] explicitly apply or reverse player and city flavor adjustments when a strategy changes. A native strategy transition does its own propagation. For example, war mobilization can add 250 training weight and the enough-units flag can clear training and emergency weights.

In either mode, setting a grand strategy asks cities to reconsider specialization and updates diplomatic victory pursuit: Conquest maps to domination, Culture to culture, UnitedNations to diplomacy and Spaceship to science. A production boost can go to military training or spaceship production according to the [grand strategy's own weights][Specialize].

## Recheck the data

The counts and sample weights above come from the merged `Civ5DebugDatabase.db` reviewed on 2026-12-21 (Community Patch 152, Vox Populi 17, Vox Deorum 1, DLL checkout `4a8c93f8`). The snapshot had `IPC_CHANNEL=1`, `AI_UNIT_PRODUCTION=0` and `PERSONALITY_FLAVOR_MAX_VALUE=10`. The [alternate unit production option][Options] affects native ratio checks. Check the [actual game switch][Mods] for tactical flavors. Base XML paths are relative to `Assets/DLC/Expansion2/Gameplay/XML/` in Civilization V.

To check another mod set, run these read-only queries against its merged database. The first query counts units weighted for Naval, NavalRecon, both and both with differing weights. It then repeats those counts for Offense and Defense. Counts include unique units and replacements across civilizations. Compare the building rows and city thresholds before changing the hidden rules.

```sql
WITH weights AS (
  SELECT UnitType,
    MAX(CASE WHEN FlavorType = 'FLAVOR_NAVAL' THEN Flavor END) AS navy,
    MAX(CASE WHEN FlavorType = 'FLAVOR_NAVAL_RECON' THEN Flavor END) AS recon,
    MAX(CASE WHEN FlavorType = 'FLAVOR_OFFENSE' THEN Flavor END) AS offense,
    MAX(CASE WHEN FlavorType = 'FLAVOR_DEFENSE' THEN Flavor END) AS defense
  FROM Unit_Flavors GROUP BY UnitType
)
SELECT COUNT(navy), COUNT(recon), COUNT(navy + recon), SUM(navy <> recon),
       COUNT(offense), COUNT(defense), COUNT(offense + defense), SUM(offense <> defense)
FROM weights;

SELECT BuildingType, FlavorType, Flavor
FROM Building_Flavors
WHERE FlavorType IN ('FLAVOR_NAVAL_GROWTH', 'FLAVOR_NAVAL_TILE_IMPROVEMENT',
                     'FLAVOR_WATER_CONNECTION', 'FLAVOR_AIRLIFT', 'FLAVOR_INFRASTRUCTURE')
ORDER BY BuildingType, FlavorType;

SELECT s.Type, s.WeightThreshold, m.FlavorType, m.Flavor AS coefficient
FROM AICityStrategies s
JOIN AICityStrategy_PersonalityFlavorThresholdMods m ON m.AICityStrategyType = s.Type
WHERE s.Type IN ('AICITYSTRATEGY_ENOUGH_TILE_IMPROVERS', 'AICITYSTRATEGY_NEED_NAVAL_GROWTH');
```

[Aliases]: <../../src/utils/strategies/flavors.ts>
[Beliefs]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvReligionClasses.cpp>
[Boats]: <../../../civ5-dll/(2) Vox Populi/Database Changes/Units/PreUnitChanges.sql>
[BuildBldg]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvBuildingProductionAI.cpp>
[BuildUnit]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvUnitProductionAI.cpp>
[Buildings]: <../../../civ5-dll/(2) Vox Populi/Database Changes/AI/BuildingFlavorSweeps.sql>
[Citizen]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvCityCitizens.cpp>
[City]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvCityStrategyAI.cpp>
[Connection]: <../../../civ5-dll/(2) Vox Populi/Database Changes/AI/StrategyChanges.sql>
[Defs]: <../../../civ5-dll/(1) Community Patch/Database Changes/Defines/CoreDefineChanges.sql>
[Diplomacy]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvDiplomacyAI.cpp>
[Economy]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvEconomicAI.cpp>
[Game]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvGame.cpp>
[Grand]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvGrandStrategyAI.cpp>
[Homeland]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvHomelandAI.cpp>
[Lua]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/Lua/CvLuaPlayer.cpp>
[Manager]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvFlavorManager.cpp>
[Military]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvMilitaryAI.cpp>
[Mods]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CustomMods.h>
[Operations]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/VoxTactical/CvTacticalOperationalLoop.cpp>
[Options]: <../../../civ5-dll/(1) Community Patch/Database Changes/NewCustomModOptions.xml>
[Player]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvPlayer.cpp>
[PlayerAI]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvPlayerAI.cpp>
[Ports]: <../../../civ5-dll/(2) Vox Populi/Database Changes/City/Buildings/BuildingChanges.sql>
[ProcessAI]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvProcessProductionAI.cpp>
[Processes]: <../../../civ5-dll/(2) Vox Populi/Database Changes/AI/ProcessFlavorSweeps.sql>
[ProjectAI]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvProjectProductionAI.cpp>
[Projects]: <../../../civ5-dll/(2) Vox Populi/Database Changes/AI/ProjectFlavorChanges.sql>
[Set]: <../../src/tools/actions/set-flavors.ts>
[SettleOp]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvAIOperation.cpp>
[Sites]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvSiteEvaluationClasses.cpp>
[Specialize]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvCitySpecializationAI.cpp>
[Strategies]: <../../../civ5-dll/(2) Vox Populi/Database Changes/AI/NewStrategies.xml>
[Switch]: <../../src/utils/strategies/tactical-flavors.ts>
[Tactics]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvTacticalAI.cpp>
[Trade]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvTradeClasses.cpp>
[Unit]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvUnit.cpp>
[Units]: <../../../civ5-dll/(2) Vox Populi/Database Changes/AI/UnitFlavorSweeps.sql>
[VD]: <../../../civ5-mod/SQL/VoxDeorum_Options.sql>
[Wonder]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvWonderProductionAI.cpp>
[Workers]: <../../../civ5-dll/(2) Vox Populi/Database Changes/WorldMap/Improvements/BuildChanges.sql>
[WorkersAI]: <../../../civ5-dll/CvGameCoreDLL_Expansion2/CvBuilderTaskingAI.cpp>
