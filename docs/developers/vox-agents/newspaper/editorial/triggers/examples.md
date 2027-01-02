# Newspaper trigger examples

Start with the settler **overlay**, a folder of files that changes stock catalogue entries by ID. Then borrow a pattern below and check that your replay has the facts it needs.

## A city shrinks after sending settlers

Stock [`settler-departure`](overview.md#a-first-example) requires an own city with a population drop over the `recent` window, a qualifying `CityTrained` event within that window and since the last issue, and positive food income. The rule uses the unit list when the event has no recognized unit category. To give capitals and large cities more weight, save this as `<overlay>/triggers/cities-settlement.json`:

```json
[
  {
    "id": "settler-departure",
    "adjust": ["city.stake.place", "10 * lost"]
  }
]
```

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

Run a [fresh replay](../replay.md#iterate-on-a-rule-or-overlay) with `--config <overlay>` and look for a qualifying capital that shrank from 8 to 6. Its modified **importance** is 73: 45 routine points + 8 for the capital + 20 for the drop. The trigger audit should show both adjustments. Importance feeds rank; other eligible stories still compete for the available slots. The overlay keeps the neutral variant's condition and city link, so check which variant was selected if the report prints.

## Cities and borders

For a change within the same city, compare two snapshots under the same owner. In the [stock ownership rules](../../../../../../vox-agents/newspaper/triggers/cities-ownership.json), `city-puppet-annexed` and `neighbor-puppet-annexed` require a former puppet that is now occupied and no longer a puppet. A different owner rules out that comparison. Check both snapshots in the audit and browse the [city triggers](../../../../../../vox-agents/newspaper/triggers/) for other changes.

For two dated events that tell the same story, check identity and order. Stock [`foreign-building-investment-made`](../../../../../../vox-agents/newspaper/triggers/cities-construction.json) reads an investment in a named foreign city whose owner matches the event's player. A later `CityConstructed` record for the same player, city and building suppresses the investment, including a completion or purchase with a higher event ID on the same turn. In replay, compare a matching completion with one for a different building.

The [project rules](../../../../../../vox-agents/newspaper/triggers/field-notes.json) use `event.player` to identify the builder even when the city is hidden. If Brazil completes the Manhattan Project in an unrevealed city, `foreign-city-project-completed` names Brazil in international news. Our projects go to `city-project-completed`, except for Public Works. Only our own Public Works completions appear, as routine city news under `public-works-completed`.

## National affairs

In [`cities-share-grievance`](../../../../../../vox-agents/newspaper/triggers/cities-civic.json), a shared complaint can coexist with high national happiness. The group names a city with negative local happiness when it can, and reports every member in balance only if all have readable, nonnegative figures. Repeat rules can exclude cities, so the count describes the group.

The [treasury rules](../../../../../../vox-agents/newspaper/triggers/economy.json) compare the earlier reserve and deficit. A treasury with 120 gold losing 10 per turn has 12 turns left. It could have gained six turns by halving its deficit from 20 or by doubling its reserve from 60. The second case leaves the original rate of loss intact. When a new deficit follows another reported within `long`, the paper can refer to the earlier issue using `sinceDeficitTurns`.

Stock [`technology-leader-changes`](../../../../../../vox-agents/newspaper/triggers/science.json) compares research standings over `short` (10 Standard turns). The current first-place major must have ranked below first at the earlier boundary, and at least two majors must have readable counts now. A civilization can move into a tie for first. In replay, check the previous rank and whether the story reports a tie.

Stock [`civilization-obituary` and `civilization-restored`](../../../../../../vox-agents/newspaper/triggers/politics.json) separate a loss of the last city from a return. A restoration needs a published obituary, evidence that the civilization holds a city again, and the first matching `PlayerLiberated` event in the reporting window after the obituary. Check that the restoration takes the place of an ordinary liberation report. A city count or liberation record supports the change in status; an explanation such as a governor's decision needs its own evidence. See the [culture rules](../../../../../../vox-agents/newspaper/triggers/culture.json) for wonders and cultural milestones.

The rest of the [economy rules](../../../../../../vox-agents/newspaper/triggers/economy.json) read only our own figures:

- Output stories fire when gold, science, culture, faith or combined city production per turn passes 50, 100, 250, 500, 1,000, 2,500 or 5,000. A jump from 90 to 260 science reports the 250 milestone. After one prints, the same rule waits `medium` turns, so a second milestone reached in that time is not reported.
- `production-milestone`, `workshop-city-changes` and the production half of `national-output-slumps` need a reading for every city we hold, and every city from the earlier reading must still be ours. After losing a city they stay silent, since the change would come from the lost city. `national-output-slumps` tracks science and production separately, so a fall in one can print right after a fall in the other.
- `workshop-city-changes` compares our top producer with the one at the last issue.
- Resource stories fire on a change since the last issue. `strategic-resource-secured` skips a supply that a recorded deal brought us. Iron we export does not hide a new domestic source.

Stock Vox Populi does not emit `PlayerSecularizes`. To exercise [`state-religion-dropped`](../../../../../../vox-agents/newspaper/triggers/religion.json) in a replay, use a recording from a Lua mod that calls `SetHasSecularized(true)` for a known major civilization.

## State of the world

The [world rules](../../../../../../vox-agents/newspaper/triggers/world.json) read [`game.world`](facts.md#world-history) and visible cities. Their copy says "known", since the paper cannot see civilizations we have not met. They count civilizations through `game.world.livingMajors`, which leaves out the eliminated ones.

| Rule | Check in replay |
| --- | --- |
| `first-war-seen` | The incident matches `game.world.firstWarSeen` by turn `long`, while loaded history still reaches the start. A war with a city-state can come first and keep the rule silent. The war must still be on. One seen only in the national summaries also counts. It shares a conflict key with `foreign-war-nearby`, so one of them prints. |
| `world-at-war` | At least three wars between known majors, two of them without us, involve half of known majors. City-state wars do not count. |
| `known-world-at-peace` | At least three known majors, a war between majors within `medium`, and none for the last `recent` turns. Each of those wars needs a recorded peace or an eliminated side, so a war that only drops out of our records does not count as peace. |
| `faith-leads-known-world` | One religion holds more than half of at least eight known cities. A city that converted after its last reading does not count for its old religion. While the same religion leads, the story does not repeat. A new leader can print `recent` turns after the last story. |
| `few-civilizations-remain` | Two or three known civilizations still hold a city, each with a readable count, and `civilization-obituary` has already printed. |
| `known-world-leaves-era` | Every living known major has a readable era, and the last of them in an era moved on during the window. Eliminated civilizations are ignored, even if one of them was still in that era. If only an elimination emptied the era, the rule stays silent. |

## Foreign affairs and war

In the [diplomacy rules](../../../../../../vox-agents/newspaper/triggers/diplomacy.json), relations between two other civilizations come from their recorded state. If India and Brazil become friends and sign a pact between issues, the pact story runs alone. If they stop being friends and Brazil denounces India, `foreign-denunciation` covers both. If both denounce each other between issues, one story from `foreign-mutual-denunciation-account` reports both. India's answer in the next issue can print as its own story, with `mutual` set. `foreign-voluntary-vassalage` leaves surrenders to `peace-capitulation`. A vassal that moves straight to another master gets one `foreign-vassal-breaks-free` story that names both, from its own template `foreign-vassal-changes-master-account`.

When a city-state changes sides twice in one reporting period, [`city-state-ally-reversal`](../../../../../../vox-agents/newspaper/triggers/city-states.json) covers the last two changes involving us in one story. For example, Samarkand leaves Japan for Brazil and returns three turns later. Japan reports winning Samarkand back. Brazil reports how briefly the alliance lasted. Changes to different city-states can still share a roundup.

The [war rules](../../../../../../vox-agents/newspaper/triggers/war.json) share `war-balance` so a long war can read differently depending on the score and our own weariness. A score of −30 still favours the enemy, but a move from −45 to −30 lets the paper report an improvement. Missing readings leave the ordinary reports available.

Stock [`first-contact`](../../../../../../vox-agents/newspaper/triggers/diplomacy.json) needs a `TeamMeet` involving our team and a known other party. No gift is required. In the [city-state rules](../../../../../../vox-agents/newspaper/triggers/city-states.json), `city-state-protection-buyouts-and-gifts` suppresses a welcome gift to our team when the same teams have a meeting on the same turn. Without that meeting, the gift may supply its own report. Compare a meeting alone, a meeting plus gift, and a qualifying gift with no recorded meeting.

### A nearby offensive outranks a distant one

Stock [`enemy-front-posture-offensive`](../../../../../../vox-agents/newspaper/triggers/war-fronts.json) finds the latest qualifying transition from a readable posture to `Steamroll` or `Surgical City Strike`. The previous posture must be outside those two, and the city owner must have been at war with us at the observation date.

| Example city distance from our nearest city | Notable base | Distance points | Before access | With `revealed` (-3) |
| --- | --- | --- | --- | --- |
| 6 tiles | 60 | +5 | 65 | 62 |
| 100 tiles | 60 | -8 | 52 | 49 |

With access held fixed at `revealed`, only the distance component of [`city.stake.place`](constants.md#stakes) changes. In replay, check both the dated posture and the place adjustment.

In the same stock file, `active-war-zone-analysis` can fire without a posture change. It needs two eligible units of ours and two of one named major opponent in the same zone. Units across several enemies do not add up to the threshold. The counts exclude settlers, workers, religious units and great people. Published updates for the same city are at least `medium` (20 Standard turns) apart.

### Vassals follow their master to war

Stock [`vassals-join-war`](../../../../../../vox-agents/newspaper/triggers/war.json) needs a named participant whose inferred reason is `vassal`. Check the participant's reason in the [war inference audit](war-and-peace.md) and the urgent flag if the receiver is the target.

## Agreements and great people

In the [stock agreement rules](../../../../../../vox-agents/newspaper/triggers/agreements.json), check whether a deal has readable **headline terms**, the clauses with the highest rank. `accord-deal` covers multiple clause types at that rank, and `headlineTerms` names them. `dealTerms` gives the complete terms. `resource-deal` lets [trade variants](../../../../../../vox-agents/newspaper/templates/trade.json) test `resourceKind` for `luxury` or `strategic`; if a headline resource is unclassified the value is `null`. Compare classified and unclassified deals in the audit before choosing specific wording.

The [culture rules](../../../../../../vox-agents/newspaper/triggers/culture.json) use named creation and other [event facts](facts.md#event) for Great Person stories.

## Congress

Use the public `ResolutionResult` event for outcomes. The [stock Congress triggers](../../../../../../vox-agents/newspaper/triggers/congress.json) bind `measure`, which can print a choice such as `Open Door: Prague` and falls back to the base resolution when the choice is unknown. Vote-time identities or an earlier matching agenda entry can supply names; on repeal, the proposer is the sponsor of the repeal. In replay, check the measure and proposer against the [vote evidence](facts.md#event) and check that confirmed diplomatic victory chooses the victory copy over an ordinary result. The same file covers session previews and new motions.

## Probe catalogue examples

To try optional probes, run a fresh [replay](../replay.md#iterate-on-a-rule-or-overlay) from the repository root with `--config vox-agents/newspaper/probes`. Use the [probe rules](../../../../../../vox-agents/newspaper/probes/triggers/probes.json) and [templates](../../../../../../vox-agents/newspaper/probes/templates/probes.json) with a recording that has the facts below.

### An opinion piece on city unhappiness

`probe-culture-opinion` needs an own city with boredom as the leading unhappiness cause and at least 2 points. Look for the value in the subheadline and the correspondent in the byline. If the piece prints off the front page, look on the Opinion page.

### A spy's view of a foreign city

`probe-spy-city-profile` needs both a recorded own spy and a positive boredom reading in a foreign city. Look for the roster and city observation in the audit. See [covert presence and roster points](facts.md#covert-presence-and-roster-points).

### A possible trade

Try the [trade rule](../../../../../../vox-agents/newspaper/triggers/trade.json) `spare-resources` with two Silk at home and none in Rome. Look for a domestic seller and a foreign buyer in template coverage. Only one can print. Give Rome one Silk and the unnamed home story remains if no other buyer qualifies.

Reverse the holdings to test imports. Below 50 happiness the missing luxury gets the same priority as an import that covers a strategic deficit. At 50, a deficit takes precedence. Check [spare resources](facts.md#spare-resources) for the other priorities.

### An inbound diplomat

`probe-inbound-diplomat` needs a foreign diplomat recorded at our capital and a record that ours is absent from theirs. Compare that case with an unclear roster; a hidden reading cannot establish absence.

### A foreign policy briefing

`probe-foreign-policies` needs our diplomat abroad and readable policy names. Check that it names a branch from the latest recognized tier with names, favoring ideologies. Turn and player ID resolve multiple eligible branches reproducibly.

### A retraction after a printed peace

`probe-retraction` needs a current war opponent with a `probe-peace` article printed within `short` turns. Compare that case with a peace match that never printed; `printed('probe-peace', pair)` only finds published coverage.

### A rare piece after a quiet spell

`probe-quiet-spell` needs a previous issue and a gap of at least `medium` turns. Its `chance: 0.25` repeats the same draw at the same cutoff; an eligible later check can try again. Compare the chance outcome across fresh replays with the same settings. For a fixed milestone, `probe-hundredth-issue` checks for 99 issues already in print.

For a quick stock ID and tier check, run `npm run --silent newspaper:triggers` from the repository root and look for `settler-departure`, `first-contact`, `technology-leader-changes` and `enemy-front-posture-offensive`.
