# War and peace coverage

Choose the evidence that can support your diplomatic or military story. The **receiver** is the player the paper reports for.

| Use | When the story needs |
| --- | --- |
| [Event](facts.md#event) | A recorded action, such as a battle or a city capture. Use a city fact when the story needs the city's later state. |
| [Pair](facts.md#pair) | A dated relationship between two players, such as a sustained war advantage. |
| [Incident](facts.md#incident) | An inferred declaration, war opening or settlement and the parties it drew in. |

## From observations to one incident

The editor reads native `DeclareWar` and `MakePeace` calls in recorded order alongside dated relationship observations. The first unmatched call with two distinct, resolvable players supplies a likely **root**. Later calls of the same kind that turn can join it if a fresh pact, vassal tie or city-state alliance connects the sides. Sharing a turn, initiator or enemy is insufficient.

If Shaka declares on Brazil and India follows its pact with Brazil, those calls may form one incident. Recursive calls can repeat Shaka as origin or even target his own team. Relationship observations can establish the additional opponent pairs.

### Incident facts in rules

If India is the receiver, a rule can require `incident.kind === 'war'`, `incident.role === 'joined'` and `incident.reason === 'pact'`. The inference labels the cause `defensivePact` internally and exposes `pact` to rules. Name only readable participants. Rules for the same incident share a conflict key; use urgency for a declaration that warrants a breaking headline.

### How sure the facts are

| Evidence | What it supports |
| --- | --- |
| Native call with an origin and target team | A likely first call; the actual acting pair or obligation can be uncertain. An attack redirected from a vassal records the master as target. The aggressor flag and inherited calls cannot establish who voluntarily chose war. |
| Opening seen only in snapshots | `incident.observed` supports saying fighting was seen. The direction or receiver's role may be hidden. |
| Settlement call and later deal on the same turn | A matching deal with [readable terms](../visibility.md#foreign-deals) can establish concessions and who gave them. Peace, third-party peace and vassalage clauses are excluded from concessions. Fresh evidence of a new capitulated relationship can establish capitulation. The call supplies no proposer or winner; a readable `incident.pair.lastWarScore` gives the last recorded balance. |
| Another recent war still open for a settling party | `incident.partial` supports reporting another open front, which may be unrelated. City-state war lists can be incomplete. |

## Combining declaration reports

Independent declarations have separate incidents. The `city-state-declarations` roundup combines named city-states that independently declared war on us on the same turn. It can include a peace agreement with a listed attacker in the same reporting period, even for a single declaration. A city-state that joined a major attacker can appear in that attacker's report instead.

The stock [`war-on-three-fronts` rule](../../../../../../vox-agents/newspaper/triggers/war.json) requires the receiver to be at war with at least three known major opponents, all with readable names. Its overview of the active fronts can absorb selected incoming major declarations whose named attackers are still current opponents. The [war templates](../../../../../../vox-agents/newspaper/templates/war.json) distinguish the new attackers from the other active fronts. A separate `incoming-war-wave` merge can combine selected declarations from at least three distinct named majors on the same turn and mention shared allies once. When neither merge applies, individual declarations can still run.

Both roundups reserve stories with named hostile city-state allies or defensive pact partners for variants that print the list. [Combining stories](../editorial.md#combining-stories) keeps the original sources. If a merge leaves too few briefs to fill the front, the editor disables the lowest-priority merge in use and fills the pages again. The replay audit shows the merged candidates.

## When a city changes hands again

Selected captures involving the receiver can combine by map tile, so a loss and a recapture can share a roundup even if city IDs changed or the recapture ran as a capital story. The roundup counts reported gains and losses. A lone capture keeps its event date and can use a readable recorded name after the city link is gone.

## Pair facts in rules

For a worked authoring rule, use a `short` window with `pair.involvesSelf && pair.atWar`, `crossed(pair.warScore, pair.before.warScore, 25)` and `held(pair, s => s.warScore >= 25, 2)`. At turn 100 on Standard speed, `before` is turn 90. The pair test needs actual samples from the same phase on turns 98 through 100, including both endpoints.

| Turn 90 | Turns 98, 99, 100 | Result |
| --- | --- | --- |
| 10 | 27, 27, 30 | Fires: the score crossed 25 and held. |
| 10 | 18, 18, 30 | Waits: the confirmation span includes scores below 25. |
| 40 | 42, 42, 45 | Silent: the score was already above 25 at the baseline. |
| Hidden | 27, 27, 30 | Stops: the baseline is unreadable. |

War score measures damage balance for one pair of major civilizations. The stock `war-advantage-stalls` rule instead looks for a score of at least 25 in the current phase of its `long` history and checks that each `short` span sample is within 5 points of the cutoff score. See [dated comparisons](facts.md#reading-the-past) and the [stock guards](../../../../../../vox-agents/newspaper/triggers/war.json).

`war-duration-milestone` and `foreign-war-duration-milestone` mark a war at 20, 40 and 80 Standard turns. The count starts when we first see the war, so a foreign war that began before we met either side may be older. Its copy says "at least". These rules and `foreign-war-turns` need both sides on `game.world.livingMajors`, since a side that falls can leave a last summary that still lists the war. `foreign-war-turns` reports a score that passes 25 or 50 for either side since the last issue. A foreign pair's score is recorded from `pair.a`, so −55 favors `pair.b`. The rule's `score` and `previousScore` are measured from the current leader's side: a move from −10 to −30 prints 30 and 10. `foreign-coalition-war` counts a major's known major opponents and leaves out any whose master is also in the war: Brazil fighting India, the Iroquois and India's vassal Byzantium has two opponents.

`postwar-army-recovery` needs continued peace between the receiver and another major, lasting at least `recent` turns and fewer than `long` turns. It requires a `MakePeace` call matching the pair and settlement date and a readable positive military strength at peace. Growth of at least 25% qualifies, with publication memory allowing one report per peace with that opponent.

## Unit reports

The [unit rules](../../../../../../vox-agents/newspaper/triggers/war-fronts.json) batch ordinary production, our losses and enemy losses separately. For each batch, [`unitReportBucket`](facts.md#globals) assigns land, naval or air reports, plus conventional missiles for production. A strict majority leads and includes the rest as extras. Without a majority, categories with at least two units get separate reports and the remainder goes in a general roundup. A single unit in a known category forms a majority of one.

Production reports require our `CityTrained` event with a recorded unit type and purchase flags that show no purchase or a religious unit bought with Faith. Dedicated reports cover settlers ([`settler-departure`](overview.md#a-first-example) when its city conditions cover the training, otherwise `settlers-built`), nuclear weapons, religious units, traders, workers and unique units. A matching named Great Person birth goes to [`great-person-born`](../../../../../../vox-agents/newspaper/triggers/culture.json).

Outside those batches, `veteran-unit-promotion` covers our units promoted at level five or higher, `army-unit-upgrades` groups our upgrades by turn and accepts `UnitConverted` marked as an upgrade in place of `UnitUpgraded`, and `barbarian-camp-founded-nearby` names our nearest city when it has a readable name and lies within `neighboring` distance of a visible new camp.

A live capture with a matched kill and known parties counts once, as a capture; our live captures of enemy units use a dedicated report. Captures between two other civilizations can name both sides and the unit when readable, and unique unit losses have dedicated reports. A casualty can count with an unidentified unit. A named Great Person can also get an obituary, but the [event facts](facts.md#event-types) must tie a recorded personal name to that casualty. The stock roster tallies repeats, marks live captures and puts Great People first. Selected ordinary loss reports can combine when both identify the same single opponent; reports with unknown or mixed opponents, captures or Great People stay separate.

The receiver earns an importance bonus for the first recorded qualifying completion of each of their unique units, buildings or improvements. Gold purchases and building purchases with Faith are excluded; a unit bought with Faith qualifies only if religious. A building at the same founding site and turn is excluded, using a recorded plot or a matching city ID where applicable. See the [completion criteria](../../../../../../mcp-server/src/newspaper/evidence/unique-completions.ts) and [stock rule examples](examples.md) for dedicated reports.

## Where to work

| Source | Responsibility |
| --- | --- |
| [Projection](../../../../../../mcp-server/src/newspaper/evidence/projection.ts) and [relationship parser](../../../../../../mcp-server/src/diplomacy/relationships.ts) | Dated visibility, unique identities and directional relationship fields |
| [Diplomacy facts](../../../../../../vox-agents/src/newspaper/editorial/diplomacy/diplomacy-facts.ts) and [pair history](../../../../../../vox-agents/src/newspaper/editorial/diplomacy/pair-history.ts) | Relationship lookup, game speed, pair states and score continuity |
| [Incident inference](../../../../../../vox-agents/src/newspaper/editorial/diplomacy/diplomacy-incidents.ts) and [war and peace](../../../../../../vox-agents/src/newspaper/editorial/diplomacy/war-peace.ts) | Root calls, obligations, settlements, observed openings and the audit |
| [Fact builder](../../../../../../vox-agents/src/newspaper/editorial/facts/diplomacy.ts) and [contracts](../../../../../../vox-agents/src/newspaper/contracts/diplomacy.ts) | Trigger fields, pair memory and inference audit records |

### Reuse relationship helpers

Use the [relationship facts](facts.md#relationship-direction-and-access) for direction and the [replay audit](../replay.md#generate-examples-from-the-command-line) to check independent wars, recursive calls, gaps and skipped checks. Publication saves pair memory and advances the reporting boundary. A skipped check keeps both at the previous publication, so the next check can consider the incident again.
