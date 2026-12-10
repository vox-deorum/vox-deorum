# War and peace coverage

Use an [incident](facts.md#incident) for a declaration or settlement and the parties it drew in. Use a [pair](facts.md#pair) to follow two players over time. The stock rules `vassals-join-war` and `war-advantage-stalls` show each approach. Battle reports and city captures use event or city rules.

## From observations to one incident

The inference reads native `DeclareWar` and `MakePeace` calls in recorded order and uses permitted relationship snapshots to interpret them. The first unmatched call with a distinct, resolvable origin and target supplies a likely root. Later calls of the same kind can join it that turn when a fresh pact, vassal tie or city-state alliance connects the sides. A turn, initiator or enemy shared by unrelated calls is insufficient.

For example, if Shaka declares on Brazil and India follows its defensive pact with Brazil, the calls can become one incident. Recursive calls may repeat Shaka as the origin or even name his own team as the target. The inference can use those calls to group responses and look to relationship observations to establish additional opponent pairs.

## Incident facts in rules

To report a pact drawing in the receiver, require an incident of kind `war`, readable role `joined`, and readable reason `pact`. Name participants with readable player names. Rules for the same incident share a conflict key, so selection keeps one account per issue. Mark a declaration urgent when it warrants a breaking front.

## Combining declaration reports

Each independent declaration keeps its incident. An incoming war story can name the visible city-states that joined the attacker. A city-state that declares independently gets its own incident.

When the paper is due to report **War on N fronts**, that story can absorb selected declarations by major civs still at war with the reader. It identifies the new attackers and separates the other active fronts. If that overview is unavailable, three or more distinct major civs declaring on the same turn can share a breaking headline. One or two declarations can still run separately, with each attacker's allies reported in the same story. The rules count distinct major declarers and can name their shared city-state allies once.

The editor [combines reports](../editorial.md#combining-stories) when enough articles still remain to fill the front. A combined report uses one slot and keeps the original sources. The CLI audit shows which candidates merged into it.

## When a city changes hands again

The paper combines selected capture reports involving the receiver when the records show the same map tile. City IDs can change with ownership, so a city loss can appear alongside a recapture even when the recapture ran as a capital story. The roundup counts the reported gains and losses. A lone capture stays dated, and can use its recorded city name when the city can no longer be linked.

## Unit reports

Production, our losses, and enemy losses each have their own batch for the reporting period. Land, naval and aircraft reports use the same split, and production also has a conventional missile category. When one category makes up more than half the batch, it leads and the rest appear as extras. With no majority, each category with at least two units gets a report and any remainder goes into a general roundup. A single unit gets a category report if its category is known. The stock rules use `unitReportBucket` to keep each event in one report.

The roster lists up to three unit types, puts Great People first, tallies repeats, and summarizes the rest. It marks units captured alive. A live capture followed by its matching kill counts once, as a capture; other sequences can contribute both records. An unclassified unit can still appear in the roundup or as an extra, with “unidentified unit” when its type is unknown.

A general enemy loss roundup lists known opponents and uses a generic label for unidentified forces. Enemy units we capture alive use the dedicated capture story instead of entering the loss roundup. A capture between two other civilizations can name both sides and the unit when the evidence identifies them.

When selected ordinary loss reports on both sides identify the same single opponent, the paper can print one dispatch with separate totals and rosters. Dedicated stories stay separate, as do reports involving mixed or unknown opponents, captures, or Great People.

Nuclear weapons, settlers, religious units, traders, workers, named Great Person births and unique units have dedicated production coverage. Faith purchases enter the unit reports when the unit is religious. When one of our cities shrinks with positive food after training a settler, `settler-departure` covers that completion, while `settlers-built` still reports training elsewhere or without a population drop. A unique unit lost or defeated has a dedicated report too. The first recorded completion of each unique unit, building or improvement for a civilization gets an importance bonus. Later copies use the ordinary weight for that kind of report.

Veteran promotions at level five or higher and unit upgrades get separate reports for each turn. The upgrade batch includes `UnitConverted` when the recorder supplies it in place of `UnitUpgraded`. A report of a newly sighted barbarian camp names the receiver's nearest city when it is within `neighboring` distance.

## Pair facts in rules

To report an advantage in the receiver's war, use a `short` window with `pair.involvesSelf && pair.atWar`, `crossed(pair.warScore, pair.before.warScore, 25)` and `held(pair, s => s.warScore >= 25, 2)`. At turn 100 on Standard speed, `before` is turn 90. The last condition checks turns 98 through 100, inclusive.

| Turn 90 | Turns 98, 99, 100 | Result |
| --- | --- | --- |
| 10 | 27, 27, 30 | Fires: the score crossed 25 and stayed there for the confirmation span. |
| 10 | 18, 18, 30 | Waits: the score crossed 25 but only on the last turn. |
| 40 | 42, 42, 45 | Silent: the score was already above 25 at the baseline. |
| Hidden | 27, 27, 30 | Stops: the rule has no score to compare. |

War score is the balance of damage between two major civilizations. It has its own scale and applies to one pair, separate from national score. See [reading the past](facts.md#reading-the-past) for how gaps and phase changes affect comparisons.

`postwar-army-recovery` follows a recorded peace between the receiver and another major. After at least `recent` turns, it compares the receiver's military strength with the reading at the peace. Growth of at least 25 percent qualifies while the peace remains in effect and the settlement is still within the `long` window. Publication memory limits the report to one per peace with that opponent.

## Reuse relationship helpers

Use the parser and relationship checks in `mcp-server/src/diplomacy/relationships.ts` when adding facts. Projection resolves relationship labels to unique, visible identities at the observation date. See [relationship direction and access](facts.md#relationship-direction-and-access) for what `player.relation(other)` can establish and [pair facts](facts.md#pair) for the separate pair timeline.

## How sure the facts are

| What the evidence supports | What to say in a story |
| --- | --- |
| A call records an origin and target team, but can omit the actual acting pair and the cause. The aggressor flag cannot prove who chose war. An attack redirected from a vassal records the master as the target. | Treat the root and obligations as inferred. The original vassal target may be unknown. |
| Snapshots can reveal a war opening without a declaration. | `incident.observed` can support a report that fighting was seen. Check availability before naming the attacker or assigning a role. |
| A visible deal on the same turn and after the peace calls can supply concessions. The peace treaty itself, third-party peace for allied city-states and vassalage are excluded. Foreign terms need contact with both signers and any named teams; see [deal terms](facts.md#evidence-the-facts-rely-on). A prior relationship and fresh evidence of a new capitulated tie can establish capitulation. | Name each concession as recorded and attribute it to the side that gave it. The call establishes no proposer or winner; a readable `incident.pair.lastWarScore` describes the last recorded balance. |
| One party to a settlement has another recent known war open. City-state war lists can be incomplete. | `incident.partial` supports saying that another front is open. The war may be unrelated. |

## Where to work

| Source | Responsibility |
| --- | --- |
| `mcp-server/src/newspaper/evidence/projection.ts` | Visibility, identity matching and permitted relationship fields |
| `editorial/diplomacy/diplomacy-facts.ts` | Dated relationship lookup, pair identity and game speed |
| `editorial/diplomacy/diplomacy-incidents.ts` | Root calls, obligations and settlement context |
| `editorial/diplomacy/pair-history.ts` | Dated pair states, score history and continuity |
| `editorial/diplomacy/war-peace.ts` | Incidents, snapshot-only openings and the inference audit |
| `editorial/facts/diplomacy.ts` | Fields exposed to triggers |
| `contracts/diplomacy.ts` | Pair memory and inference audit contracts |

The relative paths start in `vox-agents/src/newspaper/`. For another story angle, add a [trigger and template](overview.md). For a new fact, extend the inference and update the [fact reference](facts.md). Test independent wars, recursive calls, gaps and skipped checks with the [CLI replay audit](../replay.md#generate-examples-from-the-command-line).

Publication saves pair memory and advances the reporting boundary. After a skip, both stay at the previous publication, so the next check can consider the incident again.
