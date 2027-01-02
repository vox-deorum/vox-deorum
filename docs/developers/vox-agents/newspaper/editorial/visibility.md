# News visibility

Use this page to trace why an event, name or figure reached a paper. The **receiver** is the player the paper is written for. MCP applies the receiver's visibility rules to recorded evidence, including which fields to withhold. Vox Agents builds [facts](triggers/facts.md#visibility-and-subject-access) from that evidence, then [selects stories](editorial.md#developments-selection-and-continuity) and decides how exactly to tell them.

A paper may report more than the game's screens show when a concrete source, such as a trade route, an agent or an embassy, explains the access and the report is useful to the player.

```mermaid
flowchart TD
    E["Recorded event"] --> K{"Event policy"}
    K -->|Congress outcome| P["Public, with names checked"]
    K -->|Spy operation| S["Source or eligible defender"]
    K -->|Election result| L["Affected player only"]
    K -->|"Capital link, blockade or monopoly"| O["Owner only"]
    K -->|Other configured event| C["Check event guards and contact"]
    C --> A["Admit, keep a teaser, or drop"]
```

## What the editor receives

**Met** means the receiver's [recorded access](../../../mcp-server/knowledge/overview.md#visibility-the-fog-of-war) to a civilization's national summary was above 0: `0` is none, `1` is basic and `2` is detailed. Events use the latest summary as of their own turn. A later meeting never changes that contact check.

