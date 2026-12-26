# Unit AI: Army March

An **Army March** moves a land, naval or combined combat army toward its operation. When `march.enabled` is nonzero, these armies compete for moves in the command loop. Gather chooses positions around the native waypoint, and a new enemy on the approach can interrupt the command.

```mermaid
flowchart TD
    P["Prepare each combat army<br/>before the command loop"] --> R["Army battlefield<br/>one March offer"]
    R --> E["Estimate<br/>goal weight, progress, theater"]
    E --> C["Readiness<br/>live order and available members"]
    C -->|Passed| X["Gather<br/>position near the waypoint"]
    X -->|New contact| Y["Yield<br/>offer stays ready"]
    X --> F["Finish army<br/>safety move, FinishMove, FinishTurn"]
    Y --> E
```

| Stage | What it supplies | Function |
| --- | --- | --- |
| Prepare | Reserve recruitment, checkpoint cleanup, this turn's waypoint and corridor. | `PrepareArmy` in `civ5-dll/CvGameCoreDLL_Expansion2/VoxTactical/CvTacticalOperationalLoop.cpp`. |
| Estimate | Goal weight, readiness gain, theater with the full army, opening priority and available members. | `EstimateArmyMarch`. |
| Check | Confirm the prepared order still matches. | `CheckArmyMarch`. |
| Execute | Run Gather and move distant members toward the waypoint, yielding on new contact. | `ExecuteMarch`, `PositionUnitsAroundTarget`. |
| Finish | Safety moves, then the native move and stage transition. | `FinishPreparedArmies`, `CvAIOperation::FinishMove` and `FinishTurn`. |

## Enablement and turn integration

`CvTacticalAI::PlotOperationalArmyMoves` prepares an operation when all of these hold:

- The operational loop and `march.enabled` are on for the player. `IsMarchEnabled` also excludes barbarians.
- The operation has not already moved this turn.
- Its army type is land, naval or combined.

A prepared operation does not call `CvAIOperation::DoTurn` in the native pass. `PrepareArmy` runs the operation's prepare step, records the waypoint and corridor, and removes the army's units from the independent tactical roster. The command loop then owns the army's movement until the loop ends.

An operation that is not prepared follows the native path. That includes escorts, every operation when `march.enabled` is 0, and armies that already moved. With March off, no army battlefields exist, no army members join Fight or Withdraw recruitment, and discovery stays on the opening tactical snapshot, so behavior is unchanged from the native pass. When March is on, a matching operation whose `PrepareArmy` fails gets no native pass: it is reported and killed.

At the end of the loop, `FinishPreparedArmies` handles every prepared army that remains:

| Condition | Result |
| --- | --- |
| Operation is gone. | Skipped. |
| Operation is aborted. | `ReleaseAllUnits`, then `Kill`. No `FinishMove` or stage transition. |
| Army is gone. | `SetToAbort(AI_ABORT_NO_UNITS)`, then `Kill`. |
| Operation is live. | `MoveArmyUnitsToSafety` on members that can still act, then `FinishMove`. When it returns true, `FinishTurn` applies the stage transition. |
| `FinishMove` returns false. | `Kill` the operation in the same pass. |

A host stop keeps the effects already committed and skips the remaining finishes. The prepared list is then cleared.

## Formation progress

At **muster**, which means the Recruiting or Gathering stage, the March scores arrival at the army's muster plot. In later stages it scores arrival at the army goal. The **waypoint** is `ComputeTargetPlotForThisTurn`, and the **corridor** is the step path from the army center to the stage target: the muster plot at muster and the goal while moving. The waypoint sits on that path. The corridor is rebuilt only when the waypoint or stage target changes.

Readiness gain adds two distances: the hexes a member needs to reach the waypoint's arrival radius, and the steps from the waypoint to the end of the shared path. An intermediate waypoint has a radius of two hexes. At the end of the path, March uses the operation's gather tolerance at muster or its deployment range at the goal. Operations without a final deployment, such as carrier groups, keep the two-hex radius at their goal.

A member inside the radius or whose nearest corridor tile is beyond the waypoint has zero distance for the first leg. The remaining corridor steps still count. The score converts the distance to turns at the member's base movement rate, credits the fraction of a turn it can still move, and averages gains across the whole roster. Gather finds the actual routes, which can include a detour around land even if it puts a ship farther from the fleet.

## Goal weight and theater

`ArmyMarchGoalWeight` prices the operation's purpose:

| Operation | Goal weight `w_goal` |
| --- | --- |
| City attack, land, naval or combined | `weight.occupation` (1 at neutral OCCUPATION). |
| City defense, rapid response | `weight.holdCity` (1 at neutral HOLD_CITY). |
| Naval superiority | `weight.attrition` (1 at neutral ATTRITION). |
| Pillage enemy | `FlavorWeight(1, 1, gold flavor, false)`, which is 1 at neutral FLAVOR_GOLD and rises to 2 at 100. |
| Carrier group | 2. |
| Any other operation | 0, so no March offer. |

At setup, the carrier group chooses the deployment zone closest to home by city path length, with the closest friendly coastal city to that zone as muster. When peacetime has no deployment zone, it uses the carrier's position instead, taking nearby water when the carrier is in port and a suitable water plot is available. Once the fleet is moving, retargeting also measures from the carrier's position. March still uses the whole formation for movement and scoring.

