# Unit AI: Military Tactics

**Military tactics** turns the visible map into this turn's military missions. Non-barbarian AI players use the [operational loop](../commands/overview.md) by default to schedule fights and positioning across battlefields. The work draws on **independent units** (movable, unprocessed combat-capable units with no Army ID), and eligible units left over pass to Homeland AI.

For persistent state, see [campaign targets and muster](../operations/campaign.md), [army membership](../operations/organization.md), and [operation stages](../operations/stages.md). [Operation lifecycle](../operations/lifecycle.md) owns shared claims and the Tactical-to-Homeland handoff; [shared concepts](../concepts.md#dominance-zones) defines dominance zones.

The relevant code is in `civ5-dll/CvGameCoreDLL_Expansion2`, primarily `CvTacticalAI.cpp`, `CvTacticalAnalysisMap.cpp`, `CvAIOperation.cpp`, `CvHomelandAI.cpp`, and `CvUnit.cpp`. Start at the [unit AI overview](../overview.md) for the surrounding systems.

| Guide | Responsibility |
| --- | --- |
| [Targets and postures](targets-and-postures.md) | Target collection, local combat policy, and zone order. |
| [Movement](movement.md) | Operation army movement, tactical reinforcement, and withdrawal. |
| [Engagements](engagements.md) | When combat searches run, who joins, and garrison and opportunity searches. |
| [Air operations](air.md) | Aircraft ownership, conventional strikes, interception, patrol, and rebasing. |
| [Operational loop](../commands/overview.md) | The default command queue for fights, reinforcement, withdrawal and Army March. |
| [Simulation](../simulation/overview.md) | Coordinated plans, scoring, acceptance, and replay. |
| [Pathfinding](../pathfinding.md) | Reachable plots, movement policy, and danger costs. |

## Tactical turn order

`CvTacticalAI::Update` prepares the turn; `ProcessDominanceZones` dispatches the passes below. Earlier passes claim units before later ones.

```mermaid
sequenceDiagram
    participant T as Tactical AI
    participant H as Homeland AI
    T->>T: Refresh visibility, focus areas, targets, then recruit
    alt Barbarian
        T->>T: One global target list and priority ladder
    else Operational loop on (default)
        T->>T: Global high: heal, prepare or move armies, garrisons
        T->>T: Emergency purchases in every zone
        T->>T: Run battlefield commands, then hold deferred garrisons
        T->>T: Global middle, then global low priorities
    else Operational loop off
        T->>T: Global high: heal, move armies, garrisons
        T->>T: Each zone: emergency purchase, then posture work
        T->>T: Hold deferred garrisons, then reinforce zones
        T->>T: Global middle, then global low priorities
    end
    T->>T: Review unassigned units and make final safety moves
    Note over H: Rebuild eligible-unit list<br/>after Tactical AI
```

With the loop off, Hedgehog also reinforces during its posture work. See [zone reinforcement](movement.md#tactical-reinforcement).

## Independent units and priorities

Routine Tactical recruitment accepts movable, unprocessed combat, ranged, air, and combat-support units. Land and sea recruits need no Army ID; aircraft are recruited without that check only when `ShouldRebase` is false. It excludes delayed-death units, explorers, carrier-role ships, and nuclear-role units; Great Person combat-support units qualify only on field command. Tactical AI does not process human units; Homeland AI handles automated human units.

| Priority | Main work |
| --- | --- |
| Global high | Heal frontline units, prepare or move operation armies, then handle [garrisons](engagements.md#garrisons) in threatened cities. |
| Combat and positioning | Buy emergency units by zone, then run the [battlefield queue](../commands/overview.md#command-loop) and hold deferred garrisons. With the loop off, each zone runs its posture work after purchases, and [zone reinforcement](movement.md#tactical-reinforcement) follows deferred garrisons. |
| Global middle | Air patrol, goody huts, civilian attacks, bastions, safety, healing, pillage, trade plunder, and blockade. The loop handles camps when it is on; otherwise this pass handles them. |
| Global low | Guard improvements, escort embarked units, and move exposed units that cannot defend themselves, such as civilians, to safety. |
| Review | Final safety move; an unhurt unit moved to safety may also upgrade there when supply allows. Every city that has not fired yet shoots at a target it picks itself. Then eligible units pass to Homeland AI. |

By default, combat searches plan [aircraft actions](../simulation/air.md) alongside ground and naval moves and score positions that can intercept or guard [trade routes](../simulation/scoring.md#trade-routes). Both options apply with either scheduler.

## Barbarian priorities

Barbarians skip dominance zones and process one global target list through this priority ladder.

| Priority | Work |
| --- | --- |
| 1 | Camp defense: garrison and hold every camp. |
| 2 | Theft from an adjacent city, or takeover of a weakened city-state. |
| 3 | Unit attacks through the tactical simulation at braveheart aggression, then vulnerable-city capture. |
| 4 | Civilian attacks. |
| 5 | Immediate pillage: improved resources first, then other improvements. |
| 6 | Trade-route plunder, land then sea. |
| 7 | Roaming toward the best target in range. |
| 8 | Safety: a barbarian that reaches this pass did not attack, so it flees. |

A camp defender stays assigned. Ranged defenders fire from camp; melee defenders act only when they can return in the same turn. An empty camp recalls the nearest available land unit within five turns. Roaming range follows the game handicap's land and sea target ranges. Land units can enter an undefended civilian or improvement to pillage but do not linger beside combat targets; sea units do not pillage. Captured civilians return toward a camp.

## Specialized execution

| Move | Trigger and selection | Search |
| --- | --- | --- |
| **Amphibious landing** | After any city-assault attempt with embarked combat units within 4 plots, captured or not, `ExecuteLandingOperation` assigns nearby embarked units to reachable coastal plots. It favors survival, target proximity, ranged hills, legal landmass access, positive attacks, and clustered landings. | Greedy assignment |
| **Paradrop** | Immediate pillage tries in-range paratroopers before ground units against enemy citadels and improved resources. No other pass plans a drop. | Outside tactical simulation |
| **Support move** | After a combat plan succeeds, Great Generals, Great Admirals, and siege towers can move before attacks to supply their aura. | Separate [support-placement search](../simulation/overview.md#support-placement) |

## Implementation trace

Operation `DoTurn` records progress and stage transitions through `Move` and `FinishTurn`; for [Army March](../commands/march.md), the loop calls `PrepareMove`, `FinishMove` and `FinishTurn` itself. Assignment helpers issue missions, and `CvHomelandAI` claims eligible leftovers. For cross-system logs, see [operation diagnostics](../operations/lifecycle.md#diagnostics).
