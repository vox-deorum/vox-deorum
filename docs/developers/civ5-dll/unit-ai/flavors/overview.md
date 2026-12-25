# Unit AI: Military Tactical Flavors

**Military tactical flavors** are five 0 to 100 dials that weight cities, enemy units, friendly territory, and danger in [tactical simulation](../simulation/overview.md). They steer plan selection within the search's existing moves and safety gates.

This page covers flavor resolution. [Scoring](scoring.md) covers weights, RISK thresholds, and worked examples; the [Unit AI guide](../overview.md) shows the surrounding systems.

Every flavor is neutral at 50. A search with all five at 50 keeps stock scoring.

## The five flavors

| Flavor | Question it answers | Higher value means |
| --- | --- | --- |
| **RISK** | How much danger and loss will we accept? | More risk-taking: fewer HP needed to hold the line, one loss allowed in large groups, less weight on danger, and a more tolerant turn-end HP-versus-danger check. [Command priorities](../commands/value.md#damage-rolls) also estimate damage with average rolls instead of rolls that favor the enemy |
| **OCCUPATION** | How much do cities matter as targets? | City damage and captures count more |
| **ATTRITION** | How much does damaging enemy units matter? | Unit damage and kills count more |
| **HOLD_CITY** | How much should units guard our threatened cities? | Units hold friendly frontline cities and focus attacks on enemies threatening friendly cities in the search area |
| **HOLD_GROUND** | How much should units hold friendly ground? | Units stand on good ground at home, are pulled less into enemy territory, and value hits on enemies standing on our land |

## The flavor switch

The Advanced Setup game option **Vox Deorum Tactical Search** (`GAMEOPTION_VOX_TACTICAL_SEARCH`), ticked by default, and the `VOX_TACTICAL_FLAVORS` row both turn tactical flavors on. The row defaults to 0, so the feature runs while the game option is ticked or the row is 1.

When the switch is off, the five flavors have no effect. Searches keep stock Vox Populi scoring, and the [RISK thresholds](scoring.md#risk-thresholds) come from `FLAVOR_OFFENSE`.

## Where a search's flavors come from

The diagram shows searches outside the [operational loop](#the-operational-loop), which resolves its own flavors. The flavor switch must be on for these steps to run; with it off, the search keeps stock thresholds.

```mermaid
flowchart TD
    L[Leader, grand strategy and strategy rows<br/>of OFFENSE and DEFENSE] --> R[Mapped RISK]
    R --> G[General vector]
    S[Strategy rows of the other four] --> G
    C[Vox Deorum custom flavors] --> G
    G --> M[Add the modifiers in game scale]
    CM[Civ modifier<br/>against the counterpart] --> M
    OM[Operation modifier<br/>for the running operation] --> M
    ZM[Zone modifier<br/>for the target's zone] --> M
    M --> ID[Add the intent default in points,<br/>except in slots the operation or zone sets]
    ID --> F[Search flavors]
```

Both search callers, the coordinated engagement and the ranged opportunity attack, resolve the flavors once through `TacticalAIHelpers::ResolveSearchFlavors` and pass them to every retry. A caller that passes no flavors gets the player's general vector.

### The general vector

`TacticalAIHelpers::GetGeneralTacticalFlavors` builds one value per slot:

| Part | RISK | The other four |
| --- | --- | --- |
| Default | The [mapped RISK](#how-risk-is-mapped), which already includes the active strategies | 50 |
| Strategy change | None beyond the mapping. Rows on `FLAVOR_RISK` itself are not read. | The active strategies' change to the flavor, applied in game scale |
| Custom flavors | While active, the custom value replaces the mapping. A flavor that was not set is 50. | While active, the custom value replaces both the default and the strategy change. A flavor that was not set is 50. |

A strategy or Vox Populi data row can name one of the other four flavors to move it, the same way strategies move any other flavor.

### How RISK is mapped

RISK has one value with one meaning in every search and in the operational loop. `MapPlayerMilitaryFlavors` computes it from the RISK rows of `OPERATIONAL_VP_TERMS`: start at 50, add each reading's distance from 50 times its weight, then round and clamp to 0 to 100.

| Reading, neutral at 50 | `FLAVOR_OFFENSE` | `FLAVOR_DEFENSE` |
| --- | --- | --- |
| Leader's own personality, 10 per point | +0.2 | -0.1 |
| Grand strategy's change | +0.1 | -0.1 |
| Active strategies' change, converted from game scale | +1.0 | -1.0 |

The leader gives a mild lean and the situation does most of the work. The examples use leaders without a grand strategy. The at-war rows raise OFFENSE and DEFENSE equally, so war alone leaves RISK unchanged.

| Leader (OFFENSE, DEFENSE) | At war | Also winning wars | Also Empire Defense Critical | Also losing wars |
| --- | --- | --- | --- | --- |
| 10, 5 | 60 | 65 | 55 | 48 |
| 7, 7 | 52 | 57 | 47 | 40 |
| 5, 8 | 47 | 52 | 42 | 35 |

A player without personality flavors, such as the barbarians, reads 45.

### The game scale

Strategy rows, custom flavors, and modifiers all work in the **game scale**, the signed scale the game uses for flavor changes. `CvFlavorManager` converts with a fixed 101-entry table, `FLAVOR_GAME_SCALE`, which is Vox Deorum's exponential custom flavor mapping: 50 maps to 0, and 0 and 100 map to -300 and +300. Small moves near 50 are fine-grained, and moves near the ends are coarse.

- `FlavorToGameScale` reads the table.
- `FlavorFromGameScale` finds the nearest entry, with ties going toward 50.
- `ShiftFlavor` moves a 0 to 100 value by a game-scale change, so the same change moves a neutral flavor further than one near an end.

| Start | +40 in game scale | -40 in game scale |
| ----- | ----------------- | ----------------- |
| 50    | 71                | 29                |
| 80    | 86                | 71                |

### Modifiers

Modifiers are signed game-scale changes, one per slot. The three scopes add up first, then shift the general vector once.

| Scope | Stored in | Lasts | Set by |
| --- | --- | --- | --- |
| Civ | `CvMilitaryAI`, one row per other player | Saved with the game until changed | Lua: `Player:SetTacticalFlavorModifiers(otherPlayer, { FLAVOR_RISK = 40, ... })`. Listed slots are replaced and others are kept. `Player:GetTacticalFlavorModifiers(otherPlayer)` returns the nonzero slots. |
| Operation | `CvAIOperation` | Saved for the operation's life | C++ producers only |
| Zone | Issuing player's `CvMilitaryAI`, by city owner, city ID and land or sea domain | Survives zone rebuilds. Cleared on city capture, destruction, AI reset or game load. | C++: `SetCityTacticalFlavorModifier(city, domain, slot, value)`. Set a slot to zero to clear it. |

Values are clamped to -1000 to 1000. Reading a player's general vector from Lua goes through `Player:GetCustomFlavors`.

Which modifiers a search picks up:

- **Civ.** The counterpart is the owner of the target's dominance zone if we are at war with it, otherwise the owner of the target plot if we are at war with it. The search applies our row against that counterpart. The lookup runs only while the player has any civ modifier.
- **Operation.** The innermost operation the player is running when the search starts. Operation turns are tracked as they run, so this is the same operation the search reports as its parent.
- **Zone.** The search reads the city and domain of the target's current zone without rebuilding the map. For example, a player can raise HOLD_CITY on land around Antium without changing risk at sea. Unknown zones and areas without a city have no local modifier. The operational loop still weights each zone by its share of the search plots. Capture records the modifiers under the current zone IDs so replay uses the same inputs.

### Intent defaults

**Search intent** labels the caller's purpose, such as city assault or reinforcement. While the flavor switch is on, each search adds its purpose's defaults after the modifiers, in 0 to 100 points, then clamps to 0 to 100.

| Condition in a flavor slot | Intent default |
| --- | --- |
| Operation or zone modifier is nonzero | Skip it; the explicit modifier wins. |
| Only a civ modifier is nonzero | Apply it; the civ modifier describes the enemy, not the kind of fight. |
| No modifier is nonzero | Apply it. |

Edit `TACTICAL_INTENT_FLAVOR_DEFAULTS` in `CvTacticalAI.cpp`, one row per intent and one column per flavor. Adding an intent without a row fails the build.

### What RISK controls

While flavors are on, RISK sets the [loss allowance and minimum-HP thresholds](scoring.md#risk-thresholds), weights the danger penalty and scales the turn-end safety threshold. Captures still save a flag for whether RISK is set, because older recordings left it unset for a leader default and their replays keep stock danger scoring unless a modifier or intent default changes RISK.

## Cost

Flavors are on the search's hot path, so the neutral case stays close to free:

- A neutral weight returns the term without arithmetic.
- Resolution runs once per engagement. With no modifiers and the switch on, it costs a few checks beyond reading the general vector. A cached count skips the civ lookup when no civ modifier exists.
- City threat budgets are prepared once per search only when there is a local friendly city and a root enemy, and only above neutral HOLD_CITY. Scoring reuses cached integer budgets; searches with no actual threat skip bonus lookups.

## What flavors don't change

- **Hard gates.** Death-trap checks, edge-of-vision checks, the melee trade veto, and the final extreme-danger block remain, with their stock exceptions for frontline cities and citadels. A flavor can make a plot more attractive, but it can't make a forbidden plot legal.
- **Aggression.** The caller's [aggression level](../simulation/overview.md#entry-points-and-aggression) still decides which attacks are allowed and how much provisional danger is tolerated.
- **What the search explores.** Search bounds, the 13-unit limit, duplicate pruning, and replay don't change.

## The operational loop

The operational loop, on by default through the game option, blends mapped VP flavors across the zones a search covers and adds a command offset from the local situation. While a player's custom flavors are active, it reads all five from them and uses 50 for a slot that was not set. It resolves aggression separately from a RISK blend. A fight that can capture a city this turn raises OCCUPATION, one that can kill units raises ATTRITION, a fight against units threatening our city raises HOLD_CITY, and an exposed group on our land trades RISK for HOLD_GROUND. Withdraw and Army March use a fixed kind row. **Withdraw** also names a zone posture. An enemy battlefield centered in a Withdraw posture zone keeps its fight and Withdraw offers, but its Reinforce does not recruit. Priority weights and search flavor values resolve separately; the [command reference](../commands/reference.md#posture-rows-and-kind-rows) lists the posture and kind rows, and the [operational loop](../commands/execution.md#command-offset) explains the command offset.

## The simulator

The tactical simulator in `vox-deorum-rl` extracts this code from the DLL source instead of keeping copies: the conversion table and its helpers, the intent table, the resolution helpers, the RISK thresholds, and every scoring term. The capture records each search's final vector, the RISK set flag, the counterpart, and the modifiers in force, so simulated searches resolve the same way.

## Source map

The code lives under `civ5-dll/CvGameCoreDLL_Expansion2`:

| Source | Owns |
| --- | --- |
| `CvTacticalAI.cpp` and `CvTacticalAI.h` | `STacticalFlavors`, `TacticalAIHelpers` resolution, scoring terms, intent table |
| `CvFlavorManager` | Conversion between 0 to 100 and game scale |
| `CvMilitaryAI`, `CvAIOperation`, `CvTacticalAnalysisMap` | Military AI holds civ and city modifiers, the operation holds its own modifiers, and the map identifies each zone's city and domain. |
