# Newspaper trigger constants

Use [`constants.json`](../../../../../../vox-agents/newspaper/constants.json) to pick a shared threshold, tune a named list or estimate how much a rule will add to importance. For example, `city.is.neighbor` uses the `neighboring` distance of 7 tiles. To try 9 tiles, put `{"distances":{"neighboring":9}}` in an overlay's `constants.json`.

## Distance

Distance counts hex steps. Valid recorded map dimensions and wrap flags allow a shorter route across an edge; without valid geometry, distance is unwrapped.

| Reading | Measures from |
| --- | --- |
| `city.distance.own`, `event.distance.own` | The city or event plot to the receiver's nearest city |
| `city.distance.capital` | The city to the receiver's capital |
| `player.distance` | The closest visible pair of cities, one from that player and one from the receiver |
| `distance(a, b)` | Readable city, event or plot coordinates; a player operand contributes that player's visible cities at the current cutoff. The closest usable pair wins. |

With a dated city fact, `distance(a, b)` uses the coordinates exposed by that fact. A player operand still uses current cities even if the player fact is dated. If either operand supplies no usable coordinates, the result is hidden.

| Distance band (hex tiles) | Weight | Points |
| --- | --- | --- |
| Up to `adjacent` (4) | `distanceAdjacent` | +8 |
| Over 4 through `neighboring` (7) | `distanceNeighboring` | +5 |
| Over 7 through `nearby` (15) | `distanceNearby` | +2 |
| Over 15 through `regional` (25) | `distanceRegional` | 0 |
| Beyond `regional` (25) | `distanceFar` | -8 |

