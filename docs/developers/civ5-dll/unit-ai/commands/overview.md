# Unit AI: Commands

The **operational loop** is the default [tactical scheduler](../tactics/overview.md) for non-barbarian AI players while the Vox Deorum Tactical Search game option is ticked. It coordinates combat, reinforcement, withdrawal and combat army movement across the map, so higher-priority battlefields recruit shared units first. [Army March](march.md) advances prepared land, naval and combined combat armies. Its `VOX_TACTICAL_OPERATIONAL_LOOP` row in `NewCustomModOptions.xml` defaults to 0. Set the row to 1 to keep the loop with the game option unticked, in which case posture and the command offset still choose each fight's aggression while the combat flavors stay out of scoring; with both off, zone-by-zone scheduling returns.

```mermaid
flowchart TD
    B["Build battlefields<br/>enemy targets, camps, our cities and armies"] --> E["Estimate<br/>Fight, Reinforce, Withdraw and Army March offers"]
    E --> S["Select highest ready priority"]
    S --> C{"Readiness passes?"}
    C -->|No| S
    C -->|Yes| X["Execute one command"]
    X --> R["Refresh threats<br/>retire overlap, re-estimate"]
    R --> S
    S -->|No ready offer or command cap| F["Finish"]
```

The loop uses these terms:

| Term | Meaning |
| --- | --- |
| **Battlefield** | A queue row centered on an enemy unit, a city, a known camp without a visible guard, or a prepared combat army. |
| **Offer** | A proposed action with a queue state and an **estimate**, its queue priority. |
| **Readiness check** | Confirms suitable recruits, damage or reach before issuing orders. |
| **Command** | One passing offer's execution. An executed offer closes even when it finds no action; a yielded Army March stays ready. A reduced check leaves its offer open at the lower priority. |
| **Engagement** | Tactical search and execution, including retries. A fight can end after city fire, and Reinforce, Withdraw or Army March can also move units along paths. |
| Our, native, HP | The acting player; existing Vox Populi behavior; hit points. |

A battlefield's offers come in four kinds:

| Offer kind | What it does |
| --- | --- |
| **Fight** | Attacks an enemy, defends our city or claims a camp this turn. |
| **Reinforce** | Moves units toward the battlefield center. |
| **Withdraw** | Pulls units toward a friendly city. |
| **Army March** | Advances a prepared army. |

This page is for a developer auditing the loop. Read the command loop first, then follow the guide you need:

| Guide | Question it answers |
| --- | --- |
| [Value and priorities](value.md) | What does each formula mean, what are its units and bounds, and how large are its terms? |
| [Recruitment](recruitment.md) | Which units count as local or incoming, how is strength measured, and who gets selected? |
| [Reinforcement priorities](reinforcement.md) | How much does bringing the selected units add, and how does travel reduce that benefit? |
| [Withdrawal priorities](withdrawal.md) | When is pulling local units back worth more than fighting, and where do they go? |
| [Army March](march.md) | How does a combat army move, when does it advance or hold, and when does it yield? |
| [Readiness and execution](execution.md) | Can the offer run, what orders does it issue, and how are search preferences chosen? |
| [Settings and reference](reference.md) | Where are the defaults, records, source files and copies of native functions? |

The implementation is primarily in `civ5-dll/CvGameCoreDLL_Expansion2/VoxTactical/CvTacticalOperationalLoop.h` and `.cpp`, with shared scoring in `CvTacticalOperationalValue` and weight settings in `CvTacticalOperationalWeights`.

## Shared callbacks

The simulator can plug in an **operational provider** through host callbacks. `CvTacticalOperationalLoop` times and runs those calls, and each request carries a decision identity and a state revision.

