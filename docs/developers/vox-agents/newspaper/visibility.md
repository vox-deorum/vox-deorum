# News visibility

The Vox Deorum newspaper reports for one player, the **receiver**. It admits any news about civilizations the receiver has met, hides the identity of those it has not met, and attaches an **access grade** that says how well the receiver knows each subject. The grade changes a story's score and how exactly it is told.

MCP decides admission and grades in `mcp-server/src/newspaper/`: the contract in `evidence.ts`, the policy in `projection.ts` and the grade in `access.ts`. It reads the [access recorded per player](../../../../mcp-server/docs/knowledge.md#player-visibility), where `0` is none, `1` is basic and `2` is detailed. Vox Agents turns the result into [facts](triggers/facts.md#visibility-and-subject-access).

```mermaid
flowchart TD
    E["Recorded event"] --> P{"Private type?"}
    P -- yes --> PR["Source or target only"]
    P -- no --> N{"Names a civilization?"}
    N -- no --> R["Needs recorded event access"]
    N -- yes --> M{"Any named civilization met?"}
    M -- yes --> A["Admitted and graded, unmet names anonymous"]
    M -- no --> T{"Teaser type?"}
    T -- yes --> TE["Anonymous teaser"]
    T -- no --> D["Dropped"]
```

## What the editor receives

**Met** means the receiver's recorded access to a civilization's national summary was above 0 on the date in question. An event uses the latest summary as of its own turn, so later contact never admits older news.

| Evidence | Rule | Source |
| --- | --- | --- |
| Event naming a met civilization | Admitted with every field its type lists in `newspaperEventConfigs`. No sight, spy or diplomat is needed. | `projectNewspaperEvent` |
| Event naming only unmet civilizations | Dropped, except the four [teasers](#anonymity-and-teasers). | `projectTeaser` |
| Event naming no civilization, or only barbarians | Needs recorded event access of 1 or 2, for example a population change at a plot. | `projectNewspaperEvent` |
| `EspionageResult`, `ElectionResultSuccess`, `ElectionResultFailure` | Private: an operation reaches its source and an eligible target, and an election reaches the affected player. | `projectEspionageEvidence` in `espionage-operations.ts` |
| World Congress outcome | Public to every receiver. An unmet proposer is anonymous. `congress.ts` and `cultural-influence.ts` read the other public records. | `projectPublicResolution` |
| World Congress agenda | Public, but dated contact applies on the observation's turn: a proposal by an unmet civilization is left out, and so is a proposal or active resolution whose title names one. | `withoutUnmetCongressNames` in `congress.ts` |
| Civilization snapshot | Readable for any met civilization, including policy names, military unit counts and strength. Deal lists keep known partners and drop deals that name an unmet civilization. Current research, science and faith per turn, trade routes and military supply stay with the receiver's team. | `projectNewspaperPlayer` |
| City snapshot | Needs a revealed plot (recorded access 1 or 2), then gives the full record: production, yields, buildings and unhappiness causes. | `projectNewspaperCity` |
| Relationships | Kept for targets that resolve to one met player. | `projectNewspaperDiplomacy` |

## Anonymity and teasers

`newspaperAnonymousSubject` replaces the ID of each unmet civilization in an admitted event. It carries no name or ID, and the event also loses that civilization's city IDs and labels. A capture or flip from an unmet former owner at a plot the receiver never revealed loses every city label and city ID, because a city-state's capital bears its name. For example, met Shoshone taking the unseen capital of an unmet city-state prints as the Shoshone capturing "a capital" from "a distant empire". If the receiver reveals Cape Town before the edition, the editor links the capture to the city by position and the story may name it, as the map then does. In a rule, the link reads only `anonymous`, and [`nameOf`](triggers/facts.md#access-grade-facts) turns it into a generic phrase from `anonymousNames` in `defaults.json`, such as "a distant empire".

A **teaser** is an event whose named civilizations are all unmet. It keeps only the fields below and is graded `rumor` from the `unmet` source. The stock rules and their rumor templates live in `field-notes.json`.

| Event | Teaser when | Field kept | Stock rule |
| --- | --- | --- | --- |
| `CityConstructed` | The building is a world wonder | Building name | `distant-wonder-rumor` |
| `ReligionFounded` | Always | Religion name | `distant-religion-rumor` |
| `CityCaptureComplete` | The city was a capital | Capital flag | `distant-capital-falls-rumor` |
| `NuclearDetonation` | Always | None | `distant-nuclear-rumor` |

## Access grade

Every projected civilization, city and event carries one grade with three parts.

| Part | Values |
| --- | --- |
| **Level** | `exact`, `coarse` or `rumor`, from best to worst |
| **Source** | How the receiver knows the subject, from the table below |
| **Points** | Network points of the diplomat or spy that supplied the grade, when one did |

When several sources apply, `bestGrade` picks the best level, then the source listed first in `newspaperAccessSources`. The score adjustment comes from the [`access` group](triggers/constants.md#access-scores) in `constants.json`.

| Subject | Source | Applies when | Level | Score adjustment |
| --- | --- | --- | --- | --- |
| Civilization | `party` | The receiver or a teammate | `exact` | 0 |
| Civilization | `public` | A met city-state | `exact` | 0 |
| Civilization | `diplomat` | Our diplomat is at its capital | `exact` from 200 points, `coarse` below | `min(10 (diplomatMax), round(points / 80 (diplomatPoints)))`: 0 on arrival, 3 at 200 points, 10 from 760 |
| Civilization | `defensivePact` | We have a defensive pact with it | `coarse` | +5 |
| Civilization | `researchAgreement` | We have a research agreement with it | `coarse` | 0 |
| Civilization | `friendship` | We have declared friendship | `coarse` | 0 |
| Civilization | `embassy` | It granted us an embassy | `coarse` | -5 |
| Civilization | `met` | Contact only | `rumor` | -10 |
| City or location | `party` | A city of the receiver's team | `exact` | 0 |
| City or location | `spy` | Our spy is in the city, or a foreign city is recorded at access 2 | `exact` | `3 (spy) + min(7 (spyMax), round(points / 200 (spyPoints)))`: 3 without points, 10 from 1300 |
| Event location | `sight` | The event's recorded access is 2 | `exact` | +3 |
| City or location | `tradeRoute` | The city is the destination of one of our trade routes | `coarse` | 0 |
| City or location | `revealed` | The plot is revealed | `coarse` | -3 |
| Event location | `unrevealed` | No revealed city stands at the event's plot | `rumor` | -10 |
| Event | `public` | A World Congress outcome | `exact` | 0 |
| Event | `unmet` | A teaser | `rumor` | 0 |

An event takes the best grade among its met civilizations and its location, and keeps the location grade separately. Agreements and the embassy are read from the receiver's own summary. Snapshot grades use the roster at the observation, and event grades use the diplomat roster from before the event turn.

The grade has three effects in Vox Agents:

| Effect | How |
| --- | --- |
| Score | Rules add `access.score`, directly or through the [place stakes](triggers/constants.md#stakes). |
| Level of the story | An event or city story is told at its subject's level, and a combined story at the least exact level among the stories it combines. Other stories are exact unless the rule sets [`access`](triggers/overview.md#trigger-entries). |
| Wording | [Coarse words and the rumor voice](editorial.md#access-levels-in-print) replace exact figures and plain reporting. |

## Foreign deals

A `DealMade` event is admitted when the receiver has met a signer. `copyDealTerms` adds the recorded text, clauses and duration when the receiver has met both signers and every team a third-party clause names. When the structured clause list is missing or empty, any free text is withheld, since text such as "Declare War on Zulu" could name an unmet civilization and no clause can vouch for it. The recorder converts the item types to names through `TradeableItems`, so the third-party check reads names such as `ThirdPartyWar`. `dealTermsGrade` grades the terms separately:

| Terms level | Source | Applies when |
| --- | --- | --- |
| `exact` | `party` | The receiver or a teammate signed |
| `exact` | `diplomat` | Our diplomat at either signer's capital has 800 points, from the roster before the deal turn |
| `coarse` | `diplomat` or `embassy` | Our diplomat there has fewer points, or a signer granted us an embassy |
| `rumor` | `met` | Otherwise |

At a `coarse` or `rumor` terms level, the figures in the printed terms become coarse words.

| Foreign deal | Stock story |
| --- | --- |
| Peace treaty | `peace-concessions` in `war.json` names the concessions from the matching deal. The peace incident carries the deal's terms grade as `incident.access.terms`, so concession figures print as coarsely as the terms are known. Without readable terms, the plain peace story from `MakePeace` runs. |
| Third-party war or peace pledge | `third-party-war-deal` and `third-party-peace-deal` in `diplomacy.json`, scored by the terms grade. |
| Defensive pact | `foreign-defensive-pact-deal` reports the deal. `foreign-defensive-pact` covers a pact seen only as a relationship change. |
| Research agreement | `foreign-research-agreement` in `diplomacy.json`. |
| Any other deal, such as resources, gold, technologies, maps or open borders | `foreign-treaty-obtained` in `espionage.json` prints what each side gives, scored by the terms grade. Only exact terms allow copy that claims the paper holds the full text. |

`classifyDeal` in `vox-agents/src/newspaper/editorial/facts/deal.ts` reads the clauses of a foreign deal and recognizes a peace treaty. It reserves the headline, tier and angle for deals the receiver signs. See [war and peace](triggers/war-and-peace.md) for how the editor matches settlements.

## Known limits

- A city snapshot never gets the `sight` source. `getCityVisibility` in `get-city-information.lua` records access 1 for a revealed plot whether it is fogged or in view.
- A world wonder is detected as a building that the recorded `Wonders` lists place at exactly one plot (`readWorldWonders` in `queries.ts`). Those lists include national wonders, so the first national wonder of its kind can set off the wonder teaser, for example Circus Maximus or Grand Temple.
- The capital teaser reads the capture's current capital flag, because the recording has no original capital flag.
- An event that names no civilization still needs recorded access from `event-visibility.lua`.
- A revealed city owned by an unmet civilization keeps its name, and its owner is anonymous.
- An active World Congress resolution that names an unmet civilization by its adjective is kept, for example "Siamese Sphere of Influence: Sokoto". The recording keeps only the short name, such as "Siam", and active resolutions record no proposer.

## To revisit

- Decide whether fog should freeze a city at its last sighting, so a city scouted ten turns ago does not report today's production.
- Fix the ordinary report's `DiplomatPoints` collector. `get-player-summary.lua` expects `CityOwner`, a field `CvLuaPlayer::lGetEspionageSpies` does not return, so the map stays unset. The newspaper reads the spy roster instead.
