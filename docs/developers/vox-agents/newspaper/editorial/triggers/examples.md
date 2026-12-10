# Newspaper trigger examples

Use the settler overlay to change a story's score and wording. The stock rules below show other patterns to borrow.

## A city shrinks after sending settlers

[`settler-departure`](overview.md#a-first-example) rates the story by how much population the city lost. To give the capital and large cities more weight, set `adjust` to `["city.stake.place", "10 * lost"]` for `settler-departure` in your overlay's `triggers/` folder. A capital shrinking from eight to six scores 73: 45 for the `routine` tier, 8 for the capital, and 20 for the population loss.

To edit the neutral report, save this as `<overlay>/templates/cities-settlement.json`:

```json
[
  {
    "id": "settler-departure-account",
    "variants": [
      {
        "id": "settler-departure-report",
        "headline": "Settler party prepares to leave {{city}}",
        "body": ["{{city}} has trained a party of settlers. Its population has fallen, and it still has food to spare."]
      }
    ]
  }
]
```

Run a [fresh replay](../replay.md#iterate-on-a-rule-or-overlay) with the overlay. The overlay keeps the report's condition and city link. In the audit, check the adjusted score and the selected variant.

## Cities and borders

Domestic and foreign rules share the topical `cities-*.json` files in [triggers/](../../../../../../vox-agents/newspaper/triggers/). Many foreign stories share [foreign-cities.json](../../../../../../vox-agents/newspaper/templates/foreign-cities.json). Use [city facts](facts.md#city) to read the full record of any visible city, foreign or own, and to link its events. Population rankings such as `capital-outgrown` use own cities.

| Rule | What to borrow |
| --- | --- |
| `city-puppet-annexed`, `neighbor-puppet-annexed` | Compare two snapshots of an own city or a foreign city. The city goes from puppet to occupied under the same owner. |
| `city-courthouse-completed`, `foreign-city-courthouse-completed` | Use a Courthouse or Satrap's Court completion or purchase in an occupied, non-puppet city. This ends the occupation unhappiness penalty; the game's occupation flag can remain set. |
| `city-celebration-begins`, `foreign-city-celebration-begins` | Use the `CityBeginsWLTKD` event and a readable city linked to its owner. A foreign celebration also needs a matching player and city owner. |
| `forward-settle` | Use `PlayerCityFounded` or `UnitCityFounded`, and prefer `PlayerCityFounded` when both report the same settlement. The rule covers rival settlements within `adjacent` of our nearest city, so `foreign-city-founded` leaves them alone. Urgency stays at two tiles or less. |
| `foreign-city-founded` | Report any other eligible foreign founding within the reporting period. Require a readable city name and owner, and skip a `UnitCityFounded` duplicate of a `PlayerCityFounded` event. Use `event.stake.place` so a closer founding scores higher. |
| `foreign-building-investment-made` | Require the `CityInvestedBuilding` event for a foreign city with a readable name. Name the building and owner, and suppress the report for a later completion or purchase with the same recorded building name in the reporting window. |
| `foreign-city-growth-milestone`, `foreign-city-defense-completed` | Read growth from same-owner population snapshots and defenses from a `CityConstructed` completion, including a purchase. |
| `besieged-and-starving` | Combine the `besieged` and `starving` shortcuts for an own city. Half damage makes it urgent; default `rearm` waits for a check where the conditions are false. |
| `neighbors-convert` | Group foreign cities by their new majority religion. Require three matches in the `recent` window and raise the score as the group grows. |
| `foreign-city-hardship`, `foreign-city-raises-settlers` | Hardship runs at any distance with a readable leading cause (`famine` or `pillaged`) or the `starving` shortcut. Settler training needs the linked event, a population drop, and positive `foodPerTurn`. |
| `foreign-city-flips`, `foreign-city-liberated`, `foreign-occupied-city-resists` | Report ownership changes from `CityFlipped` and `PlayerLiberated`. When a same-turn capture covers the same transfer, let `nearby-city-captured` print one account instead. Resistance needs occupied status and positive `resistanceTurns`. |
| `capital-moved`, `our-capital-falls` | A change in the seat of government is notable. The conquest of our capital is an urgent crisis. If both happen, each event gets its own story. |
| `foreign-city-takes-heavy-damage` | Compare non-enemy foreign cities' hit points before and after they cross half damage. The war variant needs a known war involving the owner; damage alone supports the neutral report. |

## National affairs

| Rule | What to borrow |
| --- | --- |
| `capital-outgrown` | A world rule compares the population of the capital with other own cities. It can name several cities tied for largest. |
| `technology-leader-changes` | Compare ranks at the cutoff and at the start of the `short` window. The highest readable research count can have several leaders. See the [science triggers](../../../../../../vox-agents/newspaper/triggers/science.json). |
| `our-wonder-completed`, `our-national-wonder-completed` | The world wonder rule reads `event.worldWonder` and falls back to `city.wonders` when neither wonder flag is recorded. The national wonder rule requires `event.nationalWonder` and reports only completions in our cities. See the [culture triggers](../../../../../../vox-agents/newspaper/triggers/culture.json). |
| `world-wonder-race-lost` | Pair a foreign world wonder completion with our city's production from before the completion turn. An unknown builder keeps an anonymous name. |
| `our-great-work-created`, `great-works-added` | Count each named creation once against the observed gains across our cities. Report any gains left over, such as artifacts. The creation hook gives no destination. |
| `scripted-event-choice` | Report what was chosen, not the outcome. A choice with `mayFail` may have failed its roll after the hook fired. |
| `state-religion-dropped` | Report when `PlayerSecularizes` says a known civilization dropped its state religion. Stock Vox Populi does not fire this hook. A Lua mod can trigger it through `SetHasSecularized`. |
| Victory Watch | Each milestone compares the latest [victory progress](facts.md#victory-progress) reading with `before` and has separate domestic and foreign templates. Science watches Apollo and more than half the spaceship parts. Domination watches more than half the original capitals and exactly one left. Culture watches influence over more than half the other living majors and exactly one left. Diplomacy watches more than half the votes needed and enough starting delegates to meet the full threshold. When a civilization crosses both numerical milestones in one reading, the paper reports the one closer to victory. |
| `civilization-obituary`, `civilization-restored` | The obituary reads `game.world.civilizationObituaries`. When the civilization holds a city again, the first liberation in the reporting window after a printed obituary supplies the restoration story in place of an ordinary liberation story. |

## Foreign affairs and war

The paper can combine selected reports about formal city-state alliances gained or lost by the receiver. The roundup lists each change in order and names a city-state's new ally when the reader knows who it is. Friendship changes and alliances among other civilizations still run on their own.

| Rule | What to borrow |
| --- | --- |
| `city-state-ally-defects`, `city-state-ally-lost` | Separate a city-state switching from us to a rival from a city-state becoming unallied. The latter requires the explicit no-ally ID in `SetAlly`. See the [city-state triggers](../../../../../../vox-agents/newspaper/triggers/city-states.json). |
| `first-contact`, `city-state-protection-buyouts-and-gifts` | Use the meeting story when our team meets a named city-state and receives its welcome gift on the same turn. A welcome gift can still supply a story when the meeting is missing. |
| `city-state-quest-countdown-disappeared` | Compare two quest readings for a future countdown that is no longer listed. Use the previous quest terms when readable, and skip a date change if the same objective is still listed. See [quest facts](facts.md#quest-deadlines-and-cultural-influence). |
| `war-advantage-stalls` | Look for a score of at least 25 in the `long` window, then use `held` to require a continuous stretch of `short` turns within five points of the current score. `repeat: medium` allows a follow-up after 20 Standard turns. |
| `war-turns-against-us` | Use `pair.other.stake.front` to weigh the opponent's proximity, the war score, and war weariness. |
| `trade-partner-lost` | Read `game.trade.lostPartners`. The snapshots establish the loss; recorded plunder or a declaration of war between the two readings raises the tier and explains it. See [trade partner share](facts.md#trade-partner-share). |

### A nearby offensive outranks a distant one

In [`enemy-front-posture-offensive`](../../../../../../vox-agents/newspaper/triggers/war-fronts.json), find the latest shift to an offensive posture during the reporting period and check that the city belonged to a wartime opponent when it happened. Give the shift the `notable` tier and use [`city.stake.place`](constants.md#stakes). It scores 65 at a city six tiles from our nearest city and 52 at 100 tiles.

`active-war-zone-analysis` can cover a front even when its posture has not changed. It needs at least two observed units on each side in the same zone, excluding settlers, workers, religious units, and great people. It leaves 20 Standard turns between published updates at the same city. Use the counts to describe the sighting; fighting strength also depends on factors such as position and support.

### Vassals follow their master to war

`vassals-join-war` names the participants whose reason for joining is inferred as `vassal`. It rates a war involving the receiver above a foreign war and marks it urgent when the receiver is the target. See [war and peace inference](war-and-peace.md).

## Agreements and great people

| Pattern | What to borrow |
| --- | --- |
| [Agreement rules](../../../../../../vox-agents/newspaper/triggers/agreements.json) | Deal rules share `partner`, `weGive`, `weGet`, `dealTerms`, `direction`, `angle`, `headlineTerms`, `extrasWeGive`, `extrasWeGet`, `bundled`, and `extraTerms`. The headline clauses set the kind and tier; the extras print as added terms. |
| `defensive-pact-deal` | The angle follows the extras: `they-paid`, `we-paid`, `traded` or `even`. When the pact was already active on the prior turn, `renewed` selects a renewal report that still prints `extraTerms`. Friendship and open borders use the same value. |
| `defensive-pact-signed`, `open-borders-granted`, `open-borders-received` | State rules for a pact or a border grant created outside a deal. Each defers to a deal story that covers the change, and the shared templates use `triggerMatch: "any"`. |
| `accord-deal` | Several headline clause types of equal rank. `headlineTerms` names them, and `dealTerms` prints both sides' full terms. |
| `resource-deal` | The trade templates choose copy based on `resourceKind`: `luxury`, `strategic` or `null` when a headline resource is unclassified. |
| `gold-deal` | A deal with only money clauses has no extras. Its `angle` is `even`, `gave` or `received`. |
| [Named great people](../../../../../../vox-agents/newspaper/triggers/culture.json) | Births, final acts and combat deaths can name Great People from civilizations we have met. Our named great work takes precedence over our great person expenditure on the same turn. A death gets its own story when the kill and lethal capture identify the same unit and its creation records a name. Combat roundups still count the casualty by unit type. |

See [event facts](facts.md#event) for the fields that supply this copy.

## Congress

The [Congress rules](../../../../../../vox-agents/newspaper/triggers/congress.json) and [templates](../../../../../../vox-agents/newspaper/templates/congress.json) cover sessions, new motions, and vote results. Session previews use `game.congress`; reports on new motions use `game.congress.newProposals`.

Vote reports use the public `ResolutionResult` event. Print `measure` when naming a motion: it can add a choice such as `Open Door: Prague` and falls back to the base resolution when the record can't identify the choice. The newspaper uses player identities known at the vote or a matching proposal on the agenda recorded before the vote. On repeal, the proposer is the sponsor of the repeal. A sphere's original holder can appear in the recorded measure name. When a recorded victory confirms that a ballot ended the game, the victory copy takes the place of the ordinary vote report.

## Probe catalogue examples

From the repository root, add `--config vox-agents/newspaper/probes` to a fresh replay. The [probe rules](../../../../../../vox-agents/newspaper/probes/triggers/probes.json) and [templates](../../../../../../vox-agents/newspaper/probes/templates/probes.json) exercise authoring features with controlled facts.

### An opinion piece on city unhappiness

`probe-culture-opinion` matches an own city when boredom is its largest recorded unhappiness cause and is at least 2. The subheadline prints the value, the byline names a correspondent in the city, and the Opinion page collects the piece if it prints off the front page.

### A spy's view of a foreign city

`probe-spy-city-profile` needs both a recorded own spy in a foreign city and a positive boredom reading. The spy roster supplies presence, and the city record supplies the cause. A visible foreign city exposes its detail fields, so the spy adds score rather than access. The story cites the city observation that supplied the cause. See [covert presence and roster points](facts.md#covert-presence-and-roster-points).

### An inbound diplomat

`probe-inbound-diplomat` reads the two rosters separately. The foreign diplomat must be recorded at our capital, and our diplomat must be recorded as absent from theirs. A hidden or ambiguous reading cannot qualify.

### A foreign policy briefing

`probe-foreign-policies` requires our diplomat abroad and readable policy names. A visible major exposes its policy names without the diplomat, so the probe exercises the presence fact alongside the names. It picks one branch from the latest tier with names, favoring ideologies. Turn and player ID pick one deterministically when several qualify. A specific adoption still needs a readable `PlayerAdoptPolicy` event.

### A retraction after a printed peace

`probe-retraction` uses `printed('probe-peace', pair)` to look up a peace report about the current war opponent. It checks that the lookup returned an article before testing whether it printed within `short` turns.

### A rare piece after a quiet spell

`probe-quiet-spell` requires a previous issue and a gap of at least `medium` turns. Its `chance: 0.25` lets later eligible checks try again after a failed draw. For a fixed milestone, `probe-hundredth-issue` tests for 99 issues already in print.
