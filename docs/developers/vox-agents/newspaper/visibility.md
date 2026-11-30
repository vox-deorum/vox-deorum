# News visibility

The Vox Deorum newspaper reports for one player, the **receiver**. MCP records [access per player](../../../../mcp-server/docs/knowledge.md#player-visibility): `0` for none, `1` for partial and `2` for full. `mcp-server/src/newspaper/projection.ts` selects the snapshots, events and fields the editor can read. Vox Agents builds [facts from that evidence](triggers/facts.md#evidence-the-facts-rely-on).

For city and major civilization snapshots, either visible level admits the full set of fields the newspaper uses. Events have their own access and field rules. A **stake** is a [score adjustment](triggers/constants.md#stakes) a story rule can use once its evidence is available.

| Source | What the game shows | What the newspaper can report | Detail | Effect on story score |
| --- | --- | --- | --- | --- |
| [Fog of war and plot sight](#fog-of-war-and-plot-sight) | Revealed map and current sight | Cities on revealed plots; events with recorded sight | Full city snapshot; selected event fields | Readable locations can affect distance scores. |
| [Contact and diplomatic relationships](#contact-and-diplomatic-relationships) | Met civilizations and selected relations; embassies and vassalage can reveal plots | Met majors, known relationships and selected events | National and relationship facts; map reveals can admit full city snapshots | War, friendship, defensive pacts and vassal ties with us can raise relation stakes. |
| [Spies](#spies) | Agent assignments, network points and city screen access when unlocked | City admission through established surveillance in a major's city; our own operation reports and eligible reports about operations against us | Full admitted city snapshot; separate presence, points and operation fields | Our spy's presence and points can raise city and military stakes. |
| [Diplomats](#diplomats) | Network points and passive bonuses, including policy and deal views | Our posts abroad, foreign posts at our capital, and eligible policy or deal events | Our presence and points, their presence, and event detail at the thresholds below | Our posts add to city and player intel stakes. Incoming posts can make news. |
| [Trade routes](#trade-routes) | Trade Route Overview; path revealed to the sending team | Cities revealed by caravans or cargo ships; eligible completion and plunder events | Full admitted city snapshot; selected route event fields | Route rules can weigh distance or relations. |
| [Public and world channels](#public-and-world-channels) | Congress and Culture Overview screens | Congress news; cultural influence involving us; technology gains and named great person births even without sight | Selected fields; names and owners only for unwitnessed world news | Each story rule sets its score. |

## Fog of war and plot sight

`getCityVisibility` in `get-city-information.lua` gives level 1 for a revealed plot, even under fog, and level 2 to the owner, teammates or a qualifying spy. The collector reads current values, and `projectNewspaperCity` publishes the detailed snapshot at either level, including production, yields, buildings and recorded causes of unhappiness. The ordinary `get-cities` tool gives only basic fields at level 1.

`event-visibility.lua` gives plot events level 2 for current sight and level 1 on previously revealed plots for a short list, including city captures and nuclear detonations. `projectNewspaperEvent` normally requires recorded event access and dated contact with named subjects, then selects fields for that event type. Wars, peace and city-state ally changes can report when we or our team are involved even if another subject is unknown.

## Contact and diplomatic relationships

`getVisibility` in `get-player-summary.lua` records level 1 for a met team and level 2 for our own team. Contact also admits selected events, including war, peace and deals, through `event-visibility.lua`. `projectNewspaperPlayer` keeps era, technologies, policy names and military strength, among other fields; private deal lists and unit counts stay out of foreign snapshots. `projectNewspaperDiplomacy` keeps relationships with uniquely identified targets the receiver knew at the time.

`DiploGlobalRelationships.lua` shows some third-party ties, such as wars, vassalage, friendships and defensive pacts, when both sides are known. Friendship and defensive pacts give no access upgrade. In `CvTeam.cpp`, `SetHasEmbassyAtTeam` reveals plots within two tiles of the other capital. `DoBecomeVassal` gives the master the vassal's territory map, establishes contact if needed and opens the vassal's borders to the master. Open borders let units travel and gain normal sight. Cities revealed through any of these paths follow the same level 1 rule.

## Spies

`getCityVisibility` accepts a non-diplomat spy with `EstablishedSurveillance` in a major civilization's city. A city-state posting grants no such access. In Vox Populi, the game uses a separate city screen permission in `CvGame::CanOpenCityScreen`. In the newspaper, `ownSpyAtCity` in `espionage.ts` adds presence and points to an already visible city. `projectEspionageEvidence` in `espionage-operations.ts` handles private operation reports for the source or eligible target, and election results for the affected player.

## Diplomats

`diplomatAtCapital` in `espionage.ts` matches the dated spy roster to a unique, readable capital, including for vassal diplomats. The event gates use a roster from **before the event turn** and still require ordinary event access. A foreign diplomat at our capital supplies a presence flag only, which can drive arrival and departure stories.

| Our diplomat's network | Vox Populi game view | Newspaper event access | Player intel weight from the post |
| --- | --- | --- | --- |
| Below 200 points | The espionage screen shows the agent's progress. | No diplomat event unlock; full recorded access to the adopting player can still admit policy adoptions. | 3 points |
| 200 to 799 points | Policy and technology trees at 200; military unit counts at 500. | `hasInsight` accepts a readable `PlayerAdoptPolicy` event for the host. The normal recorder gives this hook to the adopter's team, so a diplomat alone cannot surface an unseen adoption. | 6 points |
| 800 points or more | The host's trade deals become viewable. | Also admits foreign deal terms through `copyDealTerms` if either signer hosts our qualifying diplomat. | 10 points |

The game bonuses come from `SpyPassiveBonusesDiplomat.xml` and `EspionageOverview.lua`. The ordinary `get-players` field filter in `report-projection.ts` uses 200 for policy names, 500 for military unit counts and the same 800 constant for deal terms. Newspaper snapshots use their own field selection. See [covert presence and roster points](triggers/facts.md#covert-presence-and-roster-points) for how the editor weighs posts.

## Trade routes

`CvGameTrade::CreateTradeRoute` in `CvTradeClasses.cpp` reveals the path to the originating team, so a newly revealed destination gets ordinary city access. `get-player-summary.lua` records route lists, which the newspaper keeps only for the receiver. Completion and plunder events can include endpoints, route type for completion or gold taken for plunder. The stock rules in `trade.json` cover routes we send, receive or plunder.

## Public and world channels

`projectPublicResolution` gives every receiver World Congress outcomes without a contact check: enact or repeal, pass or fail, resolution, decision and recorded proposer. `congress.ts` also reads public session and proposal snapshots. The separate cultural influence projection in `cultural-influence.ts` reads trends between us and known majors.

`projectWorldNewsEvent` has two exceptions to ordinary witness access: technology gains and named great person births. The receiver must know the owner or team at the time. An unwitnessed item gives the owner or team and the recorded name, with no plot or other event detail.

## Foreign deals

An eligible `DealMade` record gives the editor the signers and start turn. Terms need known parties and named subjects in the structured clauses, including the target team of a third-party pledge. Our own deals require no diplomat. For foreign deals, 800 points at either capital can expose the recorded text, clauses and duration. The table shows what stock rules can turn into a story; selection still decides what prints.

| Foreign deal type | Without the 800-point gate | With the gate and readable terms |
| --- | --- | --- |
| Peace treaty | Plain peace story from `MakePeace` for a known major pair; an observed capitulation can have its own story. | `peace-concessions` in `war.json` can name concessions from a matching deal. Peace with allied city-states adds no concessions, so a treaty with only those clauses still qualifies for plain peace coverage. |
| Third-party war or peace pledge | No pledge story. The actual declaration or peace can be reported separately. | `third-party-war-deal` or `third-party-peace-deal` in `diplomacy.json` can name the parties and affected teams in deals outside a peace treaty. |
| Defensive pact | `foreign-defensive-pact` in `diplomacy.json` can report a new pact from a relationship change. | The same snapshot story; no separate foreign terms story. |
| Declaration of friendship | Visible as a relationship fact. `friendship-begins` in `diplomacy.json` requires our involvement. | Still no standalone foreign friendship story. |
| Research agreement | The game can announce it; there is no stock foreign story. | Terms can reach the editor; there is no stock foreign story. |
| Open borders | Visible as a relationship fact; no stock foreign story. | Terms can reach the editor; there is no stock foreign story. |
| Resources, gold, technologies or maps | No standalone foreign deal story for any of these. | No standalone foreign deal story; these terms can appear as peace concessions when part of a matching treaty. |

`classifyDeal` in `vox-agents/src/newspaper/editorial/facts/deal.ts` reads foreign clauses for pledges and recognizes peace treaties, but reserves general deal story classification for deals we sign. See [Diplomatic incidents and pair history](triggers/war-and-peace.md) for how the editor matches settlements and reads relationship changes.

## To revisit

- Decide whether fog should freeze reports at the last sighting, so a city scouted ten turns ago does not expose today's production.
- Decide how much a revealed city should expose, such as whether the newspaper should get its yields and unhappiness causes without closer access.
- Record how access was gained if the source should matter: a level 1 city could come from an embassy, a vassal's map or a cargo ship.
- Revisit the ordinary report's `DiplomatPoints` collector: even an 800-point post leaves the map unset because `get-player-summary.lua` expects `CityOwner`, a field missing from `CvLuaPlayer::lGetEspionageSpies` in `CvLuaPlayer.cpp`, while the newspaper reads the separate roster.
- Decide whether network strength should grade snapshot detail as well as score stories, for example by reserving a city's production queue for a spy with enough points.
- Decide whether a trade route should have its own reporting scope, such as reporting destination conditions only while a caravan runs.
- Decide whether the unwitnessed world channel should cover more than technology gains and named births, for example the completion of a world wonder.
- Decide whether game announcements should become newspaper events, for example a defensive pact or research agreement announced to players who know both signers by `CvGame.cpp`.
- For future foreign deal stories, reuse the same clause classification and print “Terms: undisclosed” when the game announces an agreement without the 800-point gate, such as a research agreement.