The March reprices the target zone's theater with the whole formation. `OperationTargetZoneCity` finds the city in the operation target's zone. The local set and enemy strength are read at that city, with members not already in the local set added to local strength. A city of ours uses its own strength and the enemy strength against it. The operation enemy also counts as hostile at its own city during peacetime staging.

The result is stored twice:

| Value | Use |
| --- | --- |
| `fUnassistedTheater` | The theater without the army. Recorded for comparison and logs. |
| `fTheater` | The theater with the army. This is the `θ` in the priority. |

A March therefore gains from reinforcements twice: the same formation produces progress, and its strength can raise the target's theater.

## Priority

`priority = θ × R × w_goal × g`

| Part | Reads as |
| --- | --- |
| `θ` | The target zone's theater with the full army. |
| `R` | Ready-unit allowance, set by `march.readyUnits` (2). |
| `w_goal` | The operation's goal weight from the table above. |
| `g` | Estimated progress with the movement the army has left. |

For example, theater 0.5, readiness gain 1/6, goal weight 1 and ready-unit allowance 2 give priority 1/6. Risk enters Gather's tactical scoring and the danger check on fallback moves.

## Offer, readiness and execution

A combat army supplies one battlefield with center `OPERATIONAL_CENTER_ARMY`. Its only supported slot is the Reinforce slot, and its command kind is `OPERATIONAL_KIND_ARMY_MARCH`. It has no Fight or Withdraw slot. The offer follows the [offer states](overview.md#offer-states).

`EstimateArmyMarch` requires the prepared order, a live operation and army, a matching stage, target, muster and goal, the row's waypoint, at least one member that can act, a positive goal weight, and a positive readiness gain. Army rows are estimated after the city and unit battlefields, so the March reads their live theaters.

`EstimateArmyMarch` collects the members who can act while computing readiness gain. `CheckArmyMarch` validates the order against the live board. Execution uses the estimated roster and filters out members who can no longer act.

| Result | Condition |
| --- | --- |
| Target gone | The prepared order is missing. The offer drops. |
| No reachable | The operation, army or waypoint no longer matches. |
| Passed | The order still matches. |

A March has no failure counter. A `No reachable` check makes the offer inactive, and a later estimate can return it to ready when the board changes. A failed resolve or order rebuild refuses the command.

`ExecuteMarch` first validates the order again. An operation that has aborted or whose `ShouldAbort` check is true is removed without a rebuild. If its stage, target, muster or goal changed, it tries `UpdatePreparedWaypoint`: when the rebuild succeeds, the command declines and the offer stays inactive until the next estimate; a rebuild that finds no path aborts the operation, as does a dangerous waypoint while the army is moving to its destination, and the operation is then removed. Removal releases the army, reports the result and kills the operation.

March uses Gather to find a plan:

1. Admit the checked selection. The native default keeps it; an empty provider subset refuses the command.
2. Move a spotter, excluding held garrisons.
3. Run the `Gather` search around the waypoint with the operation's enemy as counterpart and aggression capped at Low. Native movement rules govern legal destinations.
4. For members the search leaves far away, find an approach and check danger at the first-turn stop.
5. Record the moved units and the yield plot.

Naval and combined armies whose members are not all ocean-going avoid ocean. Gather and fallback moves can take detours without a distance veto.

**Yield.** March watches for new threats during spotting and after each action. A new enemy that can attack a member, a defender blocking the approach, or a city that can range strike a member can send control back to the queue. A yield spends its command slot. `ObserveMarchContacts` remembers contacts already seen so the same enemy does not yield the March twice.

When Gather yields to a new contact, moves and attacks already made stand. An earlier hold still clears the unit's mission queue, but Gather does not mark it processed. A unit with movement left can join the new fight. If the formation instead refuses a destination, Gather commits the earlier finishes.

The March command issues no safety move of its own. `FinishPreparedArmies` runs the army safety pass after all commands, then the native move finish and stage transition. If a held member is still unprocessed and in danger after a yield, the safety pass can move it to a safer plot. See [operation stages](../operations/stages.md#standard-military-operations).

## Fighting and withdrawing with armies

Prepared army members can join a Fight or Withdraw before their own March runs.

**Fight borrows members.** `UpdateFightArmies` links a prepared army to a battlefield if the battle serves the operation's objective or the enemy threatens the army. Threats to members in friendly cities and members that have spent their moves can count for this link. `FindFightRecruits` offers only members who can still act alongside the ordinary tactical roster.

**Withdraw recruits individual members.** For example, if a knight threatens one swordsman, that swordsman can join the [Withdraw](withdrawal.md#recruits). The rest of the army stays with its own orders. The recruit follows the ordinary retreat rules and keeps its army assignment. Gather can move it later only if it still has movement and is unprocessed.

## Shared target discovery

With March enabled, the loop discovers targets for every command, not only at the opening. `BuildBattlefields` still reads the tactical target snapshot. It then calls `SnapshotEnemies` and `DiscoverEnemyBattlefields` to add visible hostile combat units that are not invisible and visible enemy cities of players at war. Each unit or city is classified once, in map order, and duplicate owner and ID pairs are skipped.

After a command, `RefreshAfterCommand` rebuilds threats, syncs the army rows to their prepared waypoints, snapshots the board and diffs it. It also calls `RefreshPreparedArmies`, which drops rows whose operation is gone, removes aborted rows and armies that are gone or mismatched, and rebuilds changed orders or removes them when the rebuild fails. It discovers new enemies when the set of visible enemy units or cities changes. A target found mid-turn gets a new battlefield without reusing an existing row identity. Army rows themselves are fixed before the loop and never added mid-turn.
