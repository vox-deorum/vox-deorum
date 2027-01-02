# Newspaper trigger facts

Use this reference to choose a subject, look up its fields, or trace a trigger's evidence. The **receiver** is the player the newspaper is written for. **Stored facts** come from recorded rows; **inferred facts** combine those rows to answer questions such as who owned a city before a capture.

```mermaid
flowchart LR
    R["Recorded game rows"] --> P["MCP: project visible evidence"]
    P --> F["Fact builders: fields and sources"]
    F --> T["Triggers: test, cite and rank"]
```

| Subject | Evaluated once per |
| --- | --- |
| [`city`](#city) | City on a revealed plot at the cutoff |
| [`monopoly`](#monopoly) | Our revealed resource with known award readings at both ends of the reporting period |
| [`player`](#player) | Known major or city-state at the cutoff, including the receiver |
| [`event`](#event) | Permitted event of the rule's chosen type in the reporting period |
| [`pair`](#pair) | Two visible players with a known war or peace observation |
| [`incident`](#incident) | Inferred declaration, settlement or observed war opening in the reporting period |
| `world` | Check, using globals such as `game.world` or `self` without a bound subject |

## Where to look

| Task | Read |
| --- | --- |
| Find visible inputs and field names | [Visibility](#visibility-and-subject-access), [naming](#naming) and the subject tables above |
| Find inputs shared by all rules | [Globals](#globals), including victory progress, trade, world readings and Congress |
| Compare turns | [Reading the past](#reading-the-past) |
| Diagnose a stopped rule or inspect its sources | [Hidden facts](#hidden-and-missing-facts) and [evidence](#evidence-the-facts-rely-on) |
| Extend a builder | [Add a fact](#add-a-fact) |

## Visibility and subject access

MCP projects recorded data for the receiver. [News visibility](../visibility.md#what-the-editor-receives) owns the rules for contact, admission and redaction.

| Input | What can reach a rule |
| --- | --- |
| City | The projected record for a revealed plot can include production, food, unhappiness causes and buildings for foreign and own cities. Fields still need readable recorded values. |
| Player | Dated contact admits the player. Met majors can expose policy names, ideology and military strength; some national fields stay with the receiver's team. A visible identity can have no recorded national values. |
| Configured generic event | The default admits an event naming a met civilization or team member, then projects the allowed fields. Teasers and events with no named civilization follow separate rules. Some types, such as upgrades or gifts to city-states, have extra access or participant guards. |
| Public or private event | Congress outcomes are public with dated anonymity. Espionage reports go to the spy's owner and an eligible defender; election results go only to the affected player. |

### Access grade facts

An **access grade** describes how well the receiver knows a subject; it affects the score and wording. See [grade thresholds](../visibility.md#access-grade), [score constants](constants.md#access-scores) and the [access fact builder](../../../../../../vox-agents/src/newspaper/editorial/facts/access.ts).

| Fact | Meaning |
| --- | --- |
| `access.level` | `exact`, `coarse` or `rumor` |
| `access.source` | Basis for the grade, such as `party`, `diplomat`, `spy`, `revealed`, `met` or `unmet` |
| `access.points` | Network points when the grade includes them |
| `access.score` | The adjustment from the catalogue's access constants |
| `event.access.city` | A separate grade for the event location, when projected |
| `event.access.terms` | A separate grade when deal terms pass projection; see [foreign deals](../visibility.md#foreign-deals) |
| `player.access.terms` | The terms level our recorded diplomat and points support at this court, when the player's grade comes from that diplomat. Read the actual event for a particular treaty. |
| `incident.access.terms` | The terms grade of a matched peace deal when projected, without a score field |

Use `event.get('access.score') ?? 0` for an optional adjustment or let the [place stakes](constants.md#stakes) include it. Event and city stories inherit their subject's level. Other rules can set [`access`](overview.md#trigger-entries), for example to `player.access.level`.

An unmet player link exposes only `anonymous`. In `values`, `nameOf(event.player)` uses the subject's name or, for an anonymous link, a generic phrase from `anonymousNames` in [editorial defaults](../editorial.md#access-levels-in-print). A teaser can be recognized by the `unmet` access source.

## Naming

| Stored value | Fact example |
| --- | --- |
| Column names become camelCase; recorded labels keep their spelling. | `FoodPerTurn` → `city.foodPerTurn`; `player.era === 'Medieval Era'` |
| A readable boolean can be false. Empty numeric or boolean columns are hidden. | `!city.isPuppet` can match a recorded false; `player.score > 100` needs no separate number check. |
| Normalization depends on the fact. Nullable text can use `null` for none. | `city.majorityReligion` can be `null`. |
| A recorded list becomes an array, including a known empty list. Some fields also accept explicit null. | `city.wonders.includes('Petra')` tests a readable array; see [stored city facts](#stored-city-facts). |
| A resolved reference links to another subject. | `city.owner.era`, `player.capital.population` |

## Globals

Every expression can read these. City, player, pair and event facts also expose stock [stakes](constants.md#stakes), such as `pair.other.stake.front` when the receiver is in the pair.

| Name | Contains |
| --- | --- |
| `self` | The receiver, as a `player` |
| `players` | Every known player, including `self` |
| `cities` | Every city the receiver can see |
| `events` | Permitted events in the trigger's window in [event order](#event) |
| `findEvent(type, test)` | Returns the first matching event of one type in window order, or `undefined`. For example, `findEvent('CityConstructed', e => e.get('worldWonder') === true)`. |
| `eventsOf(...types)` | Permitted events of the named types in the same window and order. Repeated names add no duplicates. Unknown types contribute no rows. |
| `unitReportBucket(event, pool)` | Report category for an admitted event in one window's stock production, own loss or enemy loss pool, or `null` if it has no bucket. Classification adds no citation. See [unit reports](war-and-peace.md#unit-reports). |
| `turn` | The **cutoff**, the check's last eligible game turn |
| `game` | `speed` (the recorded game speed name), `speedMultiplier`, `mapSize`, `startEra`, `maxTurns`, plus `monopolyOpportunities`, `congress`, [`victoryProgress`](#victory-progress), [`trade`](#trade-partner-share) and [`world`](#world-history) when their evidence exists |
| `press` | Publication memory: `issues` (published issue count) and `lastIssueTurn` (turn of the latest issue, or `null`) |
| `printed(ruleId, subject?)` | `{turn, count}` for published articles a rule supported, or `null` when none. The optional `subject` limits the count to one city, player or pair. See [publication memory](overview.md#publication-memory). |
| `held`, `crossed`, `dropped`, `pct`, `changed` | [Dated comparisons and tests](#reading-the-past) |
| `activeResolution(prefix)` | [Congress lookup](#congress) by the start of a name |
| `distance(a, b)` | Hex distance between players, cities, plots or events. See [distance](constants.md#distance). |
| `nameOf(subject)` | A subject's name, or a generic phrase for a civilization the receiver has not met. See [access grade facts](#access-grade-facts). |
| `majorsWith(path)` | How many known majors have a readable number at that path, such as `majorsWith('score')` or `majorsWith('before.score')` |

The trigger's **window** defaults to the [reporting period](../../reader/replay.md#set-the-reporting-window), from just after the previous check through the cutoff. A custom `window` changes comparisons and scoped events. Bound event and incident subjects still come from the reporting period.

## City

`city` uses the `CityInformations` row readable at the cutoff, plus inferred facts.

### Stored city facts

| Group | Facts |
| --- | --- |
| Identity and status | `id`, `name`, `x`, `y`, `population`, `majorityReligion`, `defenseStrength`, `hitPoints`, `maxHitPoints`, `isCapital`, `isPuppet`, `isOccupied`, `isCoastal`, `wonders`, `razingTurns`, `resistanceTurns` |
| Detail | `foodStored`, `foodPerTurn`, `productionStored`, `productionPerTurn`, `currentProduction`, `productionTurnsLeft`, `goldPerTurn`, `sciencePerTurn`, `culturePerTurn`, `faithPerTurn`, `tourismPerTurn`, `happinessDelta`, `unhappiness`, `buildingCount`, `importantBuildings`, `greatWorkCount` |

The [city builder](../../../../../../vox-agents/src/newspaper/editorial/facts/city.ts) normalizes each field. Recorded `Wonders` and `ImportantBuildings` lists read as arrays, including `[]` and Lua's empty object as a known empty list. Explicit null or blank text can read as `null`; omitted data stays hidden.

`city.happinessDelta` is net local happiness. `city.unhappiness` gives the recorded causes: `culture` (boredom), `gold` (poverty), `science` (illiteracy), `distress`, `religion`, `isolation`, `famine`, `pillaged`, `buildings` and `specialists`. An empty object gives zeros; a missing or malformed breakdown is hidden. `top` is the largest positive cause, with ties broken in that order, or `null` if none. Occupation and empire-wide unhappiness are outside the breakdown; population caps, resistance, razing and puppet rules can also make it differ from the net value. The strategist's city report gives only net happiness.

`player.complaintShare(causes)` uses cities with a readable, non-null `unhappiness.top`. It returns the share whose leading cause is in `causes`, or 0 if there are no eligible cities or the list is unavailable.

### Inferred city facts

| Fact | Meaning | Inferred from |
| --- | --- | --- |
| `owner` | The owning `player` | The [recorded owner match](#evidence-the-facts-rely-on) |
| `own`, `foreign` | The receiver owns it, or another player does, respectively | `owner` |
| `capitalLink` | `Disconnected`, `Connected` or `Industrial`. Excludes the capital itself. | Our continuing city's readings at the reporting boundary (`city.previous`) and cutoff, with the same capital throughout |
| `fullBlockade` | Whether the city is fully blockaded. A lifted blockade can leave some approaches closed. | Our continuing city's readings at those same dates, even when the capital moves |
| `distance.own` | Hex distance to the nearest city of the receiver; 0 for the receiver's own cities | City coordinates |
| `distance.capital` | Hex distance to the receiver's capital | City coordinates and `self.capital` |
| `damage` | Share of hit points lost, from 0 (undamaged) to 1. Hidden when the maximum is not positive. | `hitPoints` and `maxHitPoints` |
| `nearestOwn` | The receiver's `city` closest to this one | City coordinates |
| `founded` | Recorded founding turn, or an estimate from first sighting | A `PlayerCityFounded` or `UnitCityFounded` event at its plot; otherwise the first continuous sighting after recording began, if loaded history reaches the start |
| `captured` | The latest capture: `turn`, plus `from` and `by` (players) and `conquest` when known | `CityCaptureComplete` and `CityFlipped` within this city's history |
| `formerOwner` | The `player` who owned it before the current owner | `captured.from`; otherwise the most recent different owner in the same city's continuous observations |
| `trained` | Units completed inside the window, with `turn` and, when known, `unit` (type), `withGold`, `withFaith` and `port` | `CityTrained` and the [unit creation match](#evidence-the-facts-rely-on) |
| `built` | Buildings and wonders completed inside the window, each with `turn` and `building` | `CityConstructed` events and additions to `wonders` |
| `conversions` | Religion changes inside the window, each with `turn` and `religion` | `CityConvertsReligion` events at its plot and changes to `majorityReligion` |
| `events` | Every permitted event inside the window that names this city or its plot | Event city IDs and coordinates |
| `ourSpyPresent` | The receiver's spy is stationed in this city | The receiver's `PlayerSummaries.Spies` roster, matched by location to a unique recorded city and owner; see [roster readings](#covert-presence-and-roster-points). |
| `ourSpyPoints` | The network points of the receiver's spy in this city | The same roster reading as `ourSpyPresent`; a readable absence gives 0. |
| `is.<name>` | A [shortcut](constants.md#shortcuts), such as `city.is.neighbor` | The catalogue |

The `neighbor-puppet-annexed` rule infers annexation from `city.before.isPuppet && !city.isPuppet && city.isOccupied` and an unchanged owner.

For the receiver's own training, `port` needs a readable city name at the event date and both purchase flags explicitly false. Exactly one creation must match earlier that turn, and it must record the unit type. That unique earlier creation takes precedence even if another match comes later. The generic join can also match a unique creation later in the turn; see [evidence joins](#evidence-the-facts-rely-on). The [ship launch replay](../replay.md#replaying-front-reports-and-ship-launches) adds a naval filter in its probe.

## Player

`player` combines a player's identity from `PlayerInformations` with the `PlayerSummaries` row readable at the cutoff.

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

`Cities` is the recorded `cityCount`; `player.cities` lists visible cities. The [national projection](../../../../../../mcp-server/src/newspaper/evidence/projection.ts) and [player builder](../../../../../../vox-agents/src/newspaper/editorial/facts/player.ts) decide which stored fields reach each subject. For example, foreign major policy branches can be readable while team fields such as current research, the next policy countdown, science and faith per turn, trade routes and military supply are withheld. A visible identity can still be readable when national values are missing.

`self.goldPerTurn` is net income per turn. `self.happinessPercentage` is national happiness on a 0 to 100 scale, with 50 in balance.

### Inferred player facts

| Fact | Meaning | Inferred from |
| --- | --- | --- |
| `self` | This player is the receiver | Identity |
| `cities` | The player's cities that the receiver can see | `city.owner` |
| `capital` | The player's capital `city` | The city with `isCapital` among `cities` |
| `distance` | Smallest hex distance between any city of this player and any city of the receiver; 0 for the receiver | City coordinates |
| `outgoingTradeRouteCount` | Number of route records at the cutoff. An empty map gives 0; a missing or malformed map is hidden. | `outgoingTradeRoutes` |
| `ideology` | The player's ideology name, or `null` when the record shows no matching branch. Hidden when branch data is unavailable. | Keys of `policyBranches` and the catalogue's `ideologies` list |
| `atWar`, `wars` | In at least one known war, and the known opponents | `relationships` |
| `enemy`, `friend` | At war or in declared friendship with the receiver, respectively | `relationships` |
| `ally` | Defensive pact with the receiver, or a city-state allied to the receiver | `relationships`, `majorAlly` |
| `vassal`, `master` | The receiver's vassal, or the receiver's master | `relationships` |
| `relation(other)` | The relationship with any other player: `war`, `friend`, `pact`, `vassalOf`, `masterOf`, `warScore`, `denouncedThem`, `denouncedByThem`, `openBordersTo`, `openBordersFrom`, `proximity`, `warWeariness`, `influence`, `protected` | `relationships`, through the [relationship parser](../../../../../../mcp-server/src/diplomacy/relationships.ts) |
| `rank(field)` | Position among known majors with a visible number on that date. Equal numbers share a position. If only our score is visible, it ranks 1 in a comparison of one. | The named fact across `players` |
| `events` | Every permitted event inside the window that names this player or its team | Event player and team IDs |
| `ourDiplomatThere` | The receiver has a diplomat posted to this foreign major's capital | The receiver's spy roster, including vassal diplomats schmoozing at the recorded capital |
| `ourDiplomatPoints` | The network points of the receiver's diplomat at this foreign major's capital | The same roster reading as `ourDiplomatThere`. A readable absence gives 0. |
| `theirDiplomatHere` | This foreign major has a diplomat at the receiver's capital | That player's spy roster, read separately from our own |
| `is.<name>` | A [shortcut](constants.md#shortcuts), such as `player.is.rival` | The catalogue |

Diplomat facts apply to known foreign majors; see [roster readings](#covert-presence-and-roster-points) for availability and dates.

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

On a city-state, `questDeadlines` lists the engine end turns of the receiver's timed quests, read from the receiver's own [quest records](../../../../mcp-server/knowledge/overview.md); `questObservationTurn` dates that reading. For recognized quests (trade route, diplomatic mission bonus, barbarian horde, connect a resource, build a wonder or national wonder, generate a Great Person), `questTerms` gives `type`, `condition`, `deadline` and any potential `reward` joined from the record's reward lines. Other quests still count toward the deadlines. Quests that target a player, city, spy mission or religion stay out of the terms. Rows recorded before quest records existed give neither fact, so quest stories stay quiet for those turns. So does a reading whose receiver seat is missing or holds a malformed record, while a confirmed empty seat gives an empty `questDeadlines`. A missing countdown in a later reading leaves the outcome open.

On a known foreign major, `culturalInfluenceChanges` reads dated `VictoryProgress` observations. `outgoing` compares our tourism with their culture; `incoming` compares their tourism with ours. Either direction can be unknown.

### Relationship direction and access

Each `relationships` entry describes its own summary. `relation(other)` combines the newest observations of both players. Basic relationship flags can read false when no entry establishes them; that leaves peace unconfirmed. Conflicting war evidence or an unresolved relationship that could conceal the pair hides the war flag and score.

| Fields | Direction and access |
| --- | --- |
| `denouncedThem`, `denouncedByThem` | The subject denounced the other player, or the reverse. A positive reading wins a same-turn disagreement. A negative reading needs a detailed recorded summary for the denouncing player. |
| `openBordersTo`, `openBordersFrom` | The subject granted borders to the other player, or the reverse. Each needs the grantor's own entry; a negative reading needs a detailed recorded summary. |
| `proximity` | The recorded label, such as `Close`, preferring the subject's entry if both are current. |
| `warWeariness` | The subject's own reading on a 0 to 100 scale, recorded for a visible major at war with another major. |
| `influence`, `protected` | A major's signed influence over a city-state and whether it protects it. Either side can supply the reading. |

Use `player.relation(other).knows('openBordersFrom')` to check whether the reverse grant is readable.

### Policy names

Each helper returns `true` on an exact recorded match and cites the national row, or `undefined` when the name cannot be established.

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

For a recorded gain, the paper can say we know the technology too. For a recorded loss or missing history, [nearby-team-gains-technology](../../../../../../vox-agents/newspaper/triggers/science.json) can still report the foreign discovery. A matching estimate in `self.currentResearch` gives the story an 8-point boost and supplies `ourResearchTurns`.

For a single named rival, `theirLead` and `previousLead` subtract our technology count from theirs at the cutoff and the start of the reporting period. A positive number means they lead. If both sides gained a technology and the lead held, the paper can name our latest gain (`ourTech`) alongside theirs. Missing figures rule out only the comparisons that need them.

### Covert presence and roster points

Covert presence comes from matching the recorded spy roster by role and location. See [visibility limits](../visibility.md#known-limits). A nonnegative network balance can identify gathering or schmoozing across game languages. A clear miss or empty roster gives false for presence and 0 for our points; a missing roster, ambiguous match or unrecognized state without a balance leaves the reading hidden.

Presence and points affect [grade and score](#access-grade-facts); city and national fields still require readable evidence. Subject facts read the cutoff roster, including `event.player.ourDiplomatThere`. The event's own grade, including its terms grade, uses the latest applicable diplomat roster from an earlier turn. Spending can reduce the recorded balance while the game still grants its bonus.

## Event

An `event` is one permitted `GameEvents` row. Use the subject for one report per event and a scoped list for counts or comparisons.

| Read | What it cites |
| --- | --- |
| Bound `event` or an entry from `player.events` or `city.events` | Resolving the entry cites its row and related sources. Reading only the list's `length` does not cite its entries. |
| Global `events` and `findEvent(type, test)` | Taking an entry or reading only `type`, `turn` or `id` adds no citation, even with `get`, `knows` or reflection. Reading other facts can cite the row and related evidence. |
| `eventsOf(...types)` | Cites every matching row when called, in window order (report turn, then row ID). The argument order, a repeated type or an early exit from `.some()` does not change the citations. |

Use `eventsOf('PlayerCityFounded').length` to cite the founding rows it counts. A count or positive match on `events` that reads only event identity needs another source to support the story.

### Event fields

| Fact | Meaning |
| --- | --- |
| `type` | The recorded event type, such as `CityCaptureComplete` |
| `id` | The recorded event's row ID |
| `turn` | The report turn, usually the recorded turn. A [defender's spy report](#espionage-reports) can advance the date; its operation citation keeps the original date. |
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

A player ID of -1 means nobody and supplies no player link. [News visibility](../visibility.md#anonymity-and-teasers) explains when player and team links become anonymous and city labels are withheld.

### Event types

Use [`newspaperEventConfigs`](../../../../../../mcp-server/src/newspaper/evidence/projection.ts) for eligible types and projected payloads, and the [event fact builder](../../../../../../vox-agents/src/newspaper/editorial/facts/event.ts) for authored names, links and derived values. These cases need special care:

| Event | Derived facts and limits |
| --- | --- |
| Founding, capture, liberation and razing | `PlayerCityFounded` and `UnitCityFounded` use the founder's same-turn city for location. A capture can link `oldOwner` and `newOwner`. A liberation gets `cityName` and its plot from a single readable handover matching the turn, parties and new city ID. Naming the former occupier also requires the prior conquest. `CityRazed.player` is the owner destroying the city. See [city joins](#evidence-the-facts-rely-on). |
| `CapitalChanged`, city celebrations | `CapitalChanged` locates the new seat; its stock story skips first capitals assigned at founding. `CityBeginsWLTKD.change` gives turns added; `CityEndsWLTKD.cityName` needs a dated match. |
| `StealPlot` | `fromPlayer` lost the plot and `toPlayer` (also `player`) gained it. The stock rule groups plots by turn and this ordered pair. The hook does not distinguish purchases from culture bombs. |
| `GoodyHutReceivedBonus`, `GoodyHutTechResearched` | `goodyKey` identifies the reward. Recognized keys supply a printable `ruinsFind`. A named technology discovery takes precedence over the same turn's `GOODY_TECH` bonus and the matching team research story. `GOODY_SCIENCE` gives research progress and can print separately. |
| `PlayerEndOfMayaLongCount` | `oldBaktun` ended and `currentBaktun` begins. The story requires a one-step increase. |
| `TeamTechResearched`, `TeamSetEra` | `tech` names the technology; negative `changeAmount` is a loss and a gain can be research, a grant or theft. `newEra` gives the era name. |
| `PlayerGoldenAge` | `starting` is true for a positive award or extension with a recognized flag, or a start flag without `turnChange`. An end flag with zero change is false; other cases stay hidden. |
| `CityTrained`, `CityConstructed`, `BuildFinished` | Training adds `unit` from a creation match. Our completions can add `unitCategory` and `uniqueUnit`, `uniqueBuilding` or `uniqueImprovement` as applicable. Construction can add `worldWonder` or `nationalWonder`; `event.is.notableBuilding` checks the city's important buildings or whether the receiver is in the Ancient Era. |
| `UnitPromoted`, `UnitUpgraded`, `UnitConverted` | Promotion can supply `unitLevel`. Upgrades can name `oldUnit` and `newUnit` as individually permitted. Conversion supplies an upgrade when marked as such and no matching upgrade hook covers the owner and unit pair that turn. |
| `UnitCreated`, `GreatPersonExpended`, `GreatWorkCreated` | A named Great Person can supply `person` and `kind: 'born'` or `'expended'`. Expenditure names only a city of the acting owner. Great Work creation gives `greatWork` without a destination city. |
| `CombatResult`, `UnitKilledInCombat`, `UnitCaptured` | Combat can identify known units with global object IDs. A kill can count as a casualty even when no person can be named; a matched lethal capture and earlier creation can supply `person` and `kind: 'died'`. A live capture can recover `unit` from a global ID, a matching kill or, for a participant, an earlier matching creation. Identifying `capturingUnit` needs a known captor and a global ID or matching kill. |
| `PlayerTradeRouteCompleted`, `PlayerPlunderedTradeRoute` | Routes keep separate endpoints and a named `domain`. A plunder may supply `plunderGoldValue`; the plundering unit and category need a known owner and a global object ID. |
| Scripted city and empire events | `eventName` or `choiceName` comes from the catalog. A choice with `mayFail: true` records the selection before the roll; leave its outcome open. |
| `EspionageResult`, election results | Espionage offers `perspective` (`source` or `target`), `spyResult`, `spyResultWord` and, where readable, city and parties. An election gives the affected `player`, signed `influenceChange` and `cityState` when resolved; a failure requires a recorded spy. |
| `ResolutionResult` | Public `isEnact`, `passed` and `resolutionType`. A player `decision` is named or anonymous; a recognized non-player choice can keep its number. `proposerName` and the proposer link require dated contact. A confirmed win adds `diplomaticVictory`. |

The [game catalog](../../../../../../mcp-server/src/newspaper/evidence/game-catalog.ts) resolves IDs, classifies units and marks wonder completions. National wonders are buildable, visible buildings limited to one per player, excluding palaces and corporation buildings. See [visibility limits](../visibility.md#known-limits) for wonder teasers without a catalog. Live and replay rebuild a missing, unreadable or outdated catalog; if an old replay cannot rebuild a catalog that lacks chance screening, scripted choices are omitted.

For combat kills and live captures involving the receiver, `uniqueUnit` follows the victim's civilization when there is a valid opposing player. The receiver's first qualifying completion of each unique item adds `firstUniqueCompletion: true`; see [unit reports](war-and-peace.md#unit-reports) for the purchase and founding exclusions.

### Deal classification

A structured `DealMade` can carry `fromPlayer`, `toPlayer`, `deal.from`, `deal.to` and `deal.clauses`. Each clause gives `type`, `giver` (player ID) and recorded `data1` and `data2`; resources and technologies can add a catalog `itemName`.

The foreign treaty rule pairs each side's terms with its own clauses in order. In `{{fromGives}}` and `{{toGives}}`, resource quantities count shipments. For example, “1 Pearls” becomes “1 shipment of Pearls.” A payment of “3 Gold per Turn” keeps its own unit.

The [deal classifier](../../../../../../vox-agents/src/newspaper/editorial/facts/deal.ts) recognizes `deal.kind: 'peace-treaty'` whenever the projected clauses include one. Other headline, tier and angle classifications need the receiver to sign and readable labels for both sides. Foreign stories can still read retained clauses for pacts, research agreements and third-party pledges, or report projected treaty terms. See [foreign deal policy and examples](../visibility.md#foreign-deals).

The highest rank supplies the **headline clauses**; all lower ranks become **extras**.

| Rank | Clauses (kind) |
| --- | --- |
| `crisis` | We become a vassal (`vassalage-deal`) |
| `major` | They become our vassal (`vassalage-deal`), a vassal release (`vassal-release-deal`), a third-party war pledge (`third-party-war-deal`), cities (`city-deal`) |
| `agreement` | Defensive pact (`defensive-pact-deal`), friendship (`friendship-deal`), research agreement (`research-agreement`), peace pledge (`third-party-peace-deal`), vote commitment (`vote-deal`) |
| `transfer` | Technologies (`technology-deal`), maps (`map-deal`), strategic resources (`resource-deal`) |
| `routine` | Open borders (`open-borders-deal`), embassy (`embassy-agreement`), luxury or unclassified resources (`resource-deal`) |
| `money` | Gold and gold per turn (`gold-deal`) |

| Field | Value |
| --- | --- |
| `deal.importance` | Story tier: `crisis`, `major` or `routine` for those ranks; `notable` for agreement, transfer and money |
| `deal.kind` | The one headline clause type; `accord-deal` when the headline clauses have several types; `gold-deal` when the highest rank is money; `peace-treaty` for any deal with a peace treaty |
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

The receiver's resource summary supplies classifications: text such as `available / total` for strategic resources and a number for luxuries. Strategic resources outrank luxuries; `deal.resourceKind` is `null` if any headline resource is unclassified.

`dealRelationBefore` and `dealPairBefore` read the partner before the deal; `dealRelation` gives the deal-turn reading when the earlier relation is missing. The partner stake uses earlier ties when available. A renewed pact, friendship or open borders agreement needs the same tie on the prior turn, in both directions for mutual open borders.

Vassal rules look for deals between the last old and first new relationship observations. A master's release can account for each vassal lost in that interval even if a third party paid; a released vassal can report its own freedom without a classified deal story.

For third-party pledges, `event.commitment` gives each signer (`actor`, `partner`) and the known members of the teams each pledged to fight or make peace with (`targets`, `partnerTargets`). The foreign desk leads with war in a mixed deal and needs identifiable parties. See [deal patterns](examples.md#agreements-and-great-people).

### Espionage reports

A defender's report needs the first later `PlayerDoTurn` for that exact defender on the same or next game turn. A missing marker or a matching city loss between the operation and the marker prevents the report. The marker changes `event.turn` only if it advances the game turn, and the operation citation keeps its original date. The recording does not establish that the game delivered a notification.

| Spy result | Defender report |
| --- | --- |
| `Identified`, `Killed` | Can name the source when readable; otherwise the stock report uses “an unknown country.” |
| `Detected`, `KilledNotIdentified` | Source is anonymous. |
| `Undetected` | No defender report. |

The source can read the recorded technology name and a positive `amountStolen` when available. With no name, the [operation projection](../../../../../../mcp-server/src/newspaper/evidence/espionage-operations.ts) needs exactly one positive named gain for the source team within the next ten event IDs on that turn, and exactly one operation matching that gain. The gain adds a citation, but research or a grant could also explain it. Even a killed spy may have succeeded. See the [private espionage replay](../replay.md#replaying-private-espionage-reports).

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
| `concessions` | For peace: each visible concession as its recorded term, empty when none are visible. The peace treaty itself, third-party peace clauses and vassalage are excluded. An older clause without a recorded term falls back to a plain word for its type. |
| `initiatorGives`, `targetGives` | For peace: the concessions each player gives, joined for printing, or `null` |
| `conceder`, `recipient` | For peace: the `player` who gives the concessions and the one who receives them, both `null` when each side gives terms |
| `angle` | For peace: `they-paid`, `we-paid`, `traded` or `conceded`, read from the giver and the receiver's role |
| `capitulation` | For peace: a new capitulated vassal relationship followed |

## Monopoly

The `monopoly` subject compares the owner's revealed resource at the previous publication boundary and cutoff, even for a custom window. Each `resource` has `previousStatus` and `status` (the highest award: `NoMonopoly`, `Strategic` or `Global`), plus current `controlledCopies` and `totalCopies`. Both readings are cited. A Congress ban can change the award without changing counts. Missing either reading hides the subject. For example, if Coal is newly revealed under our mines, its first bonus sets a silent baseline.

## One copy short

`game.monopolyOpportunities` lists each `resource`, `target` (`Strategic` or `Global`), `controlledCopies` and `totalCopies` newly in range since the reporting boundary and still in range at cutoff. For example, 5 of 10 Silk can qualify if one more copy would beat the current holder and no ban applies.

The paper compares the last linked checkpoint through the boundary with the final linked reading each turn. A resource first revealed in range qualifies when the earlier checkpoint recorded previews for other resources. A known exit or award ends a run. Missing readings cannot establish a change, and a missing cutoff reading means no story. A skipped issue keeps the same boundary. The Economy brief cites the prior reading, entry and cutoff.

## Victory progress

`game.victoryProgress` gives the latest recorded observation through the cutoff. `observedTurn` dates the reading and `before` gives the last observation at or before the previous check when a newer row exists. A track is absent when it has no usable reading. The server resolves each standings label to one major known at the observation and cutoff and checks that the needed values are readable. See the [victory projection](../../../../../../mcp-server/src/newspaper/evidence/victory-progress.ts).

| Fact | Meaning |
| --- | --- |
| `domination.capitalsNeeded` | Number of original capitals in the game |
| `domination.players` | `player`, `capitalsControlled` and `capitalsPercentage` from a readable capital list and percentage. The [normal collector](../../../../../../mcp-server/lua/get-victory-progress.lua) lists players with at least two capitals; projection counts the recorded list without applying that minimum. |
| `science.partsNeeded` | Required spaceship parts, including repeated parts. Older recordings may omit this total. |
| `science.players` | Known major civilizations with `apolloComplete`, `partsCompleted` and, when available, `partsPercentage`. The recognized pre-Apollo status gives each major known on both dates `apolloComplete: false` and `partsCompleted: 0`. |
| `domination.contender`, `science.contender` | Link to the recorded contender when the receiver has met that player |
| `culture.civsNeeded`, `culture.players` | Number of other living majors and the `influentialCivs` count for each known major. The count includes Influential and Dominant without naming any of their targets. |
| `influences` | Cultural readings involving the receiver from the same `VictoryProgress` row. Each gives a known `rival`, `direction` (`incoming` or `outgoing`), `percentage` and `influential` (Influential or Dominant). A missing reading leaves that direction unknown. |
| `diplomatic.votesNeeded`, `diplomatic.players` | Diplomatic victory vote threshold and the starting `delegates` for each known major. Starting delegates measure voting strength before a ballot; they do not show how anyone voted. |

For example, if Morocco has won over six of seven rivals, a Brazilian paper can identify Brazil as the last holdout when Morocco's incoming influence is below Influential. If Morocco has already won over Brazil, the paper knows someone else is holding out. Only Morocco's own paper can use outgoing readings to name that rival.

## Spare resources

`game.spareResources` lists possible trades at cutoff and is absent when none qualify. A supplier needs more than one available unit of a single resource. For a luxury the buyer needs zero. For a strategic resource the buyer can have one or fewer available, including a deficit. Read the first number in `available / total`. An absent resource gives no reading.

Each lead names the goods in `resource` and gives two flags, `luxury` and `outbound`. For a Silk export, the condition `luxury && outbound` is true and `{{resource}}` prints “Silk”. The Writing Desk reminds the writer to keep `luxury` out of the copy.

Named matches require visible major civilizations at peace and matching resource readings on the cutoff turn. A domestic surplus can stand alone. Each lead also gives the partner's `access`, and `partner`, `partnerId` and buyer availability (`buyer`). Those last three are null for an unnamed export, which uses exact home access. Available goods can include imports, so a lead establishes neither a legal offer nor its price.

The list starts with the highest `priority`: imports for a strategic deficit or a missing luxury below 50 happiness (3), other buyers at zero or less (2), strategic buyers with one (1), then unnamed exports (0). The column rotates among tied leaders by publication count and waits `medium` after printing.

## Trade partner share

`game.trade` uses the receiver's own `OutgoingTradeRoutes` snapshots. Shares are fractions of active outgoing routes, including domestic routes in the denominator and excluding unused capacity. A destination that cannot be matched to one known player still counts toward `totalRoutes` and `unresolvedRoutes`, but gets no partner entry.

| Fact | Meaning |
| --- | --- |
| `game.trade.current` | Latest readable route mix: `turn`, `totalRoutes`, `unresolvedRoutes`, and `partners`. Each partner has `partner` (a player), `routes`, `share`, and `dominant`. |
| `game.trade.history` | Dated route readings with the same fields, oldest first in the trigger window. |
| `game.trade.newDominantPartners` | Changes in the window where a partner reached a strict majority and had at least two routes. For example, two of four routes is a tie; two of three is dominant. |
| `game.trade.lostPartners` | Changes in the window where a partner fell to zero routes after holding at least two routes and at least one third of the total. |

Both change lists give `partner`, `turn`, `previousTurn`, `routes`, `share`, `totalRoutes`, `previousRoutes`, `previousShare` and `previousTotalRoutes`. A change needs two readable snapshots with resolved destinations, so a missing snapshot breaks the comparison. Losses also give `completed`, `plundered`, and `warDeclared`, from matching `PlayerTradeRouteCompleted`, `PlayerPlunderedTradeRoute`, and `DeclareWar` events between the two snapshots. Those events explain a loss; the snapshots establish it.

The [trade rules](../../../../../../vox-agents/newspaper/triggers/trade.json) compare the majority on the day it formed with `current`. A plundered partner loss in the same interval adds 8 points to the new majority story. The [trade templates](../../../../../../vox-agents/newspaper/templates/trade.json) can combine the two accounts, for example when a partner goes from two routes out of four to two out of three without gaining a route.

## World history

`game.world` describes the world as the receiver has seen it. `game.world.history` gives `turn` and the same counts and lists for each covered turn in the trigger window. A count is absent when its evidence is unavailable. An eliminated civilization keeps its last recorded summary, which can still list a city and a war. The recorder summarizes every living major together, so world facts leave a major out from the first date its summary is missing, unless a visibility gap explains it. It comes back with its next summary, for example after a liberation.

| Fact | Meaning |
| --- | --- |
| `game.world.activeWars`, `game.world.activeWarCount` | Known wars, counted once per pair of met players. Each entry has `a`, `b`, and `turn`. Sources are projected diplomacy summaries and permitted `DeclareWar` or `MakePeace` events. |
| `game.world.firstWarSeen` | The earliest known war in the loaded evidence, with `a`, `b`, and `turn`. A war already under way at the baseline can be the first reading. |
| `game.world.religionsAlive`, `game.world.religionCount` | Distinct observed city-majority religions, from city snapshots and named conversions. Minority followers and unseen cities are not counted. |
| `game.world.religionsLostFromKnownCities` | Entries with `name` and `turn` when a conversion or razing ends the religion's last known city majority. The religion may still have followers or be the majority in unseen cities. A gap in visibility does not establish a loss. |
| `game.world.civilizationsAlive`, `game.world.civilizationCount` | Met major civilizations known to hold at least one city, from national city counts and dated city losses. |
| `game.world.livingMajors` | Met major civilizations, us included, not known to be eliminated at the cutoff. One with an unknown city count stays on the list. Use it to count participants or to check that every known civilization meets a condition. |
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

## Reading the past

Use these accessors on the cutoff `city`, `player` or `pair`. A dated city or player uses the latest readable row at or before the date, subject to observation gaps and city lifetime. Dated views keep stored facts and helpers such as `city.owner`, `player.rank(field)` and `player.relation(other)`. An unknown player has no readable relationship on that date.

| Accessor | Reads |
| --- | --- |
| `city.population` | The cutoff value |
| `city.before` | Snapshot at the start of the trigger's `window` |
| `city.previous` | Snapshot at the reporting boundary, just before the first covered turn |
| `city.at(span)` | Snapshot that many recorded turns ago, up to `long` |
| `city.history` | Distinct readable observations inside the window, oldest first |

Pair accessors can read earlier flags and durations across transitions. Earlier war scores from a different phase or across a gap are hidden, and `pair.history` covers only the current phase. A late start may leave its beginning or earlier scores outside loaded history. See the [worked pair rule](war-and-peace.md#pair-facts-in-rules).

| Helper | Test |
| --- | --- |
| `held(subject, test, span)` | Tests each of the last `span` turns. A pair also includes the starting endpoint and needs an actual sample in the current phase at every checked turn. A gap returns false; if the start predates loaded history, the result is hidden. |
| `crossed(now, before, boundary)`, `dropped(now, before, boundary)` | Crosses from below to at or above the boundary, or drops from at or above to below, respectively. |
| `pct(now, before)` | Relative change; 0.25 is a 25% rise. A zero baseline is hidden. |
| `changed(subject, field)` | The fact differs from its value in `before`. |

Pass a scaled [named span](constants.md#spans) or a count of recorded turns to `at` and `held`. Lists support standard JavaScript methods; sort a copy to keep the original intact. First sighting establishes a baseline for later comparisons and can supply a [founding estimate](#inferred-city-facts). A witnessed founding needs a founding event.

## Hidden and missing facts

A **hidden** fact is unreadable: its value may be unrecorded, withheld by projection or outside dated coverage. A readable `false` can be a negative reading, `null` can mean a recorded absence, and `[]` can be a known empty list. An anonymous link gives a readable marker while keeping the identity hidden.

An evaluated bare read of a hidden field stops that expression, including inside a callback. Short-circuit evaluation can skip the read.

| Where | Effect of a hidden read |
| --- | --- |
| Trigger `when`, `values`, grouping, `tier` or `urgent` | Stops the affected subject or group; the audit records the hidden field. |
| Trigger `access` | Falls back to the default story access. |
| Trigger `adjust` entry | Contributes 0 points; other adjustments still apply. |
| Template, variant and style conditions | Counts as false. |
| [Shortcuts and stakes](constants.md#shortcuts) | Propagates to the expression that reads them. |

Use a bare read when the rule needs the value, for example `player.score > 100` in `when` or `civilization: player.name` in `values`. Where absence is expected, `subject.knows(field)` tests readability; `subject.get(path)` reads a dotted path like `city.get('owner.name')`. A missing step returns `undefined` without citing a value. A found value can cite its sources.

Use optional reads for facts such as `tacticalZones`, `questDeadlines`, `game.congress`, `expectedSessionTurn`, `captured`, `formerOwner`, `coveredByDeal`, `plot` or a first sighting's `before`. For example, `players.filter(p => p.get('score') > 100)` can skip missing scores. Under the default [repeat policy](overview.md#repeats), a readable false `when` rearms a rule; a hidden read does not rearm it. Treat expected disappearance as false when it marks the end of a condition.

## Evidence the facts rely on

The [MCP evidence query](../../../../../../mcp-server/src/newspaper/evidence/queries.ts) returns cutoff snapshots, optional comparisons, tactical observations, diplomacy and permitted events after `previousCheckTurn` through the cutoff. With `historyFromTurn`, it also reads a baseline at or before the earlier of that turn and `previousCheckTurn`, plus final observations per subject and turn, gaps and permitted events. Use `-1` to include turn 0. A capture or raze can end city continuity without naming all parties. Missing coordinates or tied recording times can leave stale snapshots and raise lifecycle limitations.

Use [news visibility](../visibility.md) for admission, anonymous teasers, private reports, public outcomes and [deal terms](../visibility.md#foreign-deals). The [projection](../../../../../../mcp-server/src/newspaper/evidence/projection.ts) attaches sources for joins such as these:

| Join | Required evidence |
| --- | --- |
| City owner | A unique major civilization match or the barbarian slot. A hidden owner has no `city.owner` link. For the shared `City-States` label, use a readable founding or capture at the plot, or a unique city name without an ownership boundary. After a gap a city can link to a known city-state when the name and owner-coded key agree. Ambiguity hides the owner. |
| Event position and label | A dated city match for the ID and owner with no intervening ownership change, or the founder's same-turn city at the plot. Some hooks can keep a label with a global city ID. Without a matching city, basic recorded access can still establish a coarse location for `CityCreated`, `CityConvertsReligion`, `CityPuppeted`, `CityRazed` and `CityCaptureComplete`. |
| Trained unit | Normally, one visible `UnitCreated` on the same turn with matching player and unit IDs and a recorded type. The [own-port case](#inferred-city-facts) can prefer a unique earlier creation in that turn. |

Facts cite the source row and any `relatedSources` that support the value. A player's static name cites the national row that made the player visible. Public game settings have no dated sources; map dimensions and wrapping remain private. In a replay, [Inspect cutoff](../replay.md#read-replay-diagnostics) shows the sources and lifecycle limits.

## Add a fact

1. Check that the evidence exists in [MCP's projection](../../../../../../mcp-server/src/newspaper/evidence/projection.ts). When it does not, extend `newspaperEventConfigs` or the city and player field lists, and add a [visibility test](../../../../../../mcp-server/tests/newspaper/).
2. Add the fact to the [builder for its subject](../../../../../../vox-agents/src/newspaper/editorial/facts/). Keep the original source rows attached, so the audit and the reader's source inspection still work.
3. Decide when the fact is missing, and leave it hidden then.
4. Add a row to the matching table on this page with its meaning and what it is inferred from.
5. Add a focused test to the [fact tests](../../../../../../vox-agents/tests/mock/newspaper/editorial/facts/) with a present value, a hidden value and a first observation.
