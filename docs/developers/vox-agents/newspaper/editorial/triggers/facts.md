# Newspaper trigger facts

The **receiver** is the player the newspaper is written for. [Trigger rules](overview.md) read facts visible to that player. Stored facts come from recorded rows. Inferred facts are computed from them, such as a city's distance from the receiver or its former owner. [Stock examples](examples.md) show both in use.

Each rule reads one subject:

| Subject | One per |
| --- | --- |
| [`city`](#city) | City on a revealed plot at the cutoff |
| [`player`](#player) | Major or city-state the receiver has met at the cutoff |
| [`event`](#event) | Permitted event in the reporting period |
| [`pair`](#pair) | Two visible players with a known war or peace observation |
| [`incident`](#incident) | Inferred declaration, settlement or observed war opening |

Stock [stakes](constants.md#stakes) are available on city, player, pair and event facts. A rule can also read a stake through a linked subject, such as `pair.other.stake.front` when the receiver is in the pair.

## Where to look

| To find | Read |
| --- | --- |
| What a stored name or value means | [Naming](#naming) |
| A value every expression can read | [Globals](#globals) |
| A deal's headline, tier or angle | [Deal classification](#deal-classification) |
| The World Congress or United Nations | [Congress](#congress) |
| A fact at an earlier turn | [Reading the past](#reading-the-past) |
| Why an expression stopped | [Hidden and missing facts](#hidden-and-missing-facts) |
| Which rows the editor can see | [Evidence the facts rely on](#evidence-the-facts-rely-on) |
| How well the receiver knows a subject | [Access grade facts](#access-grade-facts) |
| Spy and diplomat presence | [Covert presence and roster points](#covert-presence-and-roster-points) |
| A missing fact to add | [Add a fact](#add-a-fact) |

## Visibility and subject access

Visibility decides which subjects a rule sees. [News visibility](../visibility.md) describes the full policy.

| Subject | Enters the check when | What a rule reads |
| --- | --- | --- |
| City | Its plot is revealed | The full record, foreign or own: production, food, unhappiness causes and important buildings |
| Player | The receiver has met it | Policy names, ideology and military strength, including for a foreign major |
| Event | It names a civilization the receiver has met, or it is one of the four [anonymous teasers](../visibility.md#anonymity-and-teasers). An event that names no civilization needs recorded access. | Every field its type permits. A civilization the receiver has not met appears as an anonymous link. |

A story can therefore reflect something the reader could not strictly know in the game. The newspaper accepts this approximation to keep gameplay reasonable. No spy or diplomat is needed to read a subject. The access grade records how well the receiver knows it, and the editor uses the grade to score the story and to choose how exactly to tell it.

### Access grade facts

City, player and event facts carry the [access grade](../visibility.md#access-grade) that MCP attached. `accessFact` in `editorial/facts/access.ts` builds these facts.

| Fact | Meaning |
| --- | --- |
| `access.level` | `exact`, `coarse` or `rumor` |
| `access.source` | How the receiver knows the subject, such as `party`, `diplomat`, `spy`, `revealed`, `met` or `unmet` |
| `access.points` | Network points of the diplomat or spy that supplied the grade. Hidden for every other source. |
| `access.score` | The score adjustment for the source, from the [`access` constants](constants.md#access-scores) |
| `event.access.city` | The grade of the event's city or plot, with the same four fields. Hidden when the event has no location. |
| `event.access.terms` | The grade of a deal's terms, with the same four fields. Hidden when the terms did not reach the editor. |
| `player.access.terms` | For a court where our diplomat is posted, how exactly its treaties reach us: `exact` at MCP's deal terms threshold (800 points), `coarse` below. Hidden for other sources. |
| `incident.access.terms` | For a peace incident, the terms grade of the matched deal |

- **Score:** stock rules add `event.get('access.score') ?? 0` or `player.get('access.score') ?? 0` in `adjust`. The [place stakes](constants.md#stakes) add a city's or event's score for you.
- **Level:** an event or city story is told at its subject's level. A rule on another subject can set [`access`](overview.md#trigger-entries), as in `player.access.level`.
- **Anonymous subjects:** `event.get('access.source') === 'unmet'` selects a teaser. A link to a civilization the receiver has not met offers only `anonymous`, so test it with `event.newAllyPlayer.get('anonymous') === true`.
- **`nameOf(subject)`:** returns the subject's `name`, or a stand-in for an anonymous link that prints as a generic phrase from `anonymousNames` in `defaults.json`. Use it in `values` wherever the named party may be unmet, as in `nameOf(event.player)`.

## Naming

| Rule | Example |
| --- | --- |
| A stored column keeps its name in camelCase. | `FoodPerTurn` becomes `city.foodPerTurn` |
| A yes-or-no column is true or false. | `city.isPuppet` |
| A number or yes-or-no column that is empty is [hidden](#hidden-and-missing-facts), so a readable number is always finite. | `player.score > 100` needs no extra check |
| An empty text or list column reads as `null`, meaning "none". | `city.majorityReligion` is `null` for a city with no majority religion |
| A list column is a JavaScript array. | `city.wonders.includes('Petra')` |
| A fact that names another subject returns that subject. | `city.owner.era`, `player.capital.population` |
| Names recorded as text stay as recorded. | `player.era == 'Medieval Era'` |

## Globals

Every expression can read these, whatever its subject.

| Name | Contains |
| --- | --- |
| `self` | The receiver, as a `player` |
| `players` | Every known player, including `self` |
| `cities` | Every city the receiver can see |
| `events` | Every permitted event in the trigger's window, oldest first |
| `eventsOf(...types)` | Permitted events of the named types in the same window and order. Repeated names add no duplicates. Unknown types contribute no rows. |
| `turn` | The check's last eligible game turn, called its cutoff |
| `game` | `speed` (the recorded game speed name), `speedMultiplier`, `mapSize`, `startEra`, `maxTurns`, plus `congress`, [`victoryProgress`](#victory-progress), [`trade`](#trade-partner-share) and [`world`](#world-history) when their evidence exists |
| `press` | Publication memory: `issues` (published issue count) and `lastIssueTurn` (turn of the latest issue, or `null`) |
| `printed(ruleId, subject?)` | `{turn, count}` for published articles a rule supported, or `null` when none. The optional `subject` limits the count to one city, player or pair. See [publication memory](overview.md#publication-memory). |
| `distance(a, b)` | Hex distance between players, cities, plots or events. See [distance](constants.md#distance). |
| `nameOf(subject)` | A subject's name, or a generic phrase for a civilization the receiver has not met. See [access grade facts](#access-grade-facts). |
| `majorsWith(path)` | How many known majors have a readable number at that path, such as `majorsWith('score')` or `majorsWith('before.score')` |

A trigger's **window** defaults to the [reporting period](../../reader/replay.md#set-the-reporting-window). A custom `window` changes comparisons and the events returned by both globals. Event and incident subjects still come from the reporting period.

## City

`city` is one row of `CityInformations` at the cutoff turn, plus inferred facts.

### Stored city facts

| Group | Facts |
| --- | --- |
| Identity and status | `id`, `name`, `x`, `y`, `population`, `majorityReligion`, `defenseStrength`, `hitPoints`, `maxHitPoints`, `isCapital`, `isPuppet`, `isOccupied`, `isCoastal`, `wonders`, `razingTurns`, `resistanceTurns` |
| Detail | `foodStored`, `foodPerTurn`, `productionStored`, `productionPerTurn`, `currentProduction`, `productionTurnsLeft`, `goldPerTurn`, `sciencePerTurn`, `culturePerTurn`, `faithPerTurn`, `tourismPerTurn`, `happinessDelta`, `unhappiness`, `buildingCount`, `importantBuildings`, `greatWorkCount` |

Every visible city exposes both groups and its [access grade](#access-grade-facts). City detail needs no spy or team access.

- `city.happinessDelta` is net local happiness: negative is unhappy, positive is a surplus.
- `city.unhappiness` breaks local unhappiness into causes.
- An empty `UnhappinessSources` object sets all causes to 0; missing or malformed data leaves the breakdown hidden.
- The strategist's city report gives only net happiness.

| Key | Cause |
| --- | --- |
| `culture` | Boredom from culture |
| `gold` | Poverty from gold |
| `science` | Illiteracy from science |
| `distress` | Distress from food |
| `religion` | Religious unrest |
| `isolation` | Isolation |
| `famine` | Famine |
| `pillaged` | Pillaged tiles |
| `buildings` | Buildings |
| `specialists` | Specialists |
| `top` | The name of the largest recorded positive cause, or `null` if there is none |

The causes omit occupation and empire-wide unhappiness. Population caps and special handling for resistance, razing and puppets can also make them differ from net happiness. `top` breaks ties in table order.

`player.complaintShare(causes)` gives the share of visible cities whose leading cause is on the list. It counts only cities with a readable, non-null `unhappiness.top` and returns 0 when there are none or the city list is unavailable.

### Inferred city facts

| Fact | Meaning | Inferred from |
| --- | --- | --- |
| `owner` | The owning `player` | The [recorded owner match](#evidence-the-facts-rely-on) |
| `own` | The receiver owns it | `owner` is `self` |
| `foreign` | Someone else owns it | `owner` is another player |
| `distance.own` | Hex distance to the nearest city of the receiver; 0 for the receiver's own cities | City coordinates |
| `distance.capital` | Hex distance to the receiver's capital | City coordinates and `self.capital` |
| `damage` | Share of hit points lost, from 0 (undamaged) to 1. Hidden when the maximum is not positive. | `hitPoints` and `maxHitPoints` |
| `nearestOwn` | The receiver's `city` closest to this one | City coordinates |
| `founded` | Recorded founding turn, or an estimate from first sighting | A `PlayerCityFounded` or `UnitCityFounded` event at its plot; otherwise the first observation after the recording began, when the city's history is continuous |
| `captured` | The latest capture: `turn`, plus `from` and `by` (players) and `conquest` when known | `CityCaptureComplete` and `CityFlipped` within this city's history |
| `formerOwner` | The `player` who owned it before the current owner | `captured.from`; otherwise the most recent different owner in the same city's continuous observations |
| `trained` | Units completed inside the window, with `turn` and, when known, `unit` (type), `withGold`, `withFaith` and `port` | `CityTrained` and the [unit creation match](#evidence-the-facts-rely-on) |
| `built` | Buildings and wonders completed inside the window, each with `turn` and `building` | `CityConstructed` events and additions to `wonders` |
| `conversions` | Religion changes inside the window, each with `turn` and `religion` | `CityConvertsReligion` events at its plot and changes to `majorityReligion` |
| `events` | Every permitted event inside the window that names this city or its plot | Event city IDs and coordinates |
| `ourSpyPresent` | The receiver's spy is stationed in this city | The receiver's `PlayerSummaries.Spies` roster, matched by location to a unique recorded city and owner. A readable roster that shows no spy gives `false`; missing or ambiguous evidence is hidden. |
| `ourSpyPoints` | The network points of the receiver's spy in this city | The same roster reading as `ourSpyPresent`. A readable roster that shows no spy gives 0; missing or ambiguous evidence is hidden. |
| `is.<name>` | A [shortcut](constants.md#shortcuts), such as `city.is.neighbor` | The catalogue |

The `neighbor-puppet-annexed` rule infers annexation from `city.before.isPuppet && !city.isPuppet && city.isOccupied` and an unchanged owner.

For the receiver's own training events:

- `port` gives a readable city name when both purchase flags are explicitly false and exactly one earlier creation that turn matches the unit and records its type.
- The launch probe also limits eligible unit types.
- See [the ship launch replay](../replay.md#replaying-front-reports-and-ship-launches) for an example.

## Player

`player` combines a player's identity from `PlayerInformations` with its `PlayerSummaries` row at the cutoff turn.

### Stored player facts

| Group | Facts |
| --- | --- |
| Identity | `id` (the player ID), `name` (from `Civilization`), `leader`, `teamId`, `major` (from `IsMajor`), `cityState` (the opposite of `major`), `human` (from `IsHuman`) |
| Standing | `score`, `era`, `votes`, `technologies` (count), `currentResearch`, `policyBranches`, `nextPolicyTurns` |
| Size | `cityCount`, `population`, `territory` |
| Economy | `gold`, `goldPerTurn`, `happinessPercentage`, `goldenAge`, `resources`, `outgoingTradeRoutes`, `incomingTradeRoutes` |
| Output | `sciencePerTurn`, `culturePerTurn`, `faithPerTurn`, `tourismPerTurn` |
| Military | `militaryUnits`, `militarySupply`, `militaryStrength` |
| Religion | `foundedReligion` (`null` while the player has only a pantheon), `majorityReligion` |
| Diplomacy | `diplomaticDeals` and the projected `majorAlly` and `relationships` |

Which stored fields are readable depends on the player. The receiver reads its own full record. A foreign major exposes identity, score, era, city count, population, gold, happiness, culture, tourism, technologies, policy branches, religion, votes, resources, military units and strength, diplomatic relationships and its deals with partners the receiver has met. Current research, the next policy countdown, science and faith per turn, trade routes and military supply stay with the receiver's team.

The stored `Cities` column becomes `cityCount`; `player.cities` lists visible cities. A readable summary can still identify a player whose national values were not recorded.

- `self.goldPerTurn` is net income per turn. The treasury recovery rule compares an earlier deficit with a current rate above zero.
- `self.happinessPercentage` measures national happiness from 0 to 100. At 50, happy and unhappy citizens are in balance.

### Tactical observations

`self.tacticalZones` reads the receiver's latest cutoff row for each zone. Only the receiver can read its zones.

| Fact | Reads |
| --- | --- |
| `self.tacticalZones` | One entry per occupied zone: `zoneID`, `city` when a readable city matches, `domain`, `posture`, and `units` counted by known civilization, known city-state or barbarians and by unit type. Zone zero holds unassigned units and is omitted. With no eligible rows, the fact stays hidden. |
| `city.tacticalZones()` | Matches the cutoff city name and absolute zone ID, so it can find both land and sea zones. Returns an empty list when no known zone matches, or `undefined` when the city identity or cutoff zones are unavailable. A zone's `previousPosture` is the assessment at the reporting boundary when the same city and zone were readable. |
| `city.tacticalPostureChanges` | Changes during the reporting period, oldest first. Each entry has `zoneID`, `domain`, `turn`, `previousPosture` and `posture`. The city must stay readable under the same owner, and both sightings must come from consecutive turns in the same zone. |

- A posture such as `Withdraw` comes from the receiver's AI. The last sighting can outlast the units, and a missing zone leaves their movement unknown. Sea zones can include land units.
- Use an entry's `owner` and `receiver` when known to check relations at the time of a posture change. Date the report using its `turn`, even if the assessment has changed again by the cutoff.

### Quest deadlines and cultural influence

On a city-state:

- `player.questDeadlines` estimates expiry from English countdowns in the receiver's tooltip, and `player.questObservationTurn` dates that reading.
- For recognized quest types such as connecting a resource or building a wonder, `player.questTerms` pairs the `type` and `condition` with the estimated `deadline` and any clearly recorded potential `reward`.
- Other quests can still get a countdown notice.
- Copies that cannot be attributed to the receiver are omitted.
- A missing countdown in a later reading does not establish what happened to the quest.

On a known foreign major:

- `player.culturalInfluenceChanges` reads dated `VictoryProgress` observations.
- `outgoing` measures our influence over them, and `incoming` measures theirs over us.
- For `outgoing`, the ratio compares our tourism with their culture; for `incoming`, their tourism with our culture.
- Either direction can be unknown.

### Inferred player facts

| Fact | Meaning | Inferred from |
| --- | --- | --- |
| `self` | This player is the receiver | Identity |
| `cities` | The player's cities that the receiver can see | `city.owner` |
| `capital` | The player's capital `city` | The city with `isCapital` among `cities` |
| `distance` | Smallest hex distance between any city of this player and any city of the receiver; 0 for the receiver | City coordinates |
| `outgoingTradeRouteCount` | Number of route records at the cutoff. An empty map gives 0; a missing or malformed map is hidden. | `outgoingTradeRoutes` |
| `ideology` | The player's ideology name, or `null` when the record shows no matching branch. Hidden when branch data is unavailable. | Keys of `policyBranches` and the catalogue's `ideologies` list |
| `atWar` | In at least one known war | `relationships` |
| `wars` | The players it is known to be at war with | `relationships` |
| `enemy` | At war with the receiver | `relationships` |
| `friend` | Declared friendship with the receiver | `relationships` |
| `ally` | Defensive pact with the receiver, or a city-state allied to the receiver | `relationships`, `majorAlly` |
| `vassal`, `master` | The receiver's vassal, or the receiver's master | `relationships` |
| `relation(other)` | The relationship with any other player: `war`, `friend`, `pact`, `vassalOf`, `masterOf`, `warScore`, `denouncedThem`, `denouncedByThem`, `openBordersTo`, `openBordersFrom`, `proximity`, `warWeariness`, `influence`, `protected` | `relationships`, through the helpers in `mcp-server/src/diplomacy/relationships.ts` |
| `rank(field)` | Position among known majors with a visible number on that date. Equal numbers share a position. If only our score is visible, it ranks 1 in a comparison of one. | The named fact across `players` |
| `events` | Every permitted event inside the window that names this player or its team | Event player and team IDs |
| `ourDiplomatThere` | The receiver has a diplomat posted to this foreign major's capital | The receiver's spy roster, counting diplomats and vassal diplomats schmoozing at the recorded capital. A readable roster that shows none gives `false`; missing or ambiguous evidence is hidden. |
| `ourDiplomatPoints` | The network points of the receiver's diplomat at this foreign major's capital | The same roster reading as `ourDiplomatThere`. A readable roster that shows no diplomat gives 0; missing or ambiguous evidence is hidden. |
| `theirDiplomatHere` | This foreign major has a diplomat at the receiver's capital | That player's spy roster, read separately from our own. A readable roster that shows none gives `false`; missing or ambiguous evidence is hidden. |
| `is.<name>` | A [shortcut](constants.md#shortcuts), such as `player.is.rival` | The catalogue |

The diplomat facts apply to known foreign majors. The same roster reading sets the player's [access grade](#access-grade-facts): `diplomat` is the source, and the points decide the level and the score.

### Relationship direction and access

- Each `relationships` entry shows what its own summary recorded.
- `relation(other)` combines the newest observations of the two players.
- When neither player has an entry, or a recorded gap remains, the basic flags read `false`, which leaves peace unconfirmed.
- An unreadable or conflicting war report hides the war flag and score.

| Fields | Direction and access |
| --- | --- |
| `denouncedThem`, `denouncedByThem` | The subject denounced the other player, or the reverse. A positive reading wins a same-turn disagreement. A negative reading needs a detailed recorded summary for the denouncing player. |
| `openBordersTo`, `openBordersFrom` | The subject granted borders to the other player, or the reverse. Each needs the grantor's own entry; a negative reading needs a detailed recorded summary. |
| `proximity` | The recorded label, such as `Close`, preferring the subject's entry if both are current. |
| `warWeariness` | The subject's own reading on a 0 to 100 scale, recorded for a visible major at war with another major. |
| `influence`, `protected` | A major's signed influence over a city-state and whether it protects it. Either side can supply the reading. |

For example, `relation(other).knows('openBordersFrom')` checks whether the reverse grant is readable.

### Policy names

Each helper returns `true` on an exact match and cites the national row, or `undefined` when the name cannot be established. A visible player exposes its policy names.

| Helper | What matches |
| --- | --- |
| `player.hasBranch('Fealty')` | A readable branch key, including one with only a policy count. |
| `player.hasPolicy('Secularism')` | A recorded policy name. A branch count alone cannot establish a policy name. |

### Technology milestones

`self.hasTechnology('Printing Press')` looks up the receiving team's latest change for that recorded display name through the cutoff, even before the trigger window. The event is cited.

| Result | When |
| --- | --- |
| `true` | A gain from research, grants or theft |
| `false` | A recorded loss |
| `undefined` | A rival's technology, an earlier snapshot or an unlogged technology, including some starting technologies |

Fall back to an era comparison when the technology is unknown.

When a nearby team acquires a technology, the stock science rules use the receiving team's possession at the issue cutoff to choose the angle.

- A recorded gain gives the shared technology account.
- A recorded loss or missing history gives the account that presumes we lack the technology.

### Covert presence and roster points

Spy rosters match roles and locations:

| Roster reading | Presence |
| --- | --- |
| A matched role and location | Present |
| A nonnegative network balance | Present; also identifies intelligence gathering or schmoozing across game languages |
| A clear miss or empty roster | Absent |
| A missing roster, an ambiguous match or an unrecognized state without a balance | Unknown |

The presence facts `ourSpyPresent`, `ourDiplomatThere` and `theirDiplomatHere` describe presence only. On our own roster, `ourSpyPoints` gives a city's network points and `ourDiplomatPoints` gives a foreign major's. None of these facts add access to city or player detail. Presence and points reach the score through the [access grade](#access-grade-facts):

| Presence | Grade | `access.score` |
| --- | --- | --- |
| Our spy in a foreign city | The city's source is `spy` and its level is `exact`. | `3 + min(7, round(points / 200))`: 3 on arrival, 4 at 100 points and the cap of 10 from 1300 |
| Our diplomat at a foreign major's capital | The player's source is `diplomat`. The level is `exact` from 200 points and `coarse` below, unless a better source applies. | `min(10, round(points / 80))`: 0 on arrival, 3 at 200 points and the cap of 10 from 760 |
| Our diplomat at either signer's capital | The terms of a foreign deal are `exact` from 800 points and `coarse` below. | The same diplomat formula, read as `event.access.terms.score` |

- The stock rule `diplomat-network-treaty-standing` reports that our network in a court reads its treaties exactly, `player.access.terms.level === 'exact'`. The point threshold lives only in MCP (`newspaperAccessThresholds` in `mcp-server/src/newspaper/visibility/access.ts`). The story prints at most once per court and competes for space like any other rule.
- Current facts use the cutoff roster, so expressions such as `event.player.ourDiplomatThere` read presence at the cutoff.
- An event's grade reads the diplomat roster from before the event, using the latest roster from an earlier turn.
- Spending points can reduce the recorded balance while the game still grants its bonus.

## Victory progress

`game.victoryProgress` gives the latest recorded observation through the cutoff. `observedTurn` dates the reading and `before` gives the last observation at or before the previous check when a newer row exists. A track is absent when it has no usable reading.

| Fact | Meaning |
| --- | --- |
| `domination.capitalsNeeded` | Number of original capitals in the game |
| `domination.players` | Met players controlling two or more original capitals, each with `player`, `capitalsControlled` and `capitalsPercentage` |
| `science.partsNeeded` | Required spaceship parts, including repeated parts. Older recordings may omit this total. |
| `science.players` | Known major civilizations with `apolloComplete`, `partsCompleted` and, when available, `partsPercentage`. The recorded status before anyone completes Apollo shows it as incomplete for each known major. |
| `domination.contender`, `science.contender` | Link to the recorded contender when the receiver has met that player |
| `culture.civsNeeded`, `culture.players` | Number of other living majors and the `influentialCivs` count for each known major. The count includes Influential and Dominant without naming any of their targets. |
| `diplomatic.votesNeeded`, `diplomatic.players` | Diplomatic victory vote threshold and the starting `delegates` for each known major. Starting delegates measure voting strength before a ballot; they do not show how anyone voted. |

## Trade partner share

`game.trade` uses the receiver's own `OutgoingTradeRoutes` snapshots. Shares are fractions of active outgoing routes, including domestic routes in the denominator and excluding unused capacity. A destination that cannot be matched to one known player still counts toward `totalRoutes` and `unresolvedRoutes`, but gets no partner entry.

| Fact | Meaning |
| --- | --- |
| `game.trade.current` | Latest readable route mix: `turn`, `totalRoutes`, `unresolvedRoutes`, and `partners`. Each partner has `partner` (a player), `routes`, `share`, and `dominant`. |
| `game.trade.history` | Dated route readings with the same fields, oldest first in the trigger window. |
| `game.trade.newDominantPartners` | Changes in the window where a partner reached a strict majority and had at least two routes. For example, two of four routes is a tie; two of three is dominant. |
| `game.trade.lostPartners` | Changes in the window where a partner fell to zero routes after holding at least two routes and at least one third of the total. |

Both change lists give `partner`, `turn`, `previousTurn`, `routes`, `share`, `previousRoutes`, and `previousShare`. A change needs two readable snapshots with resolved destinations, so a missing snapshot breaks the comparison. Losses also give `completed`, `plundered`, and `warDeclared`, from matching `PlayerTradeRouteCompleted`, `PlayerPlunderedTradeRoute`, and `DeclareWar` events between the two snapshots. Those events explain a loss; the snapshots establish it.

## World history

`game.world` describes the world as the receiver has seen it. `game.world.history` gives `turn` and the same counts and lists for each covered turn in the trigger window. A count is absent when its evidence is unavailable.

| Fact | Meaning |
| --- | --- |
| `game.world.activeWars`, `game.world.activeWarCount` | Known wars, counted once per pair of met players. Each entry has `a`, `b`, and `turn`. Sources are projected diplomacy summaries and permitted `DeclareWar` or `MakePeace` events. |
| `game.world.firstWarSeen` | The earliest known war in the loaded evidence, with `a`, `b`, and `turn`. A war already under way at the baseline can be the first reading. |
| `game.world.religionsAlive`, `game.world.religionCount` | Distinct observed city-majority religions, from city snapshots and named conversions. Minority followers and unseen cities are not counted. |
| `game.world.religionsLostFromKnownCities` | Entries with `name` and `turn` when a conversion or razing ends the religion's last known city majority. The religion may still have followers or be the majority in unseen cities. A gap in visibility does not establish a loss. |
| `game.world.civilizationsAlive`, `game.world.civilizationCount` | Met major civilizations known to hold at least one city, from national city counts and dated city losses. |
| `game.world.civilizationObituaries` | Entries with `player`, `name`, and `turn` for a met major civilization that lost its last city. This needs a recorded drop to zero cities, or a permitted city loss after a one-city reading from the same or previous turn with no recorded gain in between. |

## Congress

`game.congress` describes the World Congress or United Nations from the newest recorded diplomatic victory observation. It is absent when the recording has no usable observation, for example when diplomatic victory was disabled. Recorded vote outcomes remain available through `ResolutionResult` events.

| Fact | Meaning |
| --- | --- |
| `available` | The league exists in the newest observation. An observation with `available` false reads as a known empty agenda. |
| `observedTurn` | Recorded turn of the newest observation. It can be before the cutoff. |
| `league` | Recorded league name, when present. |
| `votingNow` | True only when the newest observation is at the cutoff and records a vote in progress. An older record never indicates current voting. |
| `expectedSessionTurn` | Estimated next session turn from the newest recorded countdown. Omitted when that date has passed or the observation has no countdown. |
| `diplomaticVictoryVotesNeeded` | Votes needed for diplomatic victory. |
| `proposals` | Current proposals. Each has `name`, `resolutionType`, and `isEnact`, plus `choice`, `proposer`, and `description` when known. |
| `activeResolutions` | Current resolutions. Each has `name` and `resolutionType`, plus `choice`, `description`, and `enactedTurn` when known. |
| `newProposals` | Proposals first seen in this reporting period. Each has the proposal fields plus `observedTurn`. |

- `newProposals` compares proposal direction and name with the last known agenda, even across gaps. With no earlier agenda, every proposal in the first one is new.
- `observedTurn` approximates when a proposal appeared and cites the `VictoryProgress` rows.
- For the outcome of a proposal that leaves the agenda, read a `ResolutionResult` event.
- `name` is the full agenda label, such as `Portuguese Sphere of Influence: Manila`. For recognized measures, `resolutionType` is the base name and `choice` is the exact target. Compare those fields when checking whom a resolution affects.
- `activeResolution(prefix)` returns the first active resolution whose name starts with the prefix, or `undefined` when there is no readable match. Use it as a condition or read its name with optional chaining.

## Event

`event` is one permitted row of `GameEvents`. Reading a bound `event` or an entry from `player.events` or `city.events` cites its row. Reading a list's `length` does not by itself cite its entries.

Taking an entry from the global `events` list adds no citation. Its `type`, `turn` and `id` are also free to read, including through `knows`, `get` and reflected getters. Other fields can cite the row and related evidence. A count or positive match that uses only those three fields leaves an article without evidence if it has no other sources.

Use `eventsOf(...)` for counts and positive matches by type. It cites every row it returns as soon as you call it, so `eventsOf('PlayerCityFounded').length` cites the founding rows it counts. A later `.some()` can stop at the first match without changing those citations.

### Event fields

| Fact | Meaning |
| --- | --- |
| `type` | The recorded event type, such as `CityCaptureComplete` |
| `id` | The recorded event's row ID |
| `turn` | The recorded turn, or the receiver's next turn for a delayed defender report. The source citation keeps the original date. |
| Payload fields | Each permitted field in camelCase. An ID may also offer a link: `oldOwnerId` comes with `oldOwner` when the player can be resolved. |
| Recorded names | Fields such as `tech`, `policy`, `branch`, `religion`, `unit` and `building` carry readable names. The game catalog can translate older era, belief and religion IDs. |
| `person`, `kind` | A named great person's own name and what happened: `born`, `expended` (used for an action) or `died` |
| `access` | The event's [access grade](#access-grade-facts), with `access.city` and `access.terms` when they apply |
| `player` | The main acting player, or the only linked member of an acting team. An unmet actor is an anonymous link. |
| `players` | Linked members of an acting team (`teamId`), known at the event date and the cutoff. For a partially known team, `teamMembers` lists the met IDs and anonymous entries for unmet members. |
| `city` | The cutoff city matched by the event's city ID or its plot, with ownership evidence |
| `plot` | `x` and `y`, when the event has a location |
| `distance.own` | Hex distance from `plot` to the receiver's nearest city at the cutoff |
| `distance.nearestOwn` | Link to the city used for `distance.own`, with its name when recorded |
| `coveredByDeal` | Row ID of the unique later deal on the same turn that accounts for this technology gain or city transfer. A peace treaty can cover a city transfer marked as a conquest when the giver, recipient and plot match and both players are the sole members of their teams. When either team has more than one member, the capture rules can still report the transfer. |

A player ID of -1 means "nobody" and provides no player link. [Event policy](#evidence-the-facts-rely-on) controls which IDs and names can reach rules.

### Event types

| Event | Names offered |
| --- | --- |
| `CityCaptureComplete` | `oldOwner`, `newOwner`, `isCapital`, `isConquest`, `city`, `totalGreatWorks` and `capturedGreatWorks` |
| `PlayerCityFounded`, `UnitCityFounded` | `player`, `plot`, `city`. The location grade uses the founder's city observed on the event turn. |
| `CityRazed` | `player` and `cityName`. The event's `PlayerID` identifies the player razing the city, who owns it when it is destroyed. |
| `CityBeginsWLTKD` | `player`, `plot` and `change`, the turns added to the celebration |
| `CityEndsWLTKD` | `player`, plus `plot` and a dated `cityName` when available |
| `CityPuppeted`, `CityInvestedBuilding` | `player`, `city` when it can be joined, and the recorded `cityName` |
| `SetAlly` | `minorPlayer`, `oldAllyPlayer`, `newAllyPlayer` |
| `NaturalWonderDiscovered` | `teamId`, `feature`, `plot`, and `isFirst` when recorded. `isFirst: true` means this team was the first to discover the feature. |
| `CapitalChanged` | `player` and the old and new capital IDs, with city links when their locations resolve. The relocation story names the new seat and skips a first capital assigned when the city was founded. Capital captures have their own coverage. |
| `PlayerProtected`, `PlayerRevoked`, `PlayerBoughtOut` | The pledging, revoking or buying major is `player`; the city-state is `minorPlayer`. Revocation can carry `pledgeNowBroken`. |
| `MinorGift`, `PlayerGifted` | The giver is `player`. The city-state's first-contact gift can carry `giftType`, a positive yield `giftValue`, `friendshipBoost` and `isFirstDiscovery`. A gift by a major can carry `goldAmount`, `unit` or `plot` when readable. |
| `PlayerGoldenAge` | `player`, `starting`. With a recognized flag, a positive award or extension reads `true`, as does a start flag with no recorded `turnChange`. An end flag with zero change reads `false`; other cases leave it hidden. |
| `TeamTechResearched` | `teamId`, `players`, `player` for a single linked member, `tech`. `changeAmount` is negative when the team lost the technology. A gain can come from research, a grant or theft. |
| `TeamSetEra` | `teamId` and `newEra` as a name |
| `ReligionFounded`, `ReligionEnhanced`, `ReligionReformed` | Religion and the belief names. Founding supplies `pantheonBelief`, `founderBelief1/2` and `followerBelief1/2`; enhancement supplies `firstEnhancerBelief` and `secondEnhancerBelief`; reformation supplies `reformationBelief`. |
| `PlayerSecularizes` | `player`, `stateReligion` when named, and `isSecularizing` |
| `PlayerTradeRouteCompleted`, `PlayerPlunderedTradeRoute` | The recorded endpoints and names, and the route's named `domain`. Plunder can also carry `plunderGoldValue`. `plunderingUnit` and `plunderingUnitCategory` require a known owner and a global object ID. |
| `EspionageResult` | `perspective` (`source` or `target`), `spyResult`, and a verb such as "spotted" in `spyResultWord`. Includes `cityName` and links to the parties when available. The source can also receive `tech` and `amountStolen`. |
| `ElectionResultSuccess`, `ElectionResultFailure` | `player`, signed `influenceChange`, and `cityState` when the capital's label resolves. Failure applies only to a player with a recorded spy in the election. |
| `PlayerAdoptPolicyBranch` | `player`, `branch` |
| `CityTrained` | `player`, `city`, `cityName`, `withGold`, `withFaith` and the matched `unit`. The catalog supplies `unitCategory` for the receiver's units. |
| `CityConstructed` | `player`, `city` when joined, `building`, `isGoldPurchase` and `isFaithPurchase`. The catalog can add `worldWonder: true` or `nationalWonder: true`. Use `event.is.notableBuilding` to check the city's important buildings or a completion in the Ancient Era. |
| `BuildFinished` | `player`, `plot`, `plotName` if the plot metadata names a city, and `improvement` for the receiver's completed unique improvements. |
| `BarbariansCampFounded` | `plot` and, when the receiver has a recorded city, `distance.own` and `distance.nearestOwn` |
| `DealMade` | `fromPlayer` and `toPlayer` when readable. Valid structured terms supply `deal.from`, `deal.to`, `deal.clauses`, and, for a readable deal, the classification described below. |
| `UnitCreated` | `player`, `unit`, `plot`. A named great person adds `person` and `kind: 'born'`. |
| `GreatPersonExpended` | `player`, `unit`, `plot` and the recorded `cityName`. A named great person adds `person` and `kind: 'expended'`. |
| `GreatWorkCreated` | `player` and the recorded `greatWork` name. The hook supplies no destination city. |
| `UnitPromoted` | The receiver as `player`, the `promotion`, and `unit` and `unitLevel` when the unit lookup is reliable |
| `UnitUpgraded`, `UnitConverted` | `player`, plus `oldUnit` and `newUnit` when permitted. `UnitUpgraded` can carry `isGoodyHut`. `UnitConverted` reports only upgrades with no `UnitUpgraded` for the same owner and unit pair that turn, and carries `isUpgrade: true`. |
| `CityEventActivated`, `CityEventChoiceActivated`, `EventActivated`, `EventChoiceActivated` | `player` and `eventName` or `choiceName` from the catalog. City events also offer `city` and `cityName` when the city can be joined. A choice that rolls for success has `mayFail: true`; the hook records the selection before the roll, so a rule should avoid claiming the outcome happened. |
| `CombatResult` | `attackingUnit`, `defendingUnit` and `interceptingUnit` when recorded with global object IDs for known participants. The catalog supplies their corresponding categories. |
| `UnitKilledInCombat` | `killerPlayer`, `killedPlayer`, and the victim's unit type as `unit`, with `unitCategory` for a known victim. A lethal capture paired with the kill can identify the victim's earlier creation and supply `person` and `kind: 'died'`. |
| `UnitCaptured` | `oldOwner`, `newOwner` and `wasKilled`. For a known victim, a global object ID lets the event supply `unit` and its `unitCategory`. A live capture can also recover the type from the paired kill or, for the players involved, an earlier creation with the same owner and unit ID. `capturingUnit` and `capturingUnitCategory` require a known captor and a global object ID or a matching combat kill. |
| `ResolutionResult` | Public `isEnact`, `passed` and `resolutionType`. For a player choice, `decision` carries a met civilization's name or an anonymous marker. Known non-player choices may keep their numeric value. A confirmed diplomatic win adds `diplomaticVictory`. The proposer link and `proposerName` require dated contact. |

The catalog resolves recorded IDs, classifies units and marks wonder completions. National wonders are buildable, visible buildings limited to one per player; palaces and corporation buildings are excluded. When the world wonder list is missing, the server can still print a teaser for a building recorded as a wonder at exactly one plot, without setting a wonder flag. The server saves the catalog for live issues and replays and rebuilds it when missing, unreadable or outdated. If a replay cannot rebuild an old catalog that predates chance screening, it leaves out scripted choices.

The catalog identifies unique items for the receiver's own completions. For combat kills and live captures involving the receiver, `uniqueUnit` follows the victim's civilization if there is a valid opposing player.

The receiver's first qualifying completion of each unique item adds `firstUniqueCompletion: true`. Purchases do not count, except for religious units recruited with Faith. A building recorded on the same turn and plot as a city founding does not count.

### Deal classification

A readable deal that includes a peace treaty has `deal.kind: 'peace-treaty'`. Other classifications require the receiver to be a party and a recorded label for every clause on each side. A deal between two other civilizations otherwise keeps only `deal.from`, `deal.to` and `deal.clauses`, which the stock rules `foreign-defensive-pact-deal` and `foreign-research-agreement` read.

Each entry in `deal.clauses` has a `type`, a `giver` player ID, and the numeric `data1` and `data2` when recorded. For a resource or technology, `itemName` carries the catalog name when available. For example, a resource clause can have `data1: 7`, `data2: 2` and `itemName: 'Iron'`.

`classifyDeal` in `editorial/facts/deal.ts` gives each clause a rank:

| Rank | Clauses (kind) |
| --- | --- |
| `crisis` | We become a vassal (`vassalage-deal`) |
| `major` | They become our vassal (`vassalage-deal`), a vassal release (`vassal-release-deal`), a third-party war pledge (`third-party-war-deal`), cities (`city-deal`) |
| `agreement` | Defensive pact (`defensive-pact-deal`), friendship (`friendship-deal`), research agreement (`research-agreement`), peace pledge (`third-party-peace-deal`), vote commitment (`vote-deal`) |
| `transfer` | Technologies (`technology-deal`), maps (`map-deal`), strategic resources (`resource-deal`) |
| `routine` | Open borders (`open-borders-deal`), embassy (`embassy-agreement`), luxury or unclassified resources (`resource-deal`) |
| `money` | Gold and gold per turn (`gold-deal`) |

The clauses of the highest rank present are the **headline clauses**; the rest are **extras**.

| Field | Value |
| --- | --- |
| `deal.importance` | Story tier: `crisis`, `major` or `routine` for those ranks; `notable` for agreement, transfer and money |
| `deal.kind` | The one headline clause type; `accord-deal` when the headline clauses have several types; `gold-deal` when the highest rank is money; `peace-treaty` for any deal with a peace treaty |

| Field | Contains |
| --- | --- |
| `deal.headline` | The distinct headline clause types |
| `deal.headlineTerms` | Their distinct labels, joined |
| `deal.weGive`, `deal.weGet` | The clauses we give or get, joined; `null` when that side gives nothing |
| `deal.direction` | `exchange`, `give` or `get`, from the headline clauses |
| `deal.paidBy` | Which side paid the extras: `none`, `them`, `us` or `both` |
| `deal.bundled` | True when the extras include a clause other than money |
| `deal.extrasWeGive`, `deal.extrasWeGet` | The extra labels for each side, joined; `null` when none |

| Direction | Extras given by | `deal.angle` |
| --- | --- | --- |
| `exchange` | Neither side | `even` |
| `exchange` | Them | `they-paid` |
| `exchange` | Us | `we-paid` |
| `exchange` | Both | `traded` |
| `give` | They paid extras | `sold` |
| `give` | They paid no extras | `gave` |
| `get` | We paid extras | `bought` |
| `get` | We paid no extras | `received` |

A defensive pact with Ethiopia plus 5 Gold per Turn from Ethiopia is a `defensive-pact-deal` at the `notable` tier with the `they-paid` angle.

For a resource deal:

- The receiver's `Resources` summary identifies strategic resources by an `available / total` entry and luxuries by a number.
- Strategic resources outrank luxuries, so when a deal includes both, only the strategic resources become headlines.
- `deal.resourceKind` is `null` if any headline resource has no classification.
- See [deal patterns](examples.md#agreements-and-great-people).

A classified deal carries `dealRelationBefore` and `dealPairBefore` for the partner just before the deal. `dealRelation` supplies the current reading when the earlier one is missing.

- `event.stake.partner` uses these facts to ignore ties created by the deal.
- The defensive pact, friendship and open borders rules mark a deal as `renewed` only when the prior turn shows the agreement already in effect. For two-way open borders, both grants must have been in effect.

The vassal state rules:

- They check for a deal between the last observation of the old relationship and the first observation of the new one.
- A master's release clause can account for each vassal lost in that interval, even if a third civilization paid the master.
- A released vassal can still report its own freedom when it had no classified deal story.

For third-party deals:

- `event.commitment` groups the affected teams by signer.
- In the Spain-Poland treaty, `actor` is Spain and `targets` contains Kabul; `partner` is Poland and `partnerTargets` contains Ormus.
- Each list contains the visible members of the teams the signer agreed to fight or make peace with.
- The foreign desk leads with war commitments in a mixed deal and skips the story when it cannot identify the parties.

### Espionage reports

The defender can report a detected operation from its next recorded turn if it still appears to hold the city.

| Spy result | Defender report |
| --- | --- |
| `Identified`, `Killed` | Can reveal the source; the `spy-caught-at-home` rule names it as `culprit`, or `an unknown country` when the name is unavailable |
| `Detected`, `KilledNotIdentified` | Keep the source anonymous |
| `Undetected` | No defender report |

The recording does not show whether the notification was delivered.

The spy's owner gets the recorded technology name and a positive amount stolen when available. If the name is missing, the editor gets a likely name only when the source team records one named gain within the next ten event IDs of the same turn and only one operation matches it.

- A killed spy can still have completed the operation.
- A gain could also come from research or a grant, so use wording such as "may have obtained."
- See [the private espionage replay](../replay.md#replaying-private-espionage-reports) for an example.

## Pair

`pair` uses the lower player ID as `a`. Both players must be visible at the cutoff and have at least one known war or peace observation. A later gap can leave the current state hidden.

| Fact | Meaning |
| --- | --- |
| `a`, `b` | The two players |
| `id` | Both player IDs in order, for example `2/7` |
| `involvesSelf` | The receiver is one of them |
| `other` | The player who is not the receiver, when `involvesSelf` |
| `majors` | Both are major civilizations |
| `atWar` | They are observed at war |
| `warScore` | Recorded score from -100 to 100 for two majors at war. Requires a reading from the receiver when `involvesSelf`, or from `a` otherwise. |
| `warTurns` | Recorded turns since the war was first observed; 0 when at peace |
| `peaceTurns` | Recorded turns of peace anchored by a known settlement or an observed change from war to peace. An initially peaceful relationship has no anchor. |
| `lastWarScore` | While at peace, the last recorded score of the war that ended, when known |
| `friends`, `pact` | Declared friendship, defensive pact |
| `is.<name>` | A [shortcut](constants.md#shortcuts), such as `pair.is.foreignWar` |

## Incident

`incident` describes a war or peace development inferred from visible evidence. [War and peace](war-and-peace.md) explains how the editor groups it and judges what the records support.

| Fact | Meaning |
| --- | --- |
| `kind` | `war` or `peace` |
| `id` | The inferred incident's identifier, shared by stories about that declaration or settlement |
| `turn` | The turn of the calls or relationship observation |
| `initiator`, `target` | The players of the likely first call, when the direction is known |
| `pair` | The pair's state at the incident turn, when available |
| `participants` | Visible majors linked to the calls, each with `player`, `side` (`initiator` or `target`) and `reason` (`root`, `pact`, `vassal`, `master`, `cityStateAlly`, `inherited`) |
| `cityStates` | Visible city-states involved |
| `cityStateParticipants` | Visible city-states with an inferred `player`, `side`, and `reason` |
| `hostileCityStateAllies` | City-state participants that joined the attacker when we were the target |
| `directDeclaration` | A native war root recorded as an attack with no inferred inherited war |
| `earlierWarOpponents` | Visible opponents whose current war with us was recorded before this incoming declaration, each as a `player` reference |
| `role` | The receiver's part when known: `initiator`, `target`, `joined` or `none` |
| `reason` | Why the receiver takes part, when known, using the participant vocabulary |
| `resumed` | For war: the two had fought before and were known to be at peace |
| `observed` | For war: the opening or a city-state joining was seen in relationship snapshots without a matching declaration. The direction and roles may be hidden. |
| `partial` | For peace: one of the two settling players still has another recent war open |
| `concessions` | For peace: each visible concession as its recorded term, empty when none are visible. The peace treaty itself, third-party peace for allied city-states and vassalage are excluded. An older clause without a recorded term falls back to a plain word for its type. |
| `initiatorGives`, `targetGives` | For peace: the concessions each player gives, joined for printing, or `null` |
| `conceder`, `recipient` | For peace: the `player` who gives the concessions and the one who receives them, both `null` when each side gives terms |
| `angle` | For peace: `they-paid`, `we-paid`, `traded` or `conceded`, read from the giver and the receiver's role |
| `capitulation` | For peace: a new capitulated vassal relationship followed |

## Reading the past

`city`, `player` and `pair` offer the same accessors; the examples below use `city`.

| Accessor | Reads | Example |
| --- | --- | --- |
| `city.population` | The value at the cutoff turn | `city.population >= largeCity` |
| `city.before` | The snapshot at the start of the trigger's `window` | `city.population < city.before.population` |
| `city.previous` | The snapshot at the reporting boundary, just before the first turn covered | `!city.previous.isOccupied` |
| `city.at(span)` | The snapshot from that many recorded turns ago, up to `long` | `city.at(long).owner.id != city.owner.id` |
| `city.history` | Distinct readable observations inside the window, oldest first | `city.history.some(s => s.foodPerTurn < 0)` |

A dated city or player snapshot uses the latest readable row at or before that date, subject to gaps and city lifetime. It keeps stored facts and offers dated helpers such as `city.owner`, `player.rank(field)` and `player.relation(other)`. Use these accessors on the cutoff subject.

- For a pair, `before`, `previous` and `at(span)` can read past flags and durations across a transition.
- Earlier war scores from a different phase or across a recorded gap are hidden.
- `pair.history` includes only the current phase; a late start can leave the start date or earlier scores outside loaded history.
- See the [worked score example](war-and-peace.md#pair-facts-in-rules).

| Helper | Meaning | Example |
| --- | --- | --- |
| `held(subject, test, span)` | The test held on each of the last `span` turns. Pairs also check the starting boundary and need an actual sample in the current phase on every checked turn. A gap returns `false`; a span starting outside loaded history is hidden. | `held(city, s => s.foodPerTurn < 0, short)` |
| `crossed(now, before, boundary)` | The value rose from below the boundary to it or above | `crossed(city.population, city.before.population, metropolis)` |
| `dropped(now, before, boundary)` | The value fell from the boundary or above to below it | `dropped(player.happinessPercentage, player.before.happinessPercentage, 50)` |
| `pct(now, before)` | Relative change, where 0.25 is a 25% rise. A zero baseline is unknown. | `pct(player.sciencePerTurn, player.before.sciencePerTurn) >= 0.25` |
| `changed(subject, field)` | The fact differs from its value in `before` | `changed(city, 'majorityReligion')` |

Pass an already scaled [named span](constants.md#spans) or a count of recorded turns to `at` and `held`. Lists support standard JavaScript methods such as `some`, `filter` and `map`. Sort a copy to keep the original list intact.

## Hidden and missing facts

Hidden usually means the recording lacks the fact. A visible city exposes its full record, and a visible major its policy names, ideology and military strength, so an absent field in an exposed group was not recorded. A spy or diplomat does not add a missing field. The identity of a civilization the receiver has not met is always hidden.

Reading a hidden fact makes the whole expression hidden, even inside a callback, `||` or `?:`. What that means depends on where the expression runs:

| Where | A hidden read |
| --- | --- |
| Trigger `when`, `values`, `tier`, `urgent` | Stops the rule for that subject or group, and names the fact in the audit |
| Trigger `adjust` entry | Contributes 0 points; the other adjustments still run |
| Template, variant and style conditions | Counts as false |
| [Shortcuts and stakes](constants.md#shortcuts) | Passes on to the expression that uses them |

Write the bare read and let a missing fact stop the rule. Check availability only where the expression must continue without the fact:

| Situation | Write | Not |
| --- | --- | --- |
| A condition at the top of `when` | `player.score > 100`, `self.atWar`, `!city.isPuppet` | `player.knows('score') && Number.isFinite(player.score) && ...`, `self.atWar === true` |
| A fact the story needs, such as a name | Read it in `values`, as in `civilization: player.name` | A separate `player.knows('name')` condition |
| Text that must be present | `event.policy` | `typeof event.policy === 'string' && event.policy.length > 0` |
| Inside a callback, `\|\|`, `?:` or a negation | `players.filter(p => p.get('score') > 100)`, `!player.get('before.ideology')` | `p.knows('score') && p.score > 100` |
| A reference chain that may break | `city.get('owner.name')` | `city.knows('owner') && city.owner.knows('name') && city.owner.name` |
| A change across a threshold | `dropped(self.happinessPercentage, self.before.happinessPercentage, 50)` | Two availability checks and two comparisons |

`subject.get(path)` reads a dotted path such as `'name'`, `'owner.name'` or `'before.population'`. It returns `undefined` when any step is missing and cites its sources only when it finds a value. `subject.knows(field)` answers whether one field is readable.

- Keep an availability check, written with `get` or `knows`, where absence is a normal state rather than a gap in the recording. Examples: `tacticalZones`, `questDeadlines`, `game.congress`, `expectedSessionTurn`, `captured`, `formerOwner`, optional event fields such as `coveredByDeal` or `plot`, and `before` on a city's first sighting.
- Under the default [repeat policy](overview.md#repeats), a false `when` rearms a rule and a hidden one does not. A rule whose fact disappears when its condition ends must therefore read that absence as false.
- Shortcuts and stakes need the same care, because they run inside other rules' callbacks.

A player unknown on the requested turn has no readable relationship fact for that turn.

- The first sighting still gives a baseline for later comparisons. If the receiver first saw a rival city on turn 8, `city.before` is unavailable for any earlier date.
- `city.founded` may estimate turn 8 when the loaded history reaches the recording's start and the observation begins after that start.
- For a story about a witnessed founding, require a founding event.

## Evidence the facts rely on

- MCP's `newspaper/evidence/queries.ts` returns cutoff snapshots, optional comparison snapshots, tactical observations, diplomacy and events after `previousCheckTurn` through the cutoff.
- With `historyFromTurn`, it also returns a readable baseline at the earlier of that turn and `previousCheckTurn`, then final observations per subject and turn, gaps and permitted events. Use `-1` to include turn 0.
- A recorded capture or raze can end a city observation even when a party's identity is hidden.
- Missing coordinates or tied timestamps can leave stale snapshots and raise lifecycle limitations.

`newspaperEventConfigs` in `mcp-server/src/newspaper/evidence/projection.ts` lists eligible event types and fields.

- An event is admitted when the receiver has met a named player or at least one member of a named team. A team takes the grade of its best known member. Events naming no civilization or only barbarians need recorded access.
- A civilization the receiver has not met is replaced by an anonymous marker, and its city IDs and labels are dropped.
- The barbarian slot is treated as known.
- Contact uses the latest summary available as of the event turn. A missing refresh at the end of a round can hide a meeting that turn; future contact never grants access retroactively.

| Policy | What reaches the editor |
| --- | --- |
| Default | Every listed field of an event that names a met civilization, with its [access grade](#access-grade-facts). |
| Teasers | A world wonder, a founded religion, a captured capital and a nuclear detonation can arrive when every named civilization is unmet. Only the wonder or religion name or the capital flag is supplied. |
| Private and public reports | Espionage reports go to the spy's owner and can reach the defender; elections report only to the affected player. Congress vote outcomes are public. |
| Deal terms | Text and structured terms require contact with both signers and every member of any named teams. `event.access.terms` grades them: exact for a party or with 800 diplomat points at either signer's capital, coarse with any diplomat or an embassy there, and rumor otherwise. |
| Embedded labels | Recorded player and city labels require dated contact with the corresponding player or city owner. Training, investment, puppeting and great person expenditure keep a recorded city label only with a global city ID or a matching dated city of the acting owner. Expenditure only names a city owned by the acting player. Liberation keeps the recipient's local city ID when that player is met; a matching handover and preceding conquest can identify a known occupier. The liberation hook's own city label is discarded. |

| Join | Required evidence |
| --- | --- |
| City owner | A unique civilization match for a major or the barbarian slot. For the shared `City-States` label, use a readable founding or capture at the plot, or a unique name match when there is no ownership boundary. After a gap, a visible city can also be linked to a known city-state when its name and owner-coded city key agree. Ambiguity leaves the owner hidden. |
| Event position | A unique earlier readable city row matching city ID and owner, with no intervening change. Founding uses the same-turn city at the plot under the founder. Trade routes keep separate endpoints and `CapitalChanged` locates the new capital. Without a matching city row, basic event access gives a coarse location grade only for `CityCreated`, `CityConvertsReligion`, `CityPuppeted`, `CityRazed` and `CityCaptureComplete`. |
| Trained unit | A unique visible same-turn `UnitCreated` with matching player and unit IDs and a recorded type name. A launch can use the unique creation that came before training. The game database lookup classifies the matched type for its owner. |

Stock production reports cover settlers, nuclear weapons, religious units, traders, workers, and unique units separately. Other production can use a land, naval, air, missile, or general report. Religious units bought with Faith are eligible; other purchases and completions without a recorded unit type are skipped. A matching named Great Person birth uses the birth story.

- Facts cite the recorded source and any `relatedSources` used in joins.
- A player's static name cites the national row that made the player visible.
- A public game setting has no dated source; map dimensions and wrapping stay private.
- Use [Inspect cutoff](../replay.md#read-replay-diagnostics) to see the source rows and lifecycle limitations behind a replay.

## Add a fact

1. Check that the evidence exists in MCP's projection. When it does not, extend `newspaperEventConfigs` or the city and player field lists, and add a visibility test under `mcp-server/tests/newspaper/`.
2. Add the fact to the builder for its subject under `vox-agents/src/newspaper/editorial/facts/`. Keep the original source rows attached, so the audit and the reader's source inspection still work.
3. Decide when the fact is missing, and return hidden then.
4. Add a row to the matching table on this page with its meaning and what it is inferred from.
5. Add a focused test under `vox-agents/tests/mock/newspaper/editorial/facts/` with a present value, a hidden value and a first observation.
