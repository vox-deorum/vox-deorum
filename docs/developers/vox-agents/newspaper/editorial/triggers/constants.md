# Newspaper trigger constants

Use a name from [`constants.json`](../../../../../../vox-agents/newspaper/constants.json) when several rules share the same threshold or test. For example, a rule can use `city.is.neighbor` to check whether a foreign city sits within `neighboring` distance. To try 9 tiles in place of the default 7, put `{"distances":{"neighboring":9}}` in an overlay's `constants.json`.

| Group | Use in a rule or story |
| --- | --- |
| `distances`, `spans`, `sizes`, `shares` | Named numbers such as `neighboring` or `recent` |
| `types` | Named lists of recorded names, such as `settlers` |
| `tiers` | [Named base importance scores](overview.md#tiers-adjustments-and-stakes) |
| `stakes` | [Reusable point calculations](#stakes), such as `event.stake.building` |
| `weights` | Unscaled numbers for [expressions](#weights), such as the distance scale |
| `access` | [Score adjustments](#access-scores) for each access source, read by the editor |
| `coarse` | [Words that replace numbers](#coarse-words) in coarse and rumor stories, read by the editor |
| `shortcuts` | [Reusable fact tests](#shortcuts), such as `city.is.neighbor` |
| `terms` | Printable values, such as `{{terms.civilization}}` |

## Distance

Distance counts hex steps. With valid recorded map dimensions and wrap flags, it can take the shorter route across a map edge. Without valid geometry, it uses unwrapped distance. A missing plot can make a distance unavailable.

| Reading | Measures from |
| --- | --- |
| `city.distance.own`, `event.distance.own` | The city or event plot to the receiver's nearest city |
| `city.distance.capital` | The city to the receiver's capital |
| `player.distance` | The closest visible pair of cities, one from that player and one from the receiver |
| `distance(a, b)` | Two players, cities, plots or events with usable coordinates |

| Constant | Hex tiles |
| --- | --- |
| `adjacent` | 4 |
| `neighboring` | 7 |
| `nearby` | 15 |
| `regional` | 25 |

Every distance stake uses one scale, set by five [weights](#weights):

| Distance | Weight | Points |
| --- | --- | --- |
| Up to `adjacent` (4 tiles) | `distanceAdjacent` | 8 |
| Up to `neighboring` (7 tiles) | `distanceNeighboring` | 5 |
| Up to `nearby` (15 tiles) | `distanceNearby` | 2 |
| Up to `regional` (25 tiles) | `distanceRegional` | 0 |
| Beyond `regional` | `distanceFar` | -8 |

## Spans

Named spans are defined and saved in Standard turns. Expressions see the span multiplied by game speed and rounded to the nearest whole recorded turn, with a minimum of one. For example, `recent` is 5 recorded turns at Standard speed and 15 at Marathon speed.

| Constant | Standard turns |
| --- | --- |
| `recent` | 5 |
| `short` | 10 |
| `medium` | 20 |
| `long` | 40 |

Numeric `window` and `repeat` fields also use Standard turns. Inside an expression a bare number uses recorded turns, so `held(pair, test, 2)` means two recorded turns at any speed.

## Sizes and shares

| Group | Defaults |
| --- | --- |
| Population | `town` 5, `mediumCity` 10, `largeCity` 15, `metropolis` 20 |
| Fractions | `minority` 0.25, `majority` 0.5, `dominant` 0.75 |

## Weights

`weights` holds plain numbers for expressions, and the newspaper does not scale them by game speed. Their values are tunable in `constants.json`.

| Weights | Read by |
| --- | --- |
| `distanceAdjacent`, `distanceNeighboring`, `distanceNearby`, `distanceRegional`, `distanceFar` | The [distance scale](#distance) behind `player.stake.distance`, `city.stake.distance` and `event.stake.distance` |
| `dealDenounced`, `dealRecentWar`, `dealExistingTie`, `dealVassalTie`, `dealStakeMin`, `dealStakeMax`, `dealNoPoints`, `dealPeaceTurnOffset` | `event.stake.partner` |

## Access scores

The `access` group scores how the receiver knows a subject. `accessScore` in `editorial/facts/access.ts` turns a subject's [access grade](../visibility.md#access-grade) into the `access.score` [fact](facts.md#access-grade-facts). The group is read by the editor and is unavailable as a name in expressions.

| Source | Score | Keys |
| --- | --- | --- |
| `party`, `public`, `friendship`, `researchAgreement`, `tradeRoute`, `unmet` | 0 | One key per source |
| `defensivePact` | 5 | `defensivePact` |
| `sight` | 3 | `sight` |
| `revealed` | -3 | `revealed` |
| `embassy` | -5 | `embassy` |
| `met`, `unrevealed` | -10 | `met`, `unrevealed` |
| `diplomat` | `min(10 (diplomatMax), round(points / 80 (diplomatPoints)))` | `diplomatPoints`, `diplomatMax` |
| `spy` | `3 (spy) + min(7 (spyMax), round(points / 200 (spyPoints)))`, or 3 without recorded points | `spy`, `spyPoints`, `spyMax` |

| Case | Calculation | Score |
| --- | --- | --- |
| Diplomat just arrived | `min(10, round(0 / 80))` | 0 |
| Diplomat at 200 points | `min(10, round(2.5))` | 3 |
| Diplomat at 900 points | `min(10, round(11.25))` | 10 |
| Spy at 600 points | `3 + min(7, 3)` | 6 |
| Spy at 1300 points or more | `3 + min(7, round(6.5))` | 10 |

## Coarse words

The `coarse` group replaces numbers with words when a story is told at the `coarse` or `rumor` level, or when a deal's terms are known at one of those levels. Each list is ordered by its `upTo` bound, and the last entry has no bound. See [access levels in print](../editorial.md#access-levels-in-print) for which placeholders change.

| List | Replaces | Stock examples |
| --- | --- | --- |
| `numbers` | Plain counts and amounts, and figures inside deal terms | 3 prints "a few", 8 "several", 50 "dozens of" |
| `population` | City populations, after the census conversion | Up to 9,999 residents print "a few thousand" |
| `percentages` | Percent placeholders | 30 prints "about a quarter", 95 "nearly all" |

## Type lists

Use list membership to check a category. For example, `settlers.includes(t.unit)` matches Settler, Pioneer and Colonist. Use `ideologies` to control which branches count toward `player.ideology`. The building stake uses the ordered `eras` list and `earlyBuildings`.

Names must match the text in the recording. If the recorded text uses a different language, adapt the affected lists.

## Shortcuts

A shortcut is an expression attached to the fact it reads. A historical fact uses the historical snapshot, so `city.before.is.conquered` tests the earlier occupation and puppet flags. Globals such as `cities` and `turn` still describe the current check. A hidden read inside a shortcut hides the expression that uses it, even inside a callback such as `players.filter(p => p.is.foreignMajor)`. Write a shortcut with `get` where a missing fact should mean "no", as in `!player.self && !!player.get('major')`. Use `city.is.knows('starving')` to test whether a shortcut can be evaluated.

Several rules can share an event shortcut. The stock building rules read `event.is.ourCity` for a completion in one of our cities, `event.is.theirCity` for one in a foreign city owned by the event's player, and `event.is.regularBuilding` for a building that is neither a defense, a wonder nor a courthouse integration. `event.is.notableBuilding` accepts a building on the city's `importantBuildings` list and any building in the Ancient Era.

| Shortcut | Test |
| --- | --- |
| `city.is.neighbor`, `city.is.nearby` | A foreign city within the corresponding distance |
| `city.is.frontier` | An own city within `neighboring` distance of a foreign city |
| `city.is.starving` | Losing food, with fewer than `recent` turns of reserves at the current rate |
| `city.is.besieged` | Damaged while its owner is at war |
| `city.is.conquered` | Occupied or a puppet |
| `city.is.convertedToMajority` | A recorded conversion to the city's current majority religion |
| `city.is.followsAnotherReligion` | An own city whose named majority religion differs from our founded religion |
| `player.is.neighbor`, `player.is.nearby` | Another player within the corresponding distance |
| `player.is.foreignMajor` | Another major civilization |
| `player.is.recentQuest` | A city-state quest observed this turn or the previous turn |
| `player.is.rival` | Another major civilization that is neither our friend nor our ally |
| `player.is.alliedCityState`, `player.is.friendlyCityState` | Our city-state ally, or a city-state friend with a known alliance status who is not our ally |
| `player.is.hasFoundedReligion`, `player.is.hasMajorityReligion` | The corresponding religion name is readable and nonempty |
| `event.is.ourCity`, `event.is.theirCity` | A completion in one of our cities, or in a foreign city owned by the event's player |
| `event.is.wonderClassified` | At least one of the two wonder flags is readable, even if it is false |
| `event.is.ourNamedGreatWork` | The event names a great work created by the receiver |
| `event.is.restoresCivilization` | The first liberation in the reporting window after a known major's published obituary, while that civilization holds a city again |
| `event.is.ourOperation`, `event.is.foreignOperation` | An espionage report where we were the source, or where we were the target |
| `event.is.dealPartnerNamed` | A deal whose foreign partner has a readable name |
| `event.is.techGain` | A recorded technology gain not covered by a deal |
| `event.is.notableBuilding` | A building on the city's important list, or any building in the Ancient Era |
| `pair.is.foreignWar` | A war between two other major civilizations |
| `incident.is.incomingMajorDeclaration` | A direct declaration by an identified major civilization targeting the receiver |

Proximity shortcuts remain where distance is the story, such as a near and far pair like a captured capital or an enemy wonder, or domestic news about a distant colony. Foreign stories otherwise rank distance through [place and relation stakes](#stakes) instead of requiring a distance band.

At Standard speed, a city losing two food per turn with 10 stored is just outside `city.is.starving`: the reserve lasts exactly five turns. With nine stored it qualifies.

### Regional shortcuts

Use `"when": "self.is.mesoamerican"` on a variant written for Aztec and Maya readers. Leave a generic variant available to other readers. When a rule binds a player in the story, `player.is.eastAsian` checks that player's civilization. The same shortcuts work in weight adjustments.

The [stock lists](../../../../../../vox-agents/newspaper/constants.json) cover every stock major civilization. For example, Indonesia, Polynesia, and Siam share `southeastAsianAndPacific`. Membership follows the recorded civilization name wherever it starts on the map. A civilization can belong to more than one group, and a shortcut is unavailable if it needs an identity the player cannot see.

To include a modded civilization, replace the whole membership list in an overlay's `constants.json`. This example keeps the two stock members and adds a civilization recorded as `The Zapotecs`:

```json
{"types":{"mesoamericanCivilizations":["The Aztecs","The Maya","The Zapotecs"]}}
```

## Stakes

A stake is a named expression that returns finite points from readable facts. A rule opts in by reading it in an [adjustment](overview.md#tiers-adjustments-and-stakes), for example `event.stake.building`. A subject has a `stake` view when the catalogue defines stakes for that subject type. Like shortcuts, stakes use the snapshot of the subject they are read from; globals still describe the current check.

How well the receiver knows a subject enters through the [access score](#access-scores). The place stakes add it, and other rules add `access.score` as their own adjustment.

| Stock stake | What changes the score |
| --- | --- |
| `player.stake.distance` | The [distance scale](#distance) for another player, measured from that player's capital to the receiver's nearest city when both are known and from `player.distance` otherwise. 0 for the receiver and when no distance is readable. |
| `player.stake.relation` | `min(20, max(-15, player.stake.distance + ties + cityState))` for another player; the receiver scores 0. Ties add 10 for war, 6 for friendship or a pact, 6 for a denouncement in either direction, and 8 for a vassal or master tie. A city-state adds 4 when allied to us, or subtracts 6. |
| `player.stake.cityState` | For a city-state: `player.stake.distance`, the same distance bands as a major, plus 16 when it is allied to us (or 8 when it is our friend) and 8 when we protect it. Ties and protection held at the previous issue also count, since a demand for tribute or a change of ally can break them. Use the rule's tier or a separate adjustment for our direct involvement. 0 for any other player. |
| `pair.stake.relation` | Uses the other player's relationship score if the receiver is in the pair; otherwise uses the higher of the two scores. |
| `player.stake.front` | For a known opponent at war with the receiver, weighs distance, the magnitude of the war score, and war weariness. A city-state front gets a penalty in place of distance points. |
| `player.stake.war` | For the receiver, adds the scores of known major fronts and 4 points for each major front after the first, within -10 to 20. Scores -10 when all known opponents are city-states. |
| `city.stake.distance`, `event.stake.distance` | The [distance scale](#distance) applied to `city.distance.own` or `event.distance.own`. Needs a readable distance. |
| `city.stake.place` | Adds 8 points for the receiver's capital and 4 for an own city at least `largeCity` in size. A foreign city scores `city.stake.distance` plus its `access.score`. |
| `event.stake.place` | `event.stake.distance` plus the event's `access.score`. Needs a readable distance. |
| `event.stake.espionage` | The relation stake of the other party in an espionage report: the target for our operation, the source when a foreign operation names it. 0 when that party is unnamed or the event is not an espionage report. |
| `event.stake.partner` | The deal's foreign party: the recipient when we sent the deal, otherwise the sender. Adds the party's `player.stake.distance` and ties from before the deal, including a denouncement, a recent war, an existing friendship or pact, and a vassal tie, ignoring ties the deal itself creates. Clamped to `dealStakeMin` (-15) through `dealStakeMax` (25). |
| `event.stake.building` | Adds 15 for a listed defense while at war, plus 5 if the city is on the frontier. Subtracts 15 for listed early buildings in the Industrial Era or later. |

A stake can handle missing inputs itself. For example, the relationship stake assigns 0 distance points when distance is unavailable. If a stake directly reads a hidden fact, that read is hidden; `event.stake.knows('place')` checks whether the place calculation can read what it needs.

### Relation stake examples

Distance, ties and the city-state adjustment are summed, then clamped to -15 through 20.

| Case | Distance | Ties | City-state | Result |
| --- | --- | --- | --- | --- |
| Neutral major whose capital is 26 tiles away | -8 (`distanceFar`) | 0 | 0 | -8 |
| Friend whose capital is 6 tiles away | 5 (`distanceNeighboring`) | friendship 6 | 0 | 5 + 6 = 11 |
| Hostile neighbor 4 tiles away, at war and denounced | 8 (`distanceAdjacent`) | war 10 + denounced 6 = 16 | 0 | 8 + 16 = 24, clamped to 20 |
| Allied city-state 12 tiles away | 2 (`distanceNearby`) | 0 | 4 | 2 + 4 = 6 |
| Unallied city-state 30 tiles away | -8 | 0 | -6 | -8 - 6 = -14 |

### City-state stake examples

| Case | Distance | Tie | Protection | Result |
| --- | --- | --- | --- | --- |
| Unallied city-state 4 tiles away | 8 (`distanceAdjacent`) | 0 | 0 | 8 |
| Unallied city-state 30 tiles away | -8 (`distanceFar`) | 0 | 0 | -8 |
| Allied city-state 30 tiles away | -8 | ally 16 | 0 | 8 |
| Allied city-state 4 tiles away that we protect | 8 | ally 16 | 8 | 32 |

## Terms

Terms are expressions for printed text or finite numbers. The editor evaluates them once per check against the globals. Use `{{terms.<name>}}` in copy or a masthead; conditions read the underlying facts. The evidence for a term is attached to the copy or masthead that prints it.

The editor capitalizes a term, including civic vocabulary, when it opens a sentence or a text field. Elsewhere it keeps the term's original casing.

Stock identity terms are `civilization`, `civilizationAdjective`, `capital`, and `leader`. For Sweden, the first two print Sweden and Swedish. The capital term prints the receiver's current capital as recorded in the game. A failed, hidden, or nonprintable result leaves the term unavailable. Copy that needs it is ineligible; see [masthead rules](../editorial.md#masthead-rules) for title and label fallbacks.

Government, people, and leader titles use the separate [civic vocabulary](../editorial.md#civic-vocabulary). Change those phrases in `civic-terms.json` without writing a new expression or variant.

## Change or add a name

Edit the built-in file to change the default, or use an [overlay](overview.md#tune-with-an-overlay) to try a change for one replay. Constant groups, including tiers and terms, merge by name. A type list with the same name replaces the whole list. Shortcuts and stakes merge by subject and name.

New names must be valid JavaScript identifiers. Constants and terms cannot use reserved names such as `self` and `turn`. Shortcut and stake names must avoid the fact-view methods `knows` and `get`. A threshold used in only one rule can stay in that rule.
