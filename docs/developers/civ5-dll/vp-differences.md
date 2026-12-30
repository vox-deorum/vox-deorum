# Differences from Vox Populi

This page lists where the Vox Deorum (VD) DLL deliberately plays by different rules than Vox Populi (VP) 5.5.1, the upstream it is merged from. Read it before merging a new upstream version, so a deliberate difference is kept and an accidental one is caught. [Who owns what in an upstream merge](merge-ownership.md) covers which files keep VD's version, and logs the VP64 changes VD has left out.

Add a row whenever a change makes the game behave differently from VP for the same inputs: under Game rules when the difference is deliberate, and under Fixes waiting for upstream when VP has a bug. Remove a row when upstream adopts the VD behavior or VD returns to the VP rule. Additions that leave VP's rules alone, such as the bridge connection, Lua functions for the agents and recording hooks, belong in the [DLL overview](overview.md).

## Game rules

| Area | Vox Populi 5.5.1 | Vox Deorum | Reason | Source |
| --- | --- | --- | --- | --- |
| War victory bonuses in a peace deal | Between an AI and anyone else, the side with a winning war score gets its bonuses. Between two humans, the winner gets them only when the loser is the one side giving items. | The side with a winning war score always gets its bonuses. Example: the Aztecs are winning and accept a peace deal an agent proposed, and they still get their Golden Age. | Deals written by agents are treated as human-to-human, so VP's rule would withhold bonuses from AI civilizations. | `CvGameDeals::ActivateDeal` in `CvDealClasses.cpp` |
| Deals treated as human-to-human | A deal is human-to-human only when both players are human. | A caller can also flag a deal as human-to-human. The agents' trade editor sets the flag, so an agent can offer anything two humans could, such as peace and a Declaration of Friendship in one deal. | Agents negotiate terms themselves and do not need the AI's deal restrictions. | `bTreatAsHumanToHuman` in `CvDealClasses.cpp` |
| Declaration of Friendship in a deal | Tradeable between two humans on different teams. | The same, and the two teams must also have met. | A flagged deal can involve players who have not met. | `CvDeal::IsPossibleToTradeItem` in `CvDealClasses.cpp` |
| City production priority (buildings, units, processes and projects) | Each candidate sums `flavor weight × its rating for that flavor`, takes one square root of the total, and is rejected when the total is below 1. | The square root is taken of each flavor weight before summing, and there is no early rejection. For a flavor weight of 100 and a rating of 2, VD's base is 62 (`sqrt(10 × 100) × 2`) and VP's is 44 (`sqrt(10 × 100 × 2)`). VP's later scoring steps, including the project effect scoring new in 5.5, then apply unchanged. VD has done this since its 5.2 branch. | Keeps the difference between flavor ratings visible: a candidate rated 2 scores twice one rated 1. | `AddFlavorWeights` in `CvBuildingProductionAI.cpp`, `CvUnitProductionAI.cpp`, `CvProcessProductionAI.cpp` and `CvProjectProductionAI.cpp` |
| Canal plan refresh (with passable forts) | The plan is rebuilt on 6 turns in 7 and skips each player's phase turn. It is also built with passable forts off, where nothing reads it. | The plan is rebuilt only on the phase turn, once in 7 turns, so it can be up to 6 turns old. Example: player 3 refreshes on turns 4, 11 and 18. With passable forts off, no search runs. | Saves pathfinding work. | `CvBuilderTaskingAI::UpdateCanalPlots` in `CvBuilderTaskingAI.cpp` |
| Signed changes to AI choice weights | `IncreaseWeight` stores the sum as it is, so a weight can go below zero. | The sum is floored at 0 after each change. Example: a weight of 0 that gets -50 and then +30 ends at 30 in VD and at -20 in VP. This reaches the production, tech and policy scorers, which all add weights this way. | Negative flavor values drove weights below zero and tripped the assertion in `SetWeight`. | `CvWeightedVector::IncreaseWeight` in `CvGameCoreDLLUtil/include/CvWeightedVector.h` |

