# Unit AI: Pathfinding

The shared pathfinder supplies routes and reachable plots to unit movement, danger evaluation, and [tactical simulation](simulation/overview.md). Its implementation is in `civ5-dll/CvGameCoreDLL_Expansion2/CvAStar.cpp`, with movement flags in `CvUnit.h` and node ordering in `CvAStarNode.h`. See the [unit AI overview](overview.md) for the surrounding systems.

## Pathfinding policy

The pathfinder in `CvAStar.cpp` serves combat search and other AI movement. Callers supply a path type, turn and movement limits, optional zone-of-control exceptions, and movement flags from `CvUnit.h`. These inputs define which routes and stopping plots are allowed and how risk affects their cost.

| Policy | Effect |
| --- | --- |
| Abort in danger | Rejects unsafe near-term stops and increases combat danger costs. Civilians use stricter limits. A move under way is also cancelled before it steps onto a dangerous turn end short of the destination. |
| Stop for a new enemy | Interrupts movement when an additional enemy becomes visible, allowing re-planning. |
| Safe embarkation | Rejects ending a turn embarked on a plot with any danger. |
| Ignore danger | Removes danger costs. Danger evaluation needs this for its own searches, and tactical simulation uses it when collecting candidate moves, which it scores for danger separately. |
| Approximate target | Accepts a plot near the target, optionally only in the unit's native domain. |
| Avoid enemy territory | Refuses plots owned by players at war with the unit's owner. The flag is dropped for the whole search when the unit already stands in such a plot. |
| Maximize exploration | Prefers steps that reveal unseen plots. |
| Assume the map is revealed | Lets the AI recognize dead ends in unexplored terrain. |
| Selective zone-of-control exception | Applies a tactical plan's changes. Plots it has emptied, by a planned kill or a [certain withdrawal](simulation/scoring.md#defender-withdrawal), hold no enemy and exert no control. The plot it predicts a defender retreats to counts as enemy-held: it blocks movement, exerts control, and only a melee attack can end there. |
| Hypothetical reachability | Can ignore control, enemies, or stacking to answer questions such as where an enemy could reach. |

Other flags cover no embarkation, no ocean, worker visibility, escorted-civilian stacking, and canal planning.

The open list orders nodes by total cost, then heuristic cost. `PrNodeIsBetter` in `CvAStarNode.h` breaks remaining ties by ascending Y, ascending X, then normal nodes before stop nodes at the same plot. Equal-cost choices are therefore reproducible across heap implementations.

### Reachable plots

A **reachable-plots query** runs pathfinding without a destination. It returns each plot where a move may finish within the caller's turn and remaining-movement limits, subject to the supplied policy. For a ready melee unit these include attack targets. Plots a unit can only pass through are left out. Combat search uses these plots as movement candidates; danger evaluation and army contact checks use the same mechanism with their own policies.

Tactical scoring also needs the number of steps from each plot to the target. `UpdatePlotDistanceToTarget` calls `FillSimplePlotDistances` to write land and sea distances directly into separate columns of the same table. The search visits plots in breadth-first order because each step has the same cost and eligibility depends only on the plot.

Move scoring needs exact distances across the whole reachable area. After a successful combat simulation, `PositionUnitsAroundTarget` rebuilds the table on the updated map only through step four, the limit for shuffling remaining units. Individual unit movement still uses the general pathfinder.

### Danger in path cost

For AI units, end-of-turn path cost penalizes risky water, foreign or unowned territory, poor terrain, and unknown plots. Its main cost is projected danger relative to current health. High-danger stops in the near future cost more; later stops matter less because they will be re-planned. Civilians, embarked units and explorers receive stronger penalties, and abort-in-danger rejects their stops at lower danger than it does for combat units. The requested destination adds none of these costs, although abort-in-danger and safe embarkation can still reject it.

### Recursion boundary

A **hostile-reach query** estimates enemy movement with the ignore-danger policy, breaking the recursion between danger evaluation, pathfinding, and tactical simulation:

```mermaid
sequenceDiagram
    participant P as Ordinary pathfinding
    participant D as Danger evaluation
    participant H as Hostile-reach pathfinding
    P->>D: Refresh danger
    D->>H: Query hostile reach
    H->>H: Search with ignore-danger policy
    Note over H: No danger refresh,<br/>so the chain stops
    H-->>D: Reach estimate
    D-->>P: Plot danger
    P->>P: Search with danger costs
```

Within one search, each plot's end-turn danger is computed once and reused across routes.
