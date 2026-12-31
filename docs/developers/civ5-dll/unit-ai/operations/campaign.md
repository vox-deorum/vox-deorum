# Unit AI: Military Campaign

**Military campaign** logic decides when an AI player creates and maintains a persistent military operation. The relevant code is in `civ5-dll/CvGameCoreDLL_Expansion2`, primarily `CvMilitaryAI.cpp`, `CvAIOperation.cpp`, `CvArmyAI.cpp`, `CvDiplomacyAI.cpp`, `CvPlayer.cpp`, `VoxTactical/CvTacticalOperationalLoop.cpp`, and `CvTacticalAnalysisMap.cpp`. See the [operations overview](overview.md) for related control paths.

## Campaign destination state

| Term | Meaning |
| --- | --- |
| **Operation target** | The lasting campaign destination, usually a city plot or adjacent coastal water. |
| **Army goal** | The active movement waypoint. Initialization and retargeting normally set it from the target, though a family can use a deployment plot. |
| **Muster point** | The plot where the army assembles before moving to its goal. |
| **Muster city** | The associated city that supplies the muster point when the family uses a city source. |

Target and muster persist separately. [Organization](organization.md) owns membership; [stages](stages.md) tracks progress; [lifecycle](lifecycle.md#completion-abort-and-cleanup) defines finishing conditions; [tactics](../tactics/overview.md) issues this turn's missions.

## Campaign families

`CvMilitaryAI::DoTurn` runs `UpdateOperations` for AI-controlled major civilizations only. It reviews wars, threatened cities, attack candidates, and available forces before unit movement. Each operation family supplies its own creation test and initial destination.

| Family | Creation input | Initial target and muster |
| --- | --- | --- |
| City attack | Reachable, scored enemy city with a land, naval, or combined approach. | The chosen path sets the city target and muster city. Naval and combined approaches use adjacent water plots. |
| Pillage enemy | Wartime offensive request with sufficient forces. | Best border-zone enemy city by worked luxury and strategic resources; compatible nearby friendly city for muster. |
| Rapid response | Threatened land city or a nearby enemy land force during defense review. | Threatened city at war declaration, otherwise the city owning the selected enemy plot; the army seeks a blocking position. |
| City defense | Threatened land city in an enemy-dominated tactical zone. | The threatened city is target and initial destination. |
| Naval superiority | Threatened coastal city with an adjacent reachable water plot. | Friendly coastal water for muster and water beside the threatened city for target. |
| Nuclear attack | Available nuclear unit and a successful launch decision. | Best eligible enemy city in range; the selected unit's plot is muster. |
| Carrier group | Unassigned carrier that does not need healing. | Suitable deployment zone, or its current plot or adjacent coastal water when it begins in a city. |

During the strategic review, `CheckLandDefenses` creates rapid response and city defense, and `CheckSeaDefenses` creates naval superiority, only when the war state is troubled, defensive or nearly defeated; a city-state enemy is treated as offensive. At a war declaration, `SetupInstantDefenses` starts rapid response and naval superiority for the most threatened land and coastal cities regardless of war state.

### Attack targets

Military AI caches two lists of `CvAttackTarget` records: routes to enemy cities and reversed routes exposing our own cities. This avoids repeating expensive army pathfinding for each consumer. Each record describes one candidate path between two cities:

| Field | Meaning |
| --- | --- |
| Muster, staging, and target plots | The launching city, the path plot a few steps short of the target, and the target city. |
| Army type | Land, naval, or combined, whichever approach scored best. |
| Path length and approach score | How far the army travels, and how many usable plots surround the target within reach of the staging plot. |
| Preferred | Whether the target scored above a third of this turn's best target. |

`CvMilitaryAI::UpdateAttackTargets` rebuilds both lists at the start of every Military AI turn, including for human players, because AI code reads their lists too. For each own city, `GetArmyPathsFromCity` finds land and water paths to nearby foreign cities. `SetBestTargetApproach` then compares land, naval, and combined approaches, and the best one must score above 30.

- **Attack targets.** Paths that pass a safety check are ranked by `ScoreAttackTarget`, which weighs [travel cost](#travel-cost-and-distance-limit), city and conquest value, liberation value, and relevant city-state quests. Only the best path per target city and army type is kept, and the strongest candidates are marked preferred.
- **Exposed cities.** Each path is also reversed and scored from the other player's side, with a more lenient safety check and a simple approach-over-distance score. Own cities that score above a third of the best become exposed cities, listed once per potential attacker.

#### Travel cost and distance limit

`ScoreAttackTarget` uses the cost of the army path, which the pathfinder reports in tiles of open land. The costs below are rounded. Technology does not change these costs:

| Tile entered | Cost |
| --- | --- |
| Open land | 1 |
| Road, railroad, or city, on any terrain | 0.53 |
| Water, from another water tile | 0.67 |
| Hills, forest, and other rough ground | 1.57 |
| Water from land, or land from water, except at a city | 2.13 |

A city keeps `1 / (1 + e^((cost - 16) / 4))` of its score: half at a cost of 16, and less as the cost rises. A naval or combined attack is worth 60% of an identical land attack before distance is considered.

Special reasons to attack, such as recapturing our own city, multiply the score. A city is dropped from the list when the share it keeps times these multipliers is below 0.35. Penalties for attacking city-states lower the score but do not count toward this limit.

| City at a travel cost of 20 | Share kept | Multiplier | Result |
| --- | --- | --- | --- |
| No special reason | 0.27 | 1 | 0.27, dropped |
| Founded by us | 0.27 | 1.5 | 0.40, kept |

The Military AI log lists the travel cost of each attack target, and each route dropped as "too far to attack".

#### Consumers

The lists feed these decisions:

| Query | Used by |
| --- | --- |
| `RequestCityAttack` | Creating [city attack operations](#city-attacks-and-muster). |
| `HavePreferredAttackTarget`, `IsPreferredAttackTarget` | Diplomacy AI war, peace, and war-bribe decisions; the offensive weight in [army sizing](../production/military.md#land-force-demand); [zone value](../tactics/targets-and-postures.md#zone-order) in tactics; and whether units pillage an enemy city's tiles. |
| `IsExposedToEnemy` | Diplomacy AI war and peace decisions, Homeland AI patrol targets, the Tactical AI city garrison passes, and the defensive weight in army sizing. |

### City attacks and muster

Diplomacy can request a city attack while preparing for war, while war state gates attacks and defensive pullbacks during a war. `RequestCityAttack` walks the [attack target](#attack-targets) list for the intended enemy. Careful requests skip targets that are not preferred and wait until an earlier army against the same city has left own territory. The record's army type selects the land, naval, or combined city attack operation, and the operation receives the target and muster cities.

City attacks therefore choose the muster city with the target. Every own city is tested as a path origin, so the highest-scoring route for that target and army type can start farther away than the nearest city.

Other families use the closest compatible friendly coastal city for naval work, the closest own city within 23 plots that has access to the target's landmass for land work without a precomputed path (including rapid response), or the selected nuclear unit's plot. A naval city attack against a non-coastal target substitutes a compatible own-and-enemy coastal city pair. During recruitment and gathering, the muster point can move to the army's center of mass so late members head toward the assembled army. Only the city that owns the muster plot can accept the operation's production request. See [formation requests and commitments](../production/military.md#formation-requests-and-commitments).

## Nuclear campaigns

Nuclear weapons use a specialized stockpile and launch decision. The `MILITARYAISTRATEGY_NEED_NUKE` [strategy flag](../concepts.md#strategy-flags) keeps nuclear production attractive while nuclear unit stock is below one third of the player's `FLAVOR_NUKE` flavor (personality plus grand strategy), rounded down. No-nukes games disable it; otherwise the Nuclear Gandhi override keeps the strategy active.

`CvMilitaryAI::DoNuke` considers war enemies. It requests a strike if the enemy has immense relative military strength or the AI faces near defeat. Against a major civilization, a previous nuclear exchange also triggers a strike request. Otherwise, military pressure, hostile relations or victory pressure can prompt a `FLAVOR_USE_NUKE` roll against that major civilization.

A nuclear attack pairs owned nuclear units with enemy cities in range. It avoids cities about to fall and cities originally owned by the attacker, rewards enemy military and economic value, penalizes friendly and neutral collateral damage, and avoids repeat fallout. The best positive target becomes the operation target. The operation can fire during setup; if it cannot fire yet, it retries on each operation pass until it can fire and then completes (see [nuclear attack stages](stages.md#nuclear-attacks)). When it fires, it moves movable friendly units out of the blast radius when possible and issues the nuclear mission. Nuclear units bypass Tactical recruitment and the [tactical simulation](../simulation/overview.md).

## Target lifecycle

Initialization stores target and muster, then sets the army goal. Recruiting and gathering use muster; movement follows the goal. See [operation stages](stages.md#lifecycle-overview) for the stage sequence and [completion and abort](lifecycle.md#completion-abort-and-cleanup) for terminal handling.

The default [Army March](../commands/march.md) path rechecks each prepared combat army's order before its March runs and after every command:

| Point | Prepared order check |
| --- | --- |
| After each command | `RefreshPreparedArmies` erases a missing operation, sets a missing army to `AI_ABORT_NO_UNITS`, updates the waypoint when the stage, target, muster or goal changed, and removes a terminal or unrepairable order. |
| March execution | `ExecuteMarch` re-resolves the order. An aborted operation or changed order is updated or removed; a valid new order refuses the command and leaves the offer for the next estimate. |
| Loop exit | `FinishPreparedArmies` runs the safety move, then `FinishMove`, then `FinishTurn` when the move progressed. A finish that does not progress kills the operation. |

### Retargeting

Target checks run before and after army movement. Each family's validator can keep its destination, replace it, or abort:

```mermaid
flowchart TD
    V[Family validates destination] --> K[Keep current target]
    V --> R[Choose valid replacement]
    V --> A[Abort operation]
    R --> U[Update target and army goal<br/>preserve muster point]
    K --> M[Continue operation]
    U --> M
```

| Family | Validation and replacement |
| --- | --- |
| City attack | Keeps the city while it is unowned or belongs to the intended enemy; otherwise aborts. |
| City defense | Keeps the city while friendly; otherwise aborts. |
| Nuclear attack | Keeps the city while enemy-owned; otherwise aborts. |
| Pillage | Replaces the target with the best valid border-city resource target, or aborts. |
| Naval superiority | Uses the shortest valid water path among the three highest-ranked threatened coastal cities, or aborts. |
| Rapid response | Replaces a target more than five plots from the strongest visible enemy land cluster near the homeland; aborts with `AI_ABORT_NO_TARGET` when no visible enemy cluster is near the homeland. |
| Carrier group | Ranks suitable zones on the carrier's landmass, then falls back to friendly coastal water or aborts. |

Pillage and naval-superiority operations accept any valid replacement immediately. A carrier group aborts if the carrier is projected to die next turn. Losing the carrier in slot 0 also aborts the group, even during Recruiting.

## Abort and cleanup

An operation can abort for an invalid target, strategic or diplomatic cancellation, army-strength loss, a lost path, or timeout. The normal timeout is more than 42 turns; carrier groups continue indefinitely. See [operation completion, abort, and cleanup](lifecycle.md#completion-abort-and-cleanup) for shared terminal checks and cleanup timing.

| Event | Result |
| --- | --- |
| Member leaves during recruiting | Reopens its formation slot for recruitment or production. |
| Member leaves after recruiting | Aborts if the filled count falls below half the original required count, rounded down. With exactly two required slots, the operation aborts if fewer than two slots remain filled. |
| No step path | Combat army movement records `AI_ABORT_LOST_PATH`. |
| Dangerous waypoint | A prepared army's next waypoint fails `IsWaypointTooDangerous` while the army is moving, and the operation records `AI_ABORT_TOO_DANGEROUS`. |
| Strategic review | Cancels all land and sea military operations for forced peace; cancels offensive operations against an opponent not at war and unable to declare war, or on a defensive war-state pullback; and cancels defensive operations when the threatened-city list for a domain is empty. |

An improving tactical zone alone does not cancel a city-defense operation. It still uses the shared deployment completion rule. Released members and their temporary reserve exclusion are covered by [membership and release](organization.md#membership-and-release).

## Diagnostics

`CvMilitaryAI::DoTurn` refreshes military state and runs `UpdateAttackTargets` and `UpdateOperations` before unit movement. `CvDiplomacyAI` supplies war intent and state, and `CvPlayer::UpdateCityThreatCriteria` ranks city threats. Check `MilitaryAILog.csv` for ranked attack targets and exposed cities. Use `OperationalAILog.csv` with the shared [operation diagnostics](lifecycle.md#diagnostics) to follow a target, retarget, abort, and cleanup.