## Fixes waiting for upstream

This section is for bugs in VP that VD fixes. They are meant to go upstream, and each row is removed once VP has the fix.

| Area | Vox Populi 5.5.1 | Vox Deorum | Source | Pull request |
| --- | --- | --- | --- | --- |
| Influence lost in a city-state election with no spy there | The DLL looks for a spy anyway and trips an assertion, then sends `ElectionResultFailure` with spy ID -1 to every player who loses influence. | No assertion. The event is sent with spy ID -1 only to a player who also gets the alert (has met the city-state, and is its friend or above the resting point), even with espionage events turned off. | `CvMinorCivAI::DoElection` | [#13392](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13392), which keeps VP's list of players |
| Unit flags while observing (EUI compatibility files) | Flags of both units are hidden during a combat animation, for observers too. | Observers keep the flags. | `(3a) VP - EUI Compatibility Files/LUA/UnitFlagManager.lua` | [#13392](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13392) |
| Cooperative war reminder in diplomacy tooltips | "We will declare war on them in 7 turns." The partners are not named. | The partners are named, for example "We have agreed to a collaborative war on them in 7 turns (partnered with Rome)." | `CvLuaPlayer::lGetOpinionTable` and `CoreNewUIText.xml` | [#13392](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13392), with different wording |
| Turns left on incoming trade routes | `GetTradeRoutesToYou` returns the current turn minus the end turn. A route with 5 turns left reports -5, and the trade overview shows no number. | Returns 5, as for outgoing routes. | `CvLuaPlayer::lGetTradeRoutesToYou` | None yet ([candidate](../../plans/distribution/upstream-contribution-candidates.md#incoming-trade-route-countdown)) |
| Orders when units are linked | The fortify or sleep order meant for each follower goes to the last unit on the plot. | Each follower gets its own order. | `CvUnit::LinkUnits` | [#13989](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13989) |
| Moving linked units with Squads on | `MoveLinkedLeader` breaks the link, so the followers stay behind. | The stack keeps its link and the followers go along. | `CvUnit.cpp` | [#13989](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13989) |
| Join settings sent to other players | Three unused values are sent without being set. | They are set. | Constructor in `CvDllNetInitInfo.cpp` | [#13990](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13990) |
| Background threads when the DLL shuts down | A thread that does not end within 5 seconds is left running while the DLL can be unloaded. | The DLL stays loaded for it. This also covers VP64's window thread, which Vox Populi does not have. | `WaitForThreadOrKeepDll` in `CvGlobals.cpp` | [#13991](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13991), [VP64 #135](https://github.com/VoxPopuliTeam/VP64/pull/135) |

## Unit AI

VD replaces large parts of VP's tactical and operational unit AI. The [unit AI overview](unit-ai/overview.md) describes the VD design and names the VP code it replaces. The Advanced Setup game option **Vox Deorum Tactical Search** (`GAMEOPTION_VOX_TACTICAL_SEARCH`) is ticked by default and turns on four features together. Each feature also has a row in `NewCustomModOptions.xml` that defaults to 0, so it runs while the game option is ticked or its own row is 1. Unticking the game option gives VP's stock combat behavior.

| Option | What it changes from VP |
| --- | --- |
| `VOX_TACTICAL_OPERATIONAL_LOOP` | Non-barbarian players rank all battlefields in one queue and commit units to commands, in place of VP's zone-by-zone passes. |
| `VOX_TACTICAL_AIR_SEARCH` | Air sweeps, strikes and carrier moves are planned inside the tactical search together with ground and naval moves, in place of separate air passes that run first. |
| `VOX_TACTICAL_TRADE_SEARCH` | The tactical search scores positions that guard or intercept trade routes. |
| `VOX_TACTICAL_FLAVORS` | The five combat flavors scale tactical scoring and each search purpose adds its own defaults, in place of the stock offense thresholds. |