The distance stakes reuse these five bands. The separate [front stake](#stakes) uses its own steps and city-state penalty.

## Spans

A **span** is a named duration stored in Standard turns. Expressions see the duration multiplied by game speed, rounded to the nearest recorded turn with a minimum of one. For example, `recent` is 5 recorded turns on Standard and 15 on Marathon.

| Constant | Standard turns |
| --- | --- |
| `recent` | 5 |
| `short` | 10 |
| `medium` | 20 |
| `long` | 40 |

Numeric `window` and `repeat` fields also use Standard turns. A bare number inside an expression uses recorded turns: `held(pair, test, 2)` means two recorded turns at any speed.

## Sizes and shares

| Group | Defaults |
| --- | --- |
| `sizes` (city population) | `town` 5, `mediumCity` 10, `largeCity` 15, `metropolis` 20 |
| `shares` (fractions) | `minority` 0.25, `majority` 0.5, `dominant` 0.75 |
| `tiers` (importance points) | `crisis` 100, `major` 75, `notable` 60, `routine` 45, `filler` 30. See [when to use each tier](overview.md#tiers-adjustments-and-stakes). |

## Weights

`weights` holds unscaled numbers for expressions. It includes the [distance bands](#distance) and the named deal weights in [stakes](#stakes).

## Type lists

`types` groups recorded names by category. For example, `settlers.includes(t.unit)` matches Settler, Pioneer and Colonist. `ideologies` identifies branches for `player.ideology`, and the building stake reads `defenses`, the ordered `eras` list and `earlyBuildings`. Match the names and language used in the recording.

## Access scores

The editor uses `access` to turn a subject's [access grade](../visibility.md#access-grade) into the `access.score` fact. The table itself is unavailable to expressions. Add the fact in `adjust` or use a place stake that includes it.

| Grade source | Stock score (points) |
| --- | --- |
| `party`, `public`, `friendship`, `researchAgreement`, `tradeRoute`, `unmet` | 0 |
| `defensivePact`, `sight` | +5, +3, respectively |
| `revealed`, `embassy` | -3, -5, respectively |
| `met`, `unrevealed` | -10 |
| `diplomat` | `min(10 (diplomatMax), round(network points / 80 (diplomatPoints)))`; 0 without recorded points |
| `spy` | `3 (spy) + min(7 (spyMax), round(network points / 200 (spyPoints)))`; 3 without recorded points |

| Example input (network points) | Rounded network bonus | Access score (points) |
| --- | --- | --- |
| Diplomat, 0 | 0 | 0 |
| Diplomat, 200 | `round(200 / 80) = 3` | 3 |
| Diplomat, 760 | `round(760 / 80) = 10` | 10 |
| Spy, 600 | `round(600 / 200) = 3` | 6 |
| Spy, 1300 | `round(1300 / 200) = 7` | 10 |

## Coarse words

The editor uses `coarse` to replace figures when the story or its deal terms are told at `coarse` or `rumor` level. Each list is ordered by `upTo` and ends with an unbounded entry. See [access levels in print](../editorial.md#access-levels-in-print) for which placeholders change.

| List | Replaces | Stock examples |
| --- | --- | --- |
| `numbers` | Plain counts and amounts, including deal amounts | 3 prints “a few”, 8 “several”, 50 “dozens of” |
| `population` | City population after census conversion | Up to 9,999 residents print “a few thousand” |
| `percentages` | Percent placeholders | 30% prints “about a quarter”, 95% “nearly all” |

## Shortcuts

A **shortcut** is a named expression attached to a fact view. `city.before.is.conquered` reads the earlier city's occupation and puppet flags; globals such as `cities` and `turn` still belong to the current check. A hidden read propagates even inside a callback. Use `get` when absence should mean “no”, as in `!player.self && !!player.get('major')`. Use `city.is.knows('starving')` to test whether a shortcut is readable.

| Shortcut | Test |
| --- | --- |
| `city.is.neighbor`, `city.is.nearby` | A foreign city within the corresponding band; the equivalent player shortcuts exclude the receiver. |
| `city.is.frontier` | An own city within `neighboring` distance of a foreign city. |
| `city.is.starving` | Losing food with strictly fewer than `recent` turns of reserves. On Standard, losing 2 food per turn qualifies with 9 stored; 10 lasts exactly 5 turns and does not qualify. |
| `city.is.besieged`, `city.is.conquered` | Damaged while its owner is at war; occupied or a puppet, respectively. |
| `city.is.convertedToMajority`, `city.is.followsAnotherReligion` | A conversion to the city's current majority religion; for an own city, a named majority religion other than the one we founded. |
| `player.is.foreignMajor`, `player.is.rival` | Another major; the rival test also requires that it be neither a friend nor ally. |
| `player.is.recentQuest` | A named city-state with a readable quest deadlines list and an observation dated this turn or the previous turn. The list comes from the receiver's quest records; older rows and unknown seats leave it unreadable (see [quest deadlines](facts.md#quest-deadlines-and-cultural-influence)). |
| `player.is.alliedCityState`, `player.is.friendlyCityState` | The first checks that the recorded major ally is us. The second requires a city-state friend with known alliance status that is not allied to us. |
| `event.is.ourCity`, `event.is.theirCity` | A named own city linked to the receiver, or a named foreign city linked to the event's named player as owner. |
| `event.is.wonderClassified` | At least one wonder flag is readable, even if false. |
| `event.is.regularBuilding` | Excludes defenses, wonders identified by flags or the city record, and Courthouse or Satrap's Court integration in occupied cities that are not puppets. |
| `event.is.notableBuilding` | The receiver is in the Ancient Era or the building is on the city's important list. |

See the [stock shortcuts](../../../../../../vox-agents/newspaper/constants.json) for other tests. Use a proximity test when distance defines the story. For other foreign stories, a place or relation stake can rank by distance while keeping the story eligible.

### Regional shortcuts

Use `"when": "self.is.mesoamerican"` for a variant aimed at Aztec and Maya readers, with a generic variant available for other readers. Use `player.is.eastAsian` for a bound player; the same tests work in weight adjustments. Membership follows the recorded civilization name, can overlap and needs a readable identity. To add a modded civilization, replace the whole list in the overlay:

```json
{"types":{"mesoamericanCivilizations":["The Aztecs","The Maya","The Zapotecs"]}}
```

## Stakes

A **stake** is a named expression that returns finite points from readable facts. It counts when a rule uses it in [`adjust`](overview.md#tiers-adjustments-and-stakes). Like a shortcut, it reads the subject's snapshot and the check's current globals. If a needed fact is hidden, the stake is hidden unless it handles the missing input. For example, `event.stake.knows('place')` checks whether the place calculation is readable.

| Input | Source | Stock step or range (importance points unless noted) |
| --- | --- | --- |
| Distance | Recorded coordinates in hex tiles, mapped through [distance weights](#distance) | +8, +5, +2, 0, -8 |
| Relationship ties | Recorded relation with the receiver | War +10; friendship or pact +6 once; denouncement in either or both directions +6 once; vassal or master tie +8 once |
| City-state relation adjustment | Recorded alliance with the receiver | +4 if allied to us, -6 otherwise; 0 for majors |
| City-state stake ties | Current relation and `previous`, the previous reporting boundary | Alliance with us +16, else friendship +8; our protection +8 separately. Each bonus counts once even if present at both dates. |
| Deal ties | Dated pre-deal reading where available | Denouncement +12 (`dealDenounced`), war or recent peace +15 (`dealRecentWar`), friendship or pact +2 (`dealExistingTie`), vassal tie +6 (`dealVassalTie`); absent tie 0 (`dealNoPoints`) |

| Stock stake | Calculation |
| --- | --- |
| `player.stake.distance` | Capital to our nearest city when the capital and our city list are available, otherwise `player.distance`. Scores 0 for self or an absent fallback distance. |
| `player.stake.relation`, `pair.stake.relation` | For another player, `clamp(distance + ties + cityState, -15, 20)`; 0 for self. A pair uses the other player's score if it includes us, or the higher of the two otherwise. |
| `player.stake.cityState` | Distance plus the city-state stake tie and protection points above. Other players score 0. |
| `player.stake.front` | For an opponent at war with us: +10 within `nearby`, -10 beyond `regional`, 0 between or for unreadable distance; city-states get -12 in place of distance. Add +4 for absolute war score of at least 25 or +8 at 50 and up, plus +6 for war weariness of at least 50. |
| `player.stake.war` | For self, sum known major fronts and add +4 per major front after the first, clamped to -10 through 20. Scores -10 if there are opponents and all are known city-states. If there are no known major fronts in other cases, it scores 0. |
| `city.stake.distance`, `event.stake.distance` | Distance bands from the city or event plot to our nearest city. Needs a readable distance. |
| `city.stake.place`, `event.stake.place` | For an own city, +8 for the capital and +4 at `largeCity` (15 population) or above. For a foreign city or an event, distance plus `access.score`, using 0 if the grade score is absent. |
| `event.stake.espionage` | Other party's relation stake: the target of our operation or the source if we were the target. Scores 0 if the other party is unavailable or the event is outside espionage. |
| `event.stake.partner` | Foreign party's distance and deal ties, clamped to `dealStakeMin` (-15) through `dealStakeMax` (25). Uses the relationship from the turn before the deal. If that reading is missing, it uses the deal-turn relationship and ignores friendship, pact and vassal ties matching clauses in the deal. The war bonus uses the pre-deal war status (or the chosen relationship if that status is missing), or a dated peace count within `medium` (20 Standard turns) after adding `dealPeaceTurnOffset` (1 recorded turn). |
| `event.stake.building` | +15 for a listed defense while the receiver is at war, plus +5 if that defense is on the frontier. Subtracts 15 for a listed early building when the receiver is in the Industrial Era or later. |

### Relation stake examples

| Example input | Distance points | Tie points | City-state points | Result (points) |
| --- | --- | --- | --- | --- |
| Neutral major, 26 tiles away | -8 | 0 | 0 | -8 |
| Friend, 6 tiles away | +5 | +6 | 0 | 11 |
| Major at war and denounced, 4 tiles away | +8 | +16 | 0 | 24 clamped to 20 |
| Allied city-state, 12 tiles away | +2 | 0 | +4 | 6 |

### City-state stake examples

| Example input | Distance points | Tie points | Protection points | Result (points) |
| --- | --- | --- | --- | --- |
| Unallied city-state, 4 tiles away | +8 | 0 | 0 | 8 |
| Ally, 30 tiles away | -8 | +16 | 0 | 8 |
| Ally we protect, 4 tiles away | +8 | +16 | +8 | 32 |

## Terms

A **term** is a catalogue expression for printable text or a finite number. The editor evaluates terms once per check against the globals and cites the evidence for each term it prints. Use `{{terms.<name>}}` in copy or a masthead; use the underlying facts in conditions. Substitution capitalizes term text, including civic vocabulary, at the start of a sentence or text field and keeps its casing elsewhere.

Stock identity terms are `civilization`, `civilizationAdjective`, `capital` and `leader`. For Sweden, the first two print Sweden and Swedish, and `capital` follows the current recorded capital. An error, hidden read or result of an unsupported type leaves the term unavailable. A variant that needs the term cannot print. A [masthead rule](../editorial.md#masthead-rules) is excluded if its title or authored motto cannot print. An unprintable masthead page label falls back to the design or page label.

Government, people and leader titles use the separate [civic vocabulary](../editorial.md#civic-vocabulary). Change those phrases in `civic-terms.json`.

## Change or add a name

Edit the stock file to change the default, or use an [overlay](overview.md#tune-with-an-overlay) to try a change in one replay. Constant groups merge by name. A type list with the same name replaces the whole list; shortcuts and stakes merge by subject and name. Use JavaScript identifiers; avoid reserved names such as `self` and `turn`, and fact-view methods such as `knows` and `get` for shortcuts and stakes. A threshold used in only one rule can stay there.