| Decision | When | DLL's native choice |
| --- | --- | --- |
| Command choice | Before each readiness check, including after a failed check | Highest ready priority, with the [queue tie breaks](#command-loop). |
| Participant admission | After readiness, before recruits act | The checked participants for the command, including the single recruit for a camp claim. A provider can retain the selection or request a candidate subset. See [admission and refusal](execution.md#participant-admission). |
| Search flavors | After spotting and any separate air passes, using the final geometry | Geographic flavor blend plus the [command offset](execution.md#command-offset). See [search preferences](execution.md#geographic-blend). |

The supplied simulator adapter builds a separate menu of Fight, Reinforce and Army March choices (no Withdraw) from the acting player's permitted knowledge:

- It maps selected objectives to live battlefields.
- It walks ranked replies through the readiness checks, stopping at the first pass.
- Missing mappings and failed checks return as execution feedback.
- A Fight or Reinforce choice whose check does not pass, reduced included, leaves the menu until a command executes, and for the rest of the pass after `readiness.maxFailures` (3) such checks.
- Native decoding keeps the queue above, including when the supplied reply delegates to native.

## Turn integration

The loop's copy of `ProcessDominanceZones` keeps the surrounding native passes in order:

| Step | Pass | What happens |
| --- | --- | --- |
| 1 | Global high priority | Heal units, handle operation armies and tend [existing garrisons](../tactics/engagements.md#garrisons) without recruiting replacements or filling empty cities. When `march.enabled` is nonzero, `PlotOperationalArmyMoves` prepares land, naval and combined combat armies for the loop. Other operations move natively. |
| 2 | Emergency purchases | Every zone. |
| 3 | Command loop | `RunCommandLoop` runs fights, Reinforce, Withdraw and Army March. When the loop ends, `FinishPreparedArmies` runs the safety move and native finish of every army it prepared. |
| 4 | Later passes | Deferred garrison holds, global middle and low priority passes, then the review of unassigned units. |

Battlefield reinforcement replaces the zone reinforcement pass, and the loop also changes the native work around it:

| Native pass | Loop behavior |
| --- | --- |
| Zone reinforcement | Replaced by battlefield reinforcement. |
| Per-zone target extraction | Skipped. |
| Zone posture routines | Replaced. |
| Native camp pass | Replaced. |
| Global passes for ruins, civilians, improvements and other targets | Unchanged. |
| Units left unprocessed | Can pass to Homeland AI. |
| Barbarians | Keep native scheduling. |

With `march.enabled` at 0, no army is prepared, every operation keeps its native movement, and no army battlefields exist. The loop adds no enemy battlefield mid-turn, and recruitment uses the opening tactical snapshot. See [Army March](march.md#enablement-and-turn-integration).

## Command loop

`RunCommandLoop` owns the turn's action queue. It builds the initial estimates, executes one ready offer at a time, and uses each command's result to update the remaining work:

| Stage | Rule |
| --- | --- |
| Build inputs | Resolve settings, **mapped flavors** (player preferences on military scales), **weights** (relative importance of benefits) and **reference scales** (normalization values). |
| Build board | Build battlefields and threat maps. Threat maps attribute damage to enemy units and cities. |
| Estimate | A [battlefield estimate](recruitment.md#battlefield-estimate) shares the local scan and theater across open offers. Fight uses this turn's [realized stake](value.md#fight-priority); Reinforce also counts a share of potential stake. Closed cities still refresh theater. |
| Classify | A positive estimate becomes ready and a nonpositive one inactive. A waiting fight instead stays waiting until a helpful change comes with a positive estimate. An invalid target drops every open offer at that battlefield. |
| Select | Highest ready estimate first, using the tie breaks below. |
| Check | Check only the selected offer, using the per-offer rules below. |
| Record and retire | Close the offer after execution even when it ended before search or found no action; a yielded Army March stays ready. An explicit refusal consumes the slot without retiring other offers. A reduced check leaves the offer open. Rebuild threats, then apply the [overlap rules](#overlapping-offers). |
| Refresh | Compare the board before and after the command, add newly captured own-city battlefields, re-estimate open offers and apply the [wake rule](#wake-rule). Resume selection. |

**Tie breaks.**

| Tie | Rule |
| --- | --- |
| Offer kind | Own-city Fight, enemy-city Fight, unit and camp Fight, Reinforce, Withdraw, then Army March. |
| Same kind | Lower plot index, then build order. |
| Equal Army March estimates | Build order directly. |
| Stop | No ready offer, or the command cap. |

**Checks by offer.**

| Check result | What happens |
| --- | --- |
| Fight failed | Leaves the fight waiting, or skipped at `readiness.maxFailures` (3). |
| Fight passed | The command record keeps the selection estimate. |
| Reinforce failed | Leaves the offer inactive when the target is gone, no recruit passes the reach check, or the selected group falls short of the required strength at a target other than one of our cities. |
| Reinforce passed | The command record holds the checked estimate. |
| Withdraw failed | Leaves the offer inactive, or skipped at the failure limit, when it cannot find a group with positive priority. |
| Withdraw passed | The command re-prices the admitted group. |
| Army March failed | A missing prepared order drops the offer; a stale order makes it inactive. |
| Army March passed | The command record holds the checked estimate. |
| Empty camp claim failed | A claim in either slot turns inactive, or both camp offers drop when the camp is gone. No failure is counted. |
| Reduced | The offer returns to the queue at its lower priority and the check counts no failure. A positive estimate competes again; otherwise the offer turns inactive. |

**Command accounting.**

| Rule | Detail |
| --- | --- |
| Command cap | `iMaxCommands` (256) counts every command, including refused ones. |
| Failed readiness check | Consumes no command slot. |
| Search retry | Belongs to the same command. |
| Army March check | Counts no readiness failure: it passes, turns inactive or drops. |
| Yield | Spends a command slot and leaves the offer ready for the next estimate. |
| Re-estimation | Every open offer is re-estimated after every command, including distant offers, without native recruitment, path or readiness checks. |
| Open Reinforce or Withdraw | While it stays open after a fight closes, the loop still refreshes its battlefield's realized and potential stake. |

The loop separates facts fixed for the turn from values refreshed after commands:

| Fixed for the turn | Refreshed after each command |
| --- | --- |
| Weights and reference scales | Realized stake, potential stake and open-offer priorities |
| City battlefields' theater importance and every battlefield's ground term | Theater contest, threat maps and reinforcement selections |
| Original enemy battlefields and their zone and near-city flags | Surviving unit targets' plots and newly captured own-city battlefields |
| Prepared armies, their operation and army IDs, and their stable row order | Army waypoints and zones, March priorities, and targets discovered after the command |
| Readiness failure limit | Reinforcement check flags are cleared so reach can be checked again |

### Offer states

Offers share these closing states:

| State | Applies to | Enters when | Leaves when |
| --- | --- | --- | --- |
| Executed | All | It runs as a command without provider refusal: a Withdraw even when no unit moved, and an Army March without a yield. | The turn ends. |
| Refused | Fight, Reinforce, Withdraw | A provider chooses an empty subset from nonempty eligibility. The slot is consumed and no other offer is retired. | The turn ends. |
| Refused | Army March | The provider chooses an empty subset, or at execution the prepared order cannot be resolved, the operation has aborted or should abort, or a changed order cannot be rebuilt. | The turn ends. |
| Dropped | Fight, Reinforce, Withdraw | `EstimateBattlefield` returns false during re-estimation: the target is missing or invalid, for example the unit is gone, the city changed owner, or the camp is cleared, gains an owner or a visible guard, or is no longer a known unowned camp. An empty camp claim's check also drops both offers when it finds the camp gone. | The turn ends. |
| Dropped | Army March | `ResolveArmyMarch` or `SyncArmyBattlefields` finds no prepared row for the battlefield. | The turn ends. |
| Skipped | Fight, Withdraw | Failures reach `readiness.maxFailures` (3). | The turn ends. |

A fight offer also uses these states:

| State | Enters when | Leaves when |
| --- | --- | --- |
| Ready | An opening or later estimate is positive, with any waiting requirement satisfied. | It reaches the top and is checked. |
| Inactive | The estimate is nonpositive and the fight is not waiting. | A later estimate is positive. |
| Waiting | A failed readiness check leaves failures below `readiness.maxFailures` (3). | A helpful command change wakes it and its new estimate is positive, or re-estimation drops its target. |
| Retired | An executed unit fight covers it under the overlap rule, or its battlefield's Withdraw moved or lost a unit. | The turn ends. |

A Reinforce offer also uses these states:

| State | Enters when | Leaves when |
| --- | --- | --- |
| Ready | An opening, later or reduced check estimate is positive. | It reaches the top and is checked: executes, is refused, turns inactive, or returns ready at a reduced estimate. |
| Inactive | Its estimate is nonpositive, or a failed check leaves it inactive: no selected unit, a group below the required strength at a target other than ours, or a reduced estimate of 0. | A later estimate is positive. |
| Retired | Another battlefield's executed Reinforce moved a unit and counted this battlefield's target in its enemy strength `T`, or this battlefield's Withdraw moved or lost a unit. | The turn ends. |

A Withdraw offer also uses these states:

| State | Enters when | Leaves when |
| --- | --- | --- |
| Ready | An opening, later or reduced estimate is positive, which requires an endangered recruit. | It reaches the top and is checked: executes, is refused, turns inactive, or returns ready at a reduced estimate. |
| Inactive | The estimate is nonpositive, including when no recruit is endangered, `withdraw.enabled` is 0, or the battlefield is our city. A failed check below the limit also makes it inactive. | A later estimate is positive. |
| Retired | An executed Reinforce that moved a unit at the same battlefield while this battlefield's Withdraw is open, unless the battlefield is our city or `withdraw.enabled` is 0. | The turn ends. |

Withdraw exists only on enemy unit and enemy city rows when `withdraw.enabled` is nonzero; the other gates are in [Withdraw priorities](withdrawal.md#withdraw-priority). Camps and our cities keep the slot inactive, and records keep a stable slot address for each row.

An Army March uses the Reinforce slot and counts no failures. Its other states are:

| State | Enters when | Leaves when |
| --- | --- | --- |
| Ready | An opening or later estimate is positive, which requires a member that can act. | It reaches the top and is checked: executes, is refused, turns inactive, drops or yields. |
| Inactive | Its estimate is nonpositive, a check finds a stale order, or execution finds a changed order and rebuilds it. | A later estimate is positive. |
| Yielded | A new contact stops the move. | It returns to ready, and the command slot is spent. |

**Waiting and failures.**

| Rule | Detail |
| --- | --- |
| Waiting fight | Keeps its refreshed estimate and cumulative failure count. |
| Waking a fight | Preserves the count and applies no priority discount. |
| Readiness and priority | Readiness decides whether the fight can execute; the current estimate decides its priority. |
| Non-waiting offers | Reinforce, Withdraw and Army March never wait, so none is woken. |
| Failure counts | Reinforce, Army March and empty camp claims count none. A Withdraw adds one per failed check and is skipped at the failure limit. |
| Target gone | When re-estimation finds the target gone or invalid, `EstimateBattlefield` returns false and every open offer at that battlefield drops together. |

## Battlefields

`FindTacticalTargets` prepares the target snapshot for the loop:

- It scores the native targets and merges the naval list.
- With the loop enabled, it copies enemy units, enemy cities and known camps into `m_OperationalTargets` before native target suppression.
- Native consumers read the filtered list, and `CleanUp` clears the snapshot.

`BuildBattlefields` reads the snapshot after the high-priority pass and emergency purchases, then applies these rules:

| Rule | Detail |
| --- | --- |
| Rows | Each surviving hostile combat unit or enemy city supplies one battlefield. |
| Defender, March off | A unit target uses the plot's best defender, following native selection. |
| Defender, March on | The opening defender is kept and must still be on the plot and able to defend. |
| Duplicates | Duplicate owner and unit IDs and duplicate city plots are removed. |
| Captured city | A city we captured earlier in the turn gets no enemy battlefield. |
| Hostility | `GroundSide` determines it, including barbarians and players at war with us. |

`AddOwnCityBattlefield` adds the own-city rows:

| Rule | Detail |
| --- | --- |
| Count | One per city of ours, including safe cities whose offers can become inactive at the first estimate. |
| Zone | The city plot's land zone. If that is unknown, the city's water zone, identified by the negative city ID. |
| Refresh | Zone data is read without refreshing, because the zone map cannot be rebuilt mid-turn. |

With March on, target discovery adds more rows:

| Step | Rule |
| --- | --- |
| Discovery | `SnapshotEnemies` and `DiscoverEnemyBattlefields` add visible hostile combat units and visible enemy cities of players at war that the tactical snapshot did not supply. Each target is classified once in map order, and duplicate owner and ID pairs are skipped. |
| Army rows | `SyncArmyBattlefields` adds one row per prepared army, with center `OPERATIONAL_CENTER_ARMY`. |
| Army row identity | The row's plot and zone come from the prepared waypoint, and its operation and army IDs identify the order it scores. |

The loop keeps these slot rules:

- Fight, Reinforce and Withdraw offers keep separate states.
- An army row supports only the Reinforce slot, which carries its Army March and uses the row's army ID as its target.
- Executing any offer refreshes the other open offers' estimates with the rest of the queue.

The battlefield stores its build-order ID, center type, target owner, target ID (unit, city or army), plot index and zone ID. It also records these facts:

**Theater importance by battlefield.**

| Battlefield | Theater importance |
| --- | --- |
| Enemy city | Fixed for the turn: city value / `Z_C` (city scale), capped at 1. |
| Our city | Fixed for the turn: city value / `Z_C` (city scale), capped at 1. |
| Enemy unit or camp | None stored. It reads the theater of its zone city's plot, so the link survives a capture. A cityless zone uses the theater floor. |
| Army March | The operation target zone's city, which can be ours or an enemy's. |

The [theater multiplier](value.md#theater-multiplier) `θ` combines importance with contest, which is refreshed after every command.

**Other battlefield facts.**

| Fact | Rule |
| --- | --- |
| `ΔG(t)` (ground recovered by removing target unit `t`) | Local ground score with the target present minus the score with it removed, in plot weight. |
| Near our city | Native `GetCityDistanceInPlots` is below 4 at build time, so a major civilization is within 3 plots of our nearest city. Minors use half the plot distance to their capital, rounded down, so their exemption reaches 7 plots. |
| Army waypoint | The prepared order's `ComputeTargetPlotForThisTurn`: a step toward the muster plot while the army is Recruiting or Gathering, and toward the army goal while it is Moving to Target. Other stages give no waypoint. The row reads its zone from that plot, and the March positions its units around it. |

**Fixed and discovered rows.**

| Setting | Rule |
| --- | --- |
| March off | Every enemy battlefield is fixed for the turn. A newly revealed enemy can enter danger calculations, city strength and search geometry immediately, and receives an independent battlefield in the next turn's snapshot. |
| March on | `DiscoverEnemyBattlefields` can add a visible enemy after a command when enemy observations changed. The new row keeps its own identity and fixed facts, and existing rows keep theirs. |
| Army rows | Fixed before the loop. `SyncArmyBattlefields` updates the waypoint of an open March, or drops it when the prepared army is gone. |

**Re-estimation.**

| Rule | Detail |
| --- | --- |
| Surviving unit | Follows the unit while its original zone, ground term and near-city flag stay fixed. |
| Target gone or invalid | Drops every open offer on that row when `EstimateBattlefield` returns false: the unit is gone, the city changed owner, or the camp is cleared, gains an owner or a visible guard, or is no longer a known unowned camp. |
| Order | Cities first, then units and camps, then armies. |
| Closed city | Still refreshes the theater that units and camps in its zone inherit. |

A city we capture during the turn becomes an own-city battlefield when the command that took it ends.

- It uses the city's current value and zone.
- The turn's weights, scales and other battlefields stay as they were.
- The captured city's enemy-city offer drops under the re-estimation rule above.

### Barbarian camps

`BuildBattlefields` classifies each known camp once, when the queue opens:

- A camp with zero value gets no plot row or camp bonus.
- A visible guard uses its ordinary unit row with a [camp bonus](value.md#camp-value).
- If the guard leaves or dies, the loop can offer a claim next turn.

| Opening view | Rule | Detail |
| --- | --- | --- |
| In fog | Offer | A plot row that can offer only [Reinforce](reinforcement.md#reinforce-priority). |
| In fog | Recruits | They face at least a typical unit's strength and march to safe stops short of the camp without a combat search. |
| In fog | Drops | The plot gains an owner, or the camp is revealed gone. |
| Seen empty | Claimant | Finds one claimant when the queue opens and checks again if the claimant moves, dies or is spent, or when the offer reaches readiness. |
| Seen empty | No claimant | If a search finds no claimant, the claim stays inactive in the native queue for the rest of the turn. |
| Seen empty | Arrival | An arrival this turn offers Fight; a later arrival offers Reinforce. |
| Seen empty | Execution | The claimant issues one move toward the camp; the reward is earned on entry. |
| Seen empty | Drops | The camp is cleared, the plot gains an owner, or a guard becomes visible. |

Camp rows keep their opening role through the turn:

- They have no Withdraw.
- An empty camp claim uses only the command's plot and unit records.
- A ranged attack can kill a guard without entering the camp; the loop does not add a claim that turn.

## Overlapping offers

A search centered on one enemy can attack surrounding enemies. Once an enemy-unit command's search has at least one candidate, `RetiresFight` retires open enemy-unit fights within 2 plots of its target in compatible zones.

| Rule | Detail |
| --- | --- |
| Compatible zones | Same-domain zones overlap, including different zones of one domain. Positive land zones and negative water zones never overlap. |
| Trigger | The command ran its search with at least one candidate. |
| Retirement reach | 2 plots from the command's target. |

These offers are exempt:

- A fight whose target has positive threat damage against our units. The Fight threat layout counts enrolled army members, including those in friendly cities. The fight can recruit endangered units that can still act. Spent units still sustain this exemption.
- A fight that borrows members of a prepared army, meaning its `fightArmies` set is not empty.
- A fight marked near our city at build time, using the [native city-distance rule](#battlefields).
- Every enemy-city and own-city fight. These commands also retire no unit fights.

**Retirement timing.**

| Rule | Detail |
| --- | --- |
| Threat rebuild | After execution and before the overlap pass, so a unit moved into danger by the command can protect its attacker's offer. |
| Withdraw peer closure | Immediately after the command, before the threat rebuild. It reads only whether a selected unit moved or died. |
| Offers that can retire | Ready, inactive and waiting offers. Executed, refused, retired, skipped and dropped offers are closed. |
| Fight trigger | Only after a search with a nonempty group, whether or not the search found or completed a plan. |
| Reinforce trigger | On movement. |
| Withdraw trigger | Closes its own peers on movement. |
| No retirement | A command that ends before search retires no fights. This can happen after city fire, a failed spotter move, or a kill by the separate air passes when air search is off. |

**Reinforce retirement.**

| Rule | Detail |
| --- | --- |
| Counted enemies | From the executed offer's last estimate. |
| Trigger | A selected unit changed plot or died. |
| Retires | Ready or inactive Reinforce offers for the enemy targets it counted. |
| Exempt | Our cities, camps and army rows. |
| Empty camp claim | A single-unit claim retires no other offers. |

**Withdraw closure.** A moving Withdraw retires its battlefield's fight and Reinforce, and a moving Reinforce retires its battlefield's Withdraw. Own-city and disabled-switch cases follow the [Withdraw closing rules](withdrawal.md#closing-the-battlefield). Other battlefields are not retired directly; their offers can change when the loop re-estimates them.

Apart from these local closures, retiring an offer leaves its battlefield's other offers intact:

- Reinforcement commands retire only reinforcement offers, and fights retire only fights.
- An Army March retires no offer, and no offer retires an Army March. Its own estimate closes it.

Both examples below use the [value guide's running inputs](value.md#running-example-inputs): town value 15, city scale `Z_C = 40`, typical unit worth `Z_T = 400`, 100 maximum unit HP and neutral weights. Destroyed value is the unit's whole living value: 60% (retained share) of full-health worth plus 40% (health share) scaled by remaining HP.

**Near-city example.** Supplied: a full-health town, equal enemy and local strength, killable targets at 20 HP, and no ground, relief or exposure. Theater is `0.2 (floor) + 0.8 (room) × 15/40 (importance) × 0.5 (contest at parity) = 0.35`.

| Target | Living value destroyed | Priority `θ × value / Z_T` | After the catapult search |
| --- | --- | --- | --- |
| Scout, worth 100 | `100 (worth) × (0.6 (retained share) + 0.4 (health share) × 20/100 (HP)) = 68` | `0.35 (θ) × 68 / 400 (Z_T) = 0.0595` | If it survives 2 plots from our town, its fight stays open even within 2 plots of the catapult. |
| Catapult, worth 500 | `500 × (0.6 + 0.4 × 20/100) = 340` | `0.35 × 340 / 400 = 0.2975` | Checked first. |

**Waiting-offer example.** Supplied: a cityless zone, full-health killable targets 1 plot apart, far from our cities, with no threat damage or other realized terms.

| Offer | Priority | Sequence and result |
| --- | --- | --- |
| Catapult, worth 500 | `0.2 (cityless θ) × 500 (living value) / 400 (Z_T) = 0.25` | Fails readiness first and waits. |
| Spearman, worth 400 | `0.2 × 400 / 400 = 0.2` | Its search runs next and retires the nearby waiting catapult fight. |

## Wake rule

`SnapshotBoard` and `DiffBoard` compare visible hostile-unit identities and plots, city-battlefield owners and our living units' plots before and after each command. `WakesFight` wakes a waiting offer after these helpful changes:

| Change | Distance test |
| --- | --- |
| An enemy unit drops out of sight, dies, moves or becomes visible | Its old or new plot is within the turn's largest native land/sea striking-distance scan (`base moves × 4`) of the target. An own-city fight uses 5 plots instead. |
| A city battlefield changes owner | Its plot is within the same reach. |
| A unit of ours arrives at a new plot and remains available | At an enemy target, it is within its own native striking distance (`base moves × 4`). At our city, it is within its [strike reach](recruitment.md#battlefield-estimate), base moves plus ranged attack range. Aircraft and port-changing ships pass this distance test automatically. |
| Our city's re-estimate finds an endangered recruit | Always wakes that own-city fight. |

**Distance inputs.**

| Rule | Detail |
| --- | --- |
| Native striking distance | `baseMoves(false) × 4`. |
| Turn scan | The largest native striking distance among our living land and sea units at turn build. |
| Moved unit | Its own native striking distance at an enemy target, and its [strike reach](recruitment.md#battlefield-estimate), base moves plus ranged attack range, at our city. |
| Released army member | A prepared army member released by operation cleanup counts as a friendly arrival. |

These are distance tests. Waking returns a positive-estimate fight to ready so its full readiness check can run again.

- Damage alone does not wake a fight.
- Our units that die or are spent do not count as arrivals.
- A helpful change that still leaves a nonpositive estimate keeps the fight waiting, with no new failure.
- Camp Reinforce offers use the usual inactive state and count no failures.

**Blocker example.** Use the waiting-offer example's worths and priorities, but put the targets 3 plots apart (outside the 2-plot retirement radius) on neutral land. Supplied local damage is 100 HP for each full-health target, enough to kill; the spearman blocks the only approach to the catapult.

| Event | Catapult fight's result |
| --- | --- |
| Priority 0.25 beats the spearman's 0.2, but recruitment fails | Waiting, with 1 failure. |
| Another command only spends or damages our units | Still waiting; no new failure. |
| Spearman command kills the blocker within the wake scan | Ready if its refreshed estimate is positive; recruitment can now use the open path. |
| Later checks fail after helpful wakeups | Skipped on failure 3, from `readiness.maxFailures` (3). |