| Evidence | Rule | Source |
| --- | --- | --- |
| World Congress outcome | The outcome reaches every receiver. Unmet proposers and player choices are anonymous; met player choices are named. An unknown decision type leaves the choice out. | [Event projection](../../../../../mcp-server/src/newspaper/evidence/projection.ts) |
| Spy operation (`EspionageResult`) | Private to the spy's owner and, for a result other than `Undetected`, the defender if a later `PlayerDoTurn` marks that player's turn on the same or next turn and no matching city capture, razing or flip intervenes. The defender learns the source only for `Identified` or `Killed`. | [Espionage projection](../../../../../mcp-server/src/newspaper/evidence/espionage-operations.ts) |
| Election result (`ElectionResultSuccess`, `ElectionResultFailure`) | Private to the affected player. The recorded influence change must be readable, and a failed result also needs a valid spy ID. | [Espionage projection](../../../../../mcp-server/src/newspaper/evidence/espionage-operations.ts) |
| One copy short of a monopoly | Only the receiver's own full-access checkpoints for revealed resources. Neither teammates nor other players see the preview. Even the owner's `get-players` report omits it. | [Newspaper evidence query](../../../../../mcp-server/src/newspaper/evidence/queries.ts) |
| Capital link, blockade or monopoly change (`CityCapitalConnectionChanged`, `CityBlockadeChanged`, `ResourceMonopolyChanged`) | Private to the player the event names, who also needs recorded event access. Teammates and civs that can see the city get nothing, in current news and history alike. City changes use the city name recorded with the event. | [Visibility recorder](../../../../../mcp-server/lua/event-visibility.lua), event projection |
| Other configured event naming a met player or a team with a met member | The event also has to pass its own guards. Promotions, upgrades, first-contact city-state gifts, `PlayerGifted`, and city celebrations ending also need recorded event access. | [Event projection](../../../../../mcp-server/src/newspaper/evidence/projection.ts) |
| Event naming only unmet civilizations | Dropped unless it qualifies as one of the four [teasers](#anonymity-and-teasers). | Event projection |
| Event naming no civilization, or only barbarians | Needs recorded event access of 1 or 2, for example a population change at a plot. | Event projection |
| Barbarian camp founded | Admitted only at recorded access 2 (sight) with usable plot coordinates. The record gives coordinates without owner or city labels. | Event projection |
| Land grab | Requires recorded event access. The paper names the former and new owners only if it knew both at the time. | Event projection |
| Ancient ruins and Maya Long Count | Only the player's own discoveries and calendar changes reach the paper. A ruins bonus needs a recorded `GoodyKey`. | Event projection |
| Diplomatic mission, city-state embassy, unique improvement or promotion | Only the receiver's own completions and promotions are admitted. The game catalog must identify the improvement as unique to the builder. | Event projection |
| Unit upgrade | Outside the owner's team, at least one unit must have been seen and only units seen individually can be named. The recorder hides both units from a viewer who cannot see their carrier as the cargo link moves. Old local unit IDs do not establish identity. | [Visibility recorder](../../../../../mcp-server/lua/event-visibility.lua), event projection |
| `PlayerGifted` | Only the giver's team can read the gift event. Other players can see a new improvement without learning who paid for it. | Visibility recorder, event projection |
| Scripted city and empire events | Starts, private choices, and choices that roll for success reach only the owner. A world choice without a roll also reaches players who had met the owner. Spy missions, counterspy choices, and their player choices stay out. Scripted events and celebration endings name the city only with a dated observation matching the owner. | Event projection |
| World Congress agenda | Public. On the observation's turn, leave out proposals by unmet civilizations and proposals or active resolutions whose titles name them. | [Congress projection](../../../../../mcp-server/src/newspaper/evidence/congress.ts) |
| Victory progress | Standings and any named contenders must resolve to unique majors known at the observation and cutoff. Domination gives capital counts and percentages while keeping capital names private. Science gives Apollo and spaceship parts progress. Culture gives how many civilizations each major is influential over and how many it needs; diplomacy gives delegates and votes needed. | [Victory projection](../../../../../mcp-server/src/newspaper/evidence/victory-progress.ts) |
| Civilization snapshot | A met major's basic record can include policy names, military unit counts and strength. Current research, the next-policy countdown, science and faith per turn, trade routes and military supply require detailed access for the receiver, normally their team's records. Deal lists keep uniquely known partners and omit deals naming unmet civilizations. | Event projection, [shared national field rules](../../../../../mcp-server/src/knowledge/helpers/report-projection.ts) |
| City snapshot | Recorded access 1 or 2 admits recorded production, yields, buildings and unhappiness causes. A revealed plot is enough; see [fog limits](#known-limits). | Event projection |
| Relationships | Targets must resolve to a single met player. | Event projection |

## Anonymity and teasers

An admitted event uses an anonymous marker for each unmet civilization and drops that civilization's city IDs and labels. A partially known team lists its met members and one anonymous entry per unmet member. It keeps the team ID only when all members are met or when the receiver has met the player whose slot matches the team ID.

When a capture or flip takes an unrevealed city from an unmet civilization, MCP drops every city label and ID from the event. A city-state capital's name could otherwise reveal its former owner.

For example, an event naming a two-member team lists the Shoshone and one anonymous teammate if the receiver has met only the Shoshone. If the Shoshone capture an unrevealed capital, the story can call its unmet former owner “a distant empire” through [`nameOf`](triggers/facts.md#access-grade-facts). If the receiver reveals Cape Town by the edition cutoff, the editor can link the capture to that city by position when the recorded ownership still matches.

A **teaser** keeps an event about entirely unmet civilizations with a `rumor` grade from the `unmet` source. The [stock teaser rules](../../../../../vox-agents/newspaper/triggers/field-notes.json) get only these details beyond anonymous subjects:

| Event | Teaser when | Detail kept | Stock rule |
| --- | --- | --- | --- |
| `CityConstructed` | The building qualifies as a world wonder; corporation headquarters are excluded | Building name and the `worldWonder` flag if confirmed by the catalog | `distant-wonder-rumor` |
| `ReligionFounded` | Always | Religion name | `distant-religion-rumor` |
| `CityCaptureComplete` | The city was a capital | Capital flag | `distant-capital-falls-rumor` |
| `NuclearDetonation` | Always | None | `distant-nuclear-rumor` |

## Access grade

An **access grade** records a level (`exact`, `coarse` or `rumor`, from most to least exact), a source (how the receiver knows it), and any supplied spy or diplomat network points. When several grades apply, MCP takes the most exact level, then the first source in the [contract's preference order](../../../../../mcp-server/src/newspaper/contracts/evidence.ts).

| Subject | Source | Applies when | Level |
| --- | --- | --- | --- |
| Civilization | `party` | The receiver or a teammate | `exact` |
| Civilization | `public` | A met city-state | `exact` |
| Civilization | `diplomat` | The receiver's diplomat is at its capital | `exact` from 200 points, `coarse` below |
| Civilization | `defensivePact` | The receiver has a recorded defensive pact with it | `coarse` |
| Civilization | `researchAgreement` | The receiver has a recorded research agreement with it | `coarse` |
| Civilization | `friendship` | The receiver has a recorded declaration of friendship with it | `coarse` |
| Civilization | `embassy` | It granted the receiver an embassy | `coarse` |
| Civilization | `met` | Contact only | `rumor` |
| City or event location | `party` | A city of the receiver's team | `exact` |
| City or event location | `spy` | The receiver's spy is in a recorded visible city, or a foreign city is recorded at access 2 | `exact` |
| Event location | `sight` | The event's recorded access is 2 | `exact` |
| City or event location | `tradeRoute` | The city is the destination of a recorded trade route from the receiver | `coarse` |
| City or event location | `revealed` | A revealed city or event access 1 that specifically indicates a revealed plot | `coarse` |
| Event location | `unrevealed` | Neither a revealed city nor recorded plot access establishes the location | `rumor` |
| Event | `public` | A World Congress outcome | `exact` |
| Event | `unmet` | A teaser | `rumor` |

In the [grade rules](../../../../../mcp-server/src/newspaper/visibility/access.ts), a team takes its best met member's grade. An event under the contact rules takes the best grade among its known subjects and location. It also keeps the location grade separately. A founding uses a city observed on the founding turn at that plot under the founder. Agreements and embassies come from the receiver's own summary. Event grades use the diplomat roster from before the event turn.

| In the editor | Effect |
| --- | --- |
| Score | Changes only when an authored adjustment uses `access.score`, directly or through a stake. See [access scores](triggers/constants.md#access-scores) for the arithmetic. |
| Story level | Each participating rule can set its level with [`access`](triggers/overview.md#trigger-entries). By default events and cities use their grade and other subjects are exact; groups take the least exact of their members. A candidate takes the least exact level of its rules, and a combined story takes the least exact level of its stories. If it includes deal terms, their level is also limited by the grades of the other terms or stories. |
| Wording | [Access levels in print](editorial.md#access-levels-in-print) explains when figures become coarse words and when copy uses the rumor voice. |

## Foreign deals

A `DealMade` event needs contact with one signer. Its terms (text, clauses and duration) need contact with both signers and everyone named by the structured clauses, including every member of any third-party team. Free text also requires a structured clause list: “Declare War on Zulu” could otherwise name an unmet civilization. Resource and technology clauses use catalog names when available.

| Terms level | Source | Applies when |
| --- | --- | --- |
| `exact` | `party` | The receiver or a teammate signed |
| `exact` | `diplomat` | A diplomat at either signer's capital had at least 800 points in the receiver's roster before the deal turn |
| `coarse` | `diplomat` or `embassy` | A diplomat there had fewer points, or a signer granted the receiver an embassy |
| `rumor` | `met` | Otherwise |

A foreign gold or resource treaty can run as `foreign-treaty-obtained`, listing what each side gives and using the terms grade to score and print the figures. Only exact terms allow copy that claims the paper has obtained the exact terms. Deals with a defensive pact or research agreement go to their own diplomacy stories. So do deals with friendship, vassalage or vassal release when they change the relationship. Gold or resources in those deals go unreported. A deal that renews an existing friendship still runs as `foreign-treaty-obtained`, and so does one whose earlier or later relationship is unreadable. For a peace treaty with readable concessions, `peace-concessions` uses the matched deal's grade through `incident.access.terms`; without readable terms, the peace event can still supply the basic story. See [deal facts](triggers/facts.md#deal-classification), [peace matching](triggers/war-and-peace.md), and the stock rules for [diplomacy](../../../../../vox-agents/newspaper/triggers/diplomacy.json), [espionage](../../../../../vox-agents/newspaper/triggers/espionage.json), and [war](../../../../../vox-agents/newspaper/triggers/war.json) for other labels and cases.

## Known limits

- Fog does not freeze a city at its last sighting. The [city recorder](../../../../../mcp-server/lua/get-city-information.lua) grants basic access for a revealed plot whether it is fogged or in view. The newspaper reads detail from that turn's recorded city data and never gives snapshots the `sight` source. A revealed city can keep its name while its unmet owner stays anonymous.
- Without a catalog wonder list, a building listed as a wonder at just one plot through the cutoff can qualify for a teaser. This can mistake the first national wonder of its kind for a world wonder. The capital teaser uses the capture's current capital flag; the record has no original capital flag.
- For events broadcast to met players, such as `ReligionFounded` and `NuclearDetonation`, access 1 can mean contact alone. A revealed grade for the plot needs separate evidence.
- The newspaper uses the recorded `Spies` roster, matched to known players and cities. Missing or ambiguous matches stay unknown. The point thresholds grade evidence that has already passed admission. The recorded balance can fall after spending while the game still grants a bonus.
