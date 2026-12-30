# Candidate upstream contributions

This page lists Vox Deorum (VD) DLL changes still worth offering to Vox Populi (VP). Each needs a difference from current upstream, a consumer or reproducible problem, and a small extraction. Treat the larger features as separate proposals with their own evidence.

Checked on **2026-12-29**:

| Reference | Commit |
| --- | --- |
| VD, `vox-deorum-vp64` | `6c0981206` |
| VP `master` | `233e0128bc4a` (one commit after the `vp32` checkpoint in `civ5-dll/vd-upstreams.json`) |

Paths are relative to `civ5-dll/`. **Core** means `CvGameCoreDLL_Expansion2/` and **Lua** means its `Lua/` folder. Upstream has code that VD lacks, such as a newer worker planner, so never copy a missing block back as a change.

## Open pull requests

Finish these before starting new ones, and read the review discussion before changing a branch.

| Pull request | Behavior | Follow-up |
| --- | --- | --- |
| [#13392](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13392) | Election influence loss without a spy, unit flags for observers during combat, and named cooperative war partners. | VD differs from the PR in which players get the no-spy event and in the tooltip wording (see [VP differences](../../developers/civ5-dll/vp-differences.md#fixes-waiting-for-upstream)). Keep the PR behind `MOD_EVENTS_ESPIONAGE`. |
| [#13518](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13518) | Memoizes route build callbacks during a route search. Opened by another contributor. | Compare with it before proposing pathfinding work. |

## Small fixes

### Incoming trade route countdown

`CvLuaPlayer::lGetTradeRoutesToYou` upstream returns the current turn minus the completion turn, so the countdown is negative. VD returns completion minus current, as for outgoing routes. Extract that one expression from Lua `CvLuaPlayer.cpp`.

**Check:** both participants see the same falling countdown, through completion and renewal.

### Canal plan refresh

Upstream `CvBuilderTaskingAI::UpdateCanalPlots` returns on the player's phase turn (`% 7 == 0`), so it runs 6 turns in 7. VD runs it on the phase turn only, skips it when passable forts are off, and clears `m_canalWantedPlots` in `Uninit` (core `CvBuilderTaskingAI.cpp`).

**Check:** agree the interval with upstream first, since the plan gets older. Test startup, loading another game, changed ownership or terrain, and both settings of `GLOBAL_PASSABLE_FORTS`.

## Additive APIs and events

Each row can be its own PR. Start from a Lua or scenario consumer, document the contract in LuaCATS, and remove IPC dependencies.

| Candidate | VD source | Extraction and checks |
| --- | --- | --- |
| Map name and seed inputs | `Game.GetMapScriptName`, `Game.GetRandomSeeds` in Lua `CvLuaGame.cpp`; `LuaCATS/Game.d.lua` | Add the missing LuaCATS entry for the map name. Read without advancing the RNG. Check new and loaded games. |
| Cooperative war target eligibility | `IsValidCoopWarTarget` in Lua `CvLuaPlayer.cpp` | Separate from the friendship needed to ask. Validate player inputs. Leave out promise writes. |
| Per-item deal values and deal validation | `GetTradeItemValue`, `AreAllTradeItemsValid` in Lua `CvLuaDeal.cpp` | Keep `MOD_ACTIVE_DIPLOMACY`. Leave out human-to-human overrides and enactment. Check invalid players, sentinel values, and that a query leaves the deal unchanged. |
| Tactical zone inspection | `GetNumTacticalZones`, `GetTacticalZone` in Lua `CvLuaPlayer.cpp`; `GetTacticalZoneID` in Lua `CvLuaUnit.cpp` | Define visibility and freshness. Validate IDs, including water zones. Leave out capture accessors and flavor writes. |
| Replay messages from Lua | `CvLuaPlayer::lAddReplayMessage` | Check message type, coordinates, text, save and load, and replay display. |
| Eligible economic and military strategies | `GetPossibleEconomicStrategies`, `GetPossibleMilitaryStrategies`; core `CvEconomicAI`, `CvMilitaryAI` | Share the civilization, tech and turn rules with native selection. Leave out VD blacklists and delayed reactivation. |
| Ranked settlement sites | `CvPlayer::GetBestSettlePlots`; Lua `GetBestSettlementInfo` | Keep the single-result choice, reachability and tie order. Bound the list. Check visibility and the no-candidate case. |
| Tile theft event before transfer | `StealPlot` in `CvCity::BuyPlot` and `CvUnit::PerformCultureBomb` | Put it behind an upstream event option. Check purchases, culture bombs, unowned tiles and timing. |
| Victory event | `PlayerVictory` hook in `CvGame::setWinner` | Agree team or player identity and once-only timing. Remove IPC gating and capture shutdown. Test team victories and loaded finished games. |

## Larger proposals

Each needs a discussion and a decision before any port. Agree defaults, save compatibility, runtime budget and gameplay criteria. A default-off switch alone does not show that upstream behavior is unchanged.

### Observer perspective

Make the selected civilization decide observer fog, resources, diplomacy tooltips and civilization lists, while chat, notifications and network actions keep the real active player. Source: core `CvGame`, `CvPlot`, `CvTeam`; `InfoTooltipInclude.lua`, `DiploList.lua`, `DiploCorner.lua`, `EUI_tooltip_library.lua`, `NotificationPanel.lua`. Cover ordinary and pinned observers, switching, tech changes and normal human play.

### Research and policy preview queries

Query available techs (optionally assuming the current one) and adoptable policies or branches (optionally ignoring cost). VD's `GetPossibleTechs` calls `RecommendNextTech`, and `GetPossiblePolicies` usually calls `ChooseNextPolicy`. Separate collecting candidates from logging, cached recommendations, RNG use and forced choices. Repeated queries must not change later AI decisions. Leave out forced-state serialization.

### Coordinated air search

Plans strikes, sweeps and carrier moves, tracks interceptions and uncertain damage, and has its own search limits. Source: core `VoxTactical/CvTacticalAirSearch`, `VoxTactical/CvTacticalSearchShared.h`, `CvTacticalAI`, `CvPlot` and `CvUnit`. See [air search](../../developers/civ5-dll/unit-ai/simulation/air.md). Show unchanged behavior with the option off (shared helpers also affect conventional air targeting), bounded memory and turn time, correct losses, and gameplay gains. Remove RL capture and external policy routing.

### Tactical flavors

`VOX_TACTICAL_FLAVORS` scales risk, occupation, attrition and defense in tactical scoring by civilization, operation and zone. Source: core `CvTacticalAI`, `CvTacticalAnalysisMap`, `CvAIOperation`, `CvPlayer`. See [flavor scoring](../../developers/civ5-dll/unit-ai/flavors/scoring.md). Agree a small useful subset, remove `VoxDeorumRL/schema` dependencies, external writes and save layout changes, and evaluate each non-neutral setting.

### Trade route interception and protection

`VoxTactical/CvTacticalTradeSearch.cpp` scores where units end relative to the next steps of trade routes, sharing movement arithmetic with `CvGameTrade::StepTradeUnitLocation`. See [trade scoring](../../developers/civ5-dll/unit-ai/simulation/scoring.md#trade-routes). Check direction, expiring routes, corporation protections, visibility, plunder legality and route changes, plus gameplay benefit and search cost.

### Threatened garrisons in tactical search

Threatened garrisons join the tactical search, with deferred holding and falling city checks. Source: core `CvTacticalAI`. [#13483](https://github.com/VoxPopuliTeam/Vox-Populi/pull/13483) proposed this and was closed on 2026-12-29 so the work can go into the larger tactical PR. Its root pruning overlaps upstream's merged tactical performance work. The larger PR still has to answer the reported tradeoff: more enemy losses and less ground lost, but more damage to and loss of own cities, with no clear overall gain.

### Global operational command loop

`VOX_TACTICAL_OPERATIONAL_LOOP` replaces zone-by-zone combat and reinforcement scheduling for non-barbarians with one queue of battlefields. Source: core `VoxTactical/CvTacticalOperationalLoop`, `CvTacticalOperationalValue` and `CvTacticalOperationalWeights`. See [commands](../../developers/civ5-dll/unit-ai/commands/overview.md). Reconcile copied native routines with upstream, separate grading and capture adapters, agree who maintains it, and compare losses, reinforcement, command limits and runtime over full turns.

### Production scoring

VD takes the square root of each flavor weight before summing, in the production scorers. [#12800](https://github.com/VoxPopuliTeam/Vox-Populi/pull/12800) proposed this and was **closed unmerged**: its review questioned whether stronger building flavors fit upstream's production AI. Revisit only with an agreed design and gameplay evidence, without the custom settler and mobilization overrides.

### Zero floor for weights

VD floors `CvWeightedVector::IncreaseWeight` at 0. This makes results depend on the order of signed changes and does not address overflow. Check the callers and the intended meaning of negative weights first. A fix in one caller may be better.

### Extra `PlayerDoneTurn` argument

VD passes the next living player slot, which need not be the next actor in simultaneous or team turns. Agree the meaning first and keep existing listeners working. Source: core `CustomMods.h`, `CvPlayer.cpp`.

### Scripted deals

Wait for an upstream scenario that needs an explicit API. VD's human-to-human override reaches item legality, value caching, finalization and Lua. Source: core `CvDealAI`, `CvDealClasses`; Lua `CvLuaDeal`, `CvLuaPlayer`; `TradeLogic.lua`.

## Preparing an extraction

1. Skip anything already submitted, then open a [linked PR ticket](../../developers/civ5-dll/upstream-contributions.md) with the problem, fix and files. Local work continues while it waits.
2. After approval, port only the selected changes, with no VD dependencies.
3. Build upstream with `python build_vp_clang_sdk.py --config debug`, run `git diff --check`, and look for IPC, capture and save layout leftovers. Lua and text changes need an in-game check, queries need repeated-call checks of RNG and game state, and performance claims need timings and decision parity.

## Out of scope

- The connection service and schemas, bundled libraries, message pumping and event forwarding.
- `VoxDeorumRL/`, capture hooks, generated schemas and grading-only interfaces.
- Forced research or policy persistence, custom flavor serialization, scenario modifiers, promise writes and custom diplomacy notifications.
- Assertion suppression, `PRECONDITION` replacement, build settings, VD CI and deployment scripts.
