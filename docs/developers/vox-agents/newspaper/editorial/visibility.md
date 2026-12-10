# News visibility

The Vox Deorum newspaper reports for one player, the **receiver**. Contact lets the paper name a civilization. Some events also require recorded access or sight of a city or unit. Each subject gets an **access grade** that changes the story's score and how exactly it is told.

MCP decides admission and grades in `mcp-server/src/newspaper/`: the contract in `contracts/evidence.ts`, the policy in `evidence/projection.ts` and the grade in `visibility/access.ts`. It reads the [access recorded per player](../../../mcp-server/knowledge/overview.md#visibility-the-fog-of-war), where `0` is none, `1` is basic and `2` is detailed. Vox Agents turns the result into [facts](triggers/facts.md#visibility-and-subject-access).

```mermaid
flowchart TD
    E["Recorded event"] --> P{"Private type?"}
    P -- yes --> PR["Source or target only"]
    P -- no --> N{"Names a civilization?"}
    N -- no --> R["Needs recorded event access"]
    N -- yes --> M{"Any named civilization met?"}
    M -- yes --> A["Apply the event's access rules and anonymize unmet subjects"]
    M -- no --> T{"Teaser type?"}
    T -- yes --> TE["Anonymous teaser"]
    T -- no --> D["Dropped"]
```

## What the editor receives

**Met** means the receiver's recorded access to a civilization's national summary was above 0 on the date in question. An event uses the latest summary as of its own turn, so later contact never admits older news.

| Evidence | Rule | Source |
| --- | --- | --- |
| Event naming a met player or a team with at least one met member | Most need only contact. Promotions, upgrades, first-contact city-state gifts, `PlayerGifted` and city celebrations ending also need recorded event access. | `projectNewspaperEvent` |
| Event naming only unmet civilizations | Dropped, except the four [teasers](#anonymity-and-teasers). | `projectTeaser` |
| Event naming no civilization, or only barbarians | Needs recorded event access of 1 or 2, for example a population change at a plot. | `projectNewspaperEvent` |
| Barbarian camp founded | Published only if the receiver had current sight of the plot when the camp appeared. Gives coordinates without owner or city labels. | `event-visibility.lua`, `projectNewspaperEvent` |
| Unit promotion or upgrade | Only the receiver's own promotions are reported. Outside the owner's team, an upgrade requires sight of at least one unit, and the paper names only the units individually seen. A hidden carrier conceals both units while the cargo link moves from one to the other. Old local unit IDs do not establish a unit's identity. | `event-visibility.lua`, `projectNewspaperEvent` |
| `PlayerGifted` | Only the giver's team can read gifts to a city-state. Other players may see a new improvement on the tile without learning who paid for it through the gift event. | `event-visibility.lua`, `projectNewspaperEvent` |
| Scripted city and empire events | Starts, private choices and choices that roll for success reach only the owner. A world choice without a roll also reaches players who had met the owner by that turn. Spy missions, counterspy choices and the player choices they trigger stay out of scripted reports. A city name needs a dated observation that matches the recorded owner. | `projectNewspaperEvent` |
| City celebration ending | The city name needs a dated observation that matches the recorded owner. | `projectNewspaperEvent` |
| `EspionageResult`, `ElectionResultSuccess`, `ElectionResultFailure` | Private: an operation reaches its source and an eligible target, and an election reaches the affected player. | `projectEspionageEvidence` in `espionage-operations.ts` |
| World Congress outcome | Public to every receiver. Unmet proposers and player choices are anonymous. A met player choice is published by name. If the decision type is unknown, the choice is withheld. | `projectPublicResolution` |
| World Congress agenda | Public, but dated contact applies on the observation's turn: a proposal by an unmet civilization is left out, and so is a proposal or active resolution whose title names one. | `withoutUnmetCongressNames` in `congress.ts` |
| Domination and science victory progress | Standings and contenders are kept only for uniquely resolved majors known at the observation and cutoff. Domination gives a capital count and percentage; the recorded capital names stay private. | `projectVictoryProgress` |
| Civilization snapshot | Readable for any met civilization, including policy names, military unit counts and strength. Deal lists keep known partners and drop deals that name an unmet civilization. Current research, science and faith per turn, trade routes and military supply stay with the receiver's team. | `projectNewspaperPlayer` |
| City snapshot | Needs a revealed plot (recorded access 1 or 2), then gives the full record: production, yields, buildings and unhappiness causes. | `projectNewspaperCity` |
| Relationships | Kept for targets that resolve to one met player. | `projectNewspaperDiplomacy` |

## Anonymity and teasers

`newspaperAnonymousSubject` replaces the ID of each unmet civilization in an admitted event. The event also drops that civilization's city IDs and labels. A partially known team lists its met members and one anonymous entry for each unmet member. It keeps its team ID if every member is met or if the receiver has met the player whose slot matches the team ID. Rules can use [`nameOf`](triggers/facts.md#access-grade-facts) to turn an anonymous subject into a phrase such as "a distant empire".

A capture or flip from an unmet former owner at an unrevealed plot loses every city label and city ID, because a city-state's capital bears its name. For example, the Shoshone may capture "a capital" from "a distant empire". If the receiver reveals Cape Town before the edition, the editor can link the capture to the now visible city by position.

A **teaser** is an event whose named civilizations are all unmet. It keeps only the fields below and is graded `rumor` from the `unmet` source. The stock rules and their rumor templates live in `field-notes.json`.

| Event | Teaser when | Field kept | Stock rule |
| --- | --- | --- | --- |
| `CityConstructed` | The building is a world wonder. Corporation headquarters are excluded. | Building name, plus `worldWonder` if confirmed by the catalog | `distant-wonder-rumor` |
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
| City or location | `revealed` | The city is revealed, or the event records access 1 and the recorder grants that level only for a revealed tile | `coarse` | -3 |
| Event location | `unrevealed` | No revealed city or recorded plot access establishes the location | `rumor` | -10 |
| Event | `public` | A World Congress outcome | `exact` | 0 |
| Event | `unmet` | A teaser | `rumor` | 0 |

A team takes the best grade among its met members. An event takes the best grade among its met subjects and its location, and keeps the location grade separately. A founding uses a city observed at the same plot on the founding turn, under the founder's ownership. Agreements and embassies come from the receiver's own summary. Event grades use the diplomat roster from before the event turn.

The grade has three effects in Vox Agents:

| Effect | How |
| --- | --- |
| Score | Rules add `access.score`, directly or through the [place stakes](triggers/constants.md#stakes). |
| Level of the story | An event or city story is told at its subject's level, and a combined story at the least exact level among the stories it combines. Other stories are exact unless the rule sets [`access`](triggers/overview.md#trigger-entries). |
| Wording | [Coarse words and the rumor voice](editorial.md#access-levels-in-print) replace exact figures and plain reporting. |

## Foreign deals

A `DealMade` event is admitted when the receiver has met a signer. `copyDealTerms` adds text, clauses and duration only when the receiver has met both signers and every member of every team a third-party clause names. Free text also needs a structured clause list: a term such as "Declare War on Zulu" could otherwise name an unmet civilization. Resource and technology clauses use catalog names when available. `dealTermsGrade` grades the terms separately:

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
- Without a game catalog, `guessWorldWonders` in `queries.ts` uses buildings listed as wonders at exactly one plot through the cutoff. This can mistake the first copy of a national wonder for a world wonder.
- The capital teaser reads the capture's current capital flag, because the recording has no original capital flag.
- An event that names no civilization still needs recorded access from `event-visibility.lua`.
- For events that broadcast to met players, such as `ReligionFounded` and `NuclearDetonation`, a recorded access of 1 can mean contact alone. The plot needs separate evidence to receive a revealed grade.
- A revealed city owned by an unmet civilization keeps its name, and its owner is anonymous.

## To revisit

- Decide whether fog should freeze a city at its last sighting, so a city scouted ten turns ago does not report today's production.
- Fix the ordinary report's `DiplomatPoints` collector. `get-player-summary.lua` expects `CityOwner`, a field `CvLuaPlayer::lGetEspionageSpies` does not return, so the map stays unset. The newspaper reads the spy roster instead.

The newspaper matches the recorded `Spies` roster to known players and cities. The points set the newspaper's [access grade](#access-grade): 200 diplomat points at a capital make that civilization's news exact, and 800 points at either signer's capital, read before the deal turn, make the terms of a foreign deal exact. No threshold decides whether an event is reported. Spending can drop the recorded balance below a threshold even when the game still grants the bonus. Missing or ambiguous roster matches stay unknown.
