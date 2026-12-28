# Unit AI: Upgrade

An **upgrade** replaces an existing unit with a newer civilization-specific type. The **upgrade target** is the type resolved from the unit's upgrade class, including a valid trait-provided special target. The **replacement** inherits the old unit's applicable state.

This page also covers **promotion selection**, the separate process that spends earned promotions. Read [Promotion AI](#promotion-ai) if that is your task; promotion selection does not use the upgrade ranking or replacement path.

The main code is in `civ5-dll/CvGameCoreDLL_Expansion2/CvHomelandAI.cpp`, `CvUnit.cpp`, `CvTacticalAI.cpp`, `CvArmyAI.cpp`, `CvEconomicAI.cpp`, `CvPlayerAI.cpp`, `CvPlayer.cpp`, and `CvGameCoreUtils.cpp`. See the [unit AI overview](overview.md) for related responsibilities.

## Homeland upgrade pass

`CvHomelandAI::PlotUpgradeMoves` scans AI-controlled units, including army members. It ranks candidates, upgrades those still legal and safe as it spends gold, then makes a [savings request](acquisition.md#savings-and-investment) for the leading deferred candidate.

```mermaid
flowchart TD
    S[Scan player units] --> G[Homeland candidate gates]
    G --> R[Resolve target and rank survivors]
    R -->|none| X[[Cancel unit-upgrade savings request]]
    R -->|some| A[Inspect next candidate]
    A --> C{Ready and safe?}
    C -->|no| F[Remember first deferred candidate]
    C -->|yes| RS{Resources left after<br/>the aluminum reserve?}
    RS -->|no| K[Skip without deferral]
    K --> M{More candidates?}
    RS -->|yes| SP{Supply allows?}
    SP -->|no| F
    SP -->|yes| U[Detach slot, upgrade, restore replacement]
    U --> M
    F --> M
    M -->|yes| A
    M -->|no| Q{Deferred candidate exists?}
    Q -->|yes| C2{Price above zero?}
    C2 -->|yes| W[[Replace unit-upgrade savings request]]
    C2 -->|no| E[[End pass; an existing request remains]]
    Q -->|no| X
```

| Layer | Applied rules |
| --- | --- |
| Homeland candidate | AI-controlled, able to move, alive beyond this turn, on an owner-territory plot in its native domain, and unembarked. |
| Upgrade target | `CvUnit::GetUpgradeUnitType` resolves the civilization-specific target. Homeland also requires its prerequisite technology. Events can veto the normal target; traits can supply a special target. |
| Shared action | `CvUnit::CanUpgradeRightNow` and `CanUpgradeTo` validate readiness, target technology and project, a legal end-turn plot and territory, unit-class limits, cargo (compatible transport, nothing on board), gold, strategic resources, and an air-unit city or carrier. Events can veto the action. |
| Homeland safety and supply | Local danger must stay below current hit points. `HasResourceForNewUnit` repeats the replacement resource check and also holds back aluminum still needed for the spaceship and core cities. A ready, safe unit that fails this repeat check is skipped and is not counted as deferred. A no-supply unit is not upgraded if the player was at or above the [supply cap](concepts.md#supply) when the pass started. |

The shared territory rule also accepts applicable vassal or city-state territory. Homeland is narrower because its candidates begin on owner plots.

## Ranking and reservation

Homeland ranks lower-power unit types first. Units that can upgrade now and are safe get the largest boost; the rest, all on owner plots, get a smaller one. Non-land units double their score before experience adds the final bonus. The stable descending order determines both upgrade order and the first deferred candidate. A unit short of ordinary replacement resources fails the shared readiness check, so it can be that candidate; one that only fails the aluminum reserve cannot.

Every completed paid action spends gold before the next candidate is tested. When the first deferred candidate has a positive price, Homeland cancels the current `PURCHASE_TYPE_UNIT_UPGRADE` request and replaces it with that price. Its priority is 500 plus 100 per military-training flavor point, with that flavor counted fifty-fold at war. A positive flavor puts this [savings request](acquisition.md#savings-and-investment) above the ordinary unit category; a zero flavor leaves the two tied. A deferred free upgrade leaves an existing request unchanged. When the scan finds no candidate, or every candidate upgrades or is skipped before deferral, Homeland cancels the request so other purchases can use the gold.

## Replacement state

`CvUnit::DoUpgrade` pays a paid action's price, creates the replacement on the old unit's plot, and fires the upgrade event. Conversion transfers state and schedules the old unit for delayed removal. The target's movement rule then either finishes the replacement's movement or copies activity and related movement state from the old unit.

```mermaid
flowchart LR
    P[Pay price for a paid action] --> N[Create replacement<br/>on the old unit's plot]
    N --> E[Fire upgrade event]
    E --> C[Convert state and schedule<br/>old unit for delayed removal]
    C --> M{CanMoveAfterUpgrade?}
    M -->|no| F[Finish movement]
    M -->|yes| I[Inherit activity and<br/>related movement state]
    F --> R[[Replacement unit]]
    I --> R
```

| State area | Replacement handling |
| --- | --- |
| Identity and location | Receives the resolved target type, owner, plot, name, and applicable visual state. |
| Combat progress | Carries compatible promotions, experience, damage, movement state, origin, transport relationships, and ownership history. Each promotion dropped because it no longer fits a change between melee and ranged combat lowers the level by one, so a new one can be picked. |
| Commands and missions | Starts with no mission queue. A target that can move after upgrading copies the old unit's activity and related movement state; otherwise `finishMoves` ends movement without explicitly clearing activity. |
| Movement | A unit that already moved stays finished. Otherwise the target's `CanMoveAfterUpgrade` rule decides whether movement ends. |
| Army membership | Homeland removes the old unit from its formation slot before upgrade and restores the replacement when the army still exists. [Membership and release](operations/organization.md#membership-and-release) covers the mechanics. |
| Turn ownership | Homeland processes the old unit ID and marks the replacement `TurnProcessed`, stopping another controller from claiming it that turn. |

`CvUnit::upgradePrice` returns zero for a 100% promotion discount, allowing an upgrade with zero gold. Other eligibility, resource, territory, and supply rules still apply.

Otherwise the base price comes from `GetBaseUnitUpgradeCost`. With `MOD_BALANCE_UNIT_UPGRADE_COST` (on in Vox Populi) it is the difference between the two units' base purchase costs. Without it, it is a fixed base plus a multiple of any production-cost increase, with an optional multiplier for the old unit's technology era. A configured exponent applies to either. `CvPlayer::GetUpgradeCost` then applies handicap modifiers, including per-era ones and AI ones, and the player's upgrade-cost modifier, before the unit's promotion discount.

The result rounds down to the configured gold step, which is also the minimum price (five gold by default). Minor civilizations and barbarians have a base price of zero, so their price is that minimum; minor civilizations skip the gold check.

## Caller-specific policies

| Caller | Opportunity and policy |
| --- | --- |
| Homeland AI | Runs the ranked all-unit pass, owner-territory and danger rules, resource and supply checks, formation-slot restoration, and savings request. |
| Tactical AI | Attempts ready, unharmed units at several tactical opportunities. It applies the supply policy and processes the replacement. A barbarian camp defender upgrades for free. |
| Army AI | `CvArmyAI::AddUnit` upgrades a unit as it joins a formation slot, under the supply policy, and the replacement takes the slot. |
| Automatic free upgrade | Technology acquisition and unit creation upgrade a unit for free when it has a free-upgrade promotion or the player has that trait, and the target can train. It uses shared target and replacement primitives without Homeland ranking or gold cost. |
| Human or scripted action | Unit commands and Lua wrappers expose the shared eligibility and replacement actions. |

The Homeland, Tactical, and Army AI share a supply policy: upgrade while the player is under the supply cap, or when the old unit already consumes supply. This keeps a no-supply unit from adding a supply burden at or above the cap.

## Promotion AI

`CvPlayerAI::AI_doTurnUnitsPost` runs promotion selection at the end of `CvPlayer::doTurnUnits`, before the unit AI moves that turn. It covers every unit of a player whose promotions the AI controls. `CvMilitaryAI::BuyEmergencyUnit` also promotes its [emergency purchase](acquisition.md) immediately, since tactical purchases happen after that pass.

`CvUnit::AI_promote` scores every legal promotion through `AI_promotionValue`. The score uses promotion effects, the ten relevant personality flavors, unit domain, and ranged capability. On an enemy-owned plot while at war, terrain scoring uses owned plus plot-owner plots for every role. Otherwise the [UnitAI role](concepts.md#unitai-roles) only distinguishes explorers: `UNITAI_EXPLORE` and `UNITAI_EXPLORE_SEA` score terrain prevalence against map-wide counts instead of owned plots. Custom flavors override the personality reads, so Lua can steer promotion taste.

The scorer prefers deeper trees as level rises, includes half the value of the best newly unlocked promotion, adds a random bonus up to the candidate's score, and strongly favors instant heal at half health or less. It takes the best candidate and repeats until the unit has spent all banked promotions. `PromotionLog.csv` records scored candidates and the selection when AI logging is enabled.

With AI logging enabled, `PlayerHomelandAILog.csv` (one file per player when AI logs are split) records completed Homeland upgrades and the gold needed by the leading deferred candidate. It does not say why a candidate was deferred, so inspect its target, local danger, strategic resources, supply count, gold, and formation slot.
