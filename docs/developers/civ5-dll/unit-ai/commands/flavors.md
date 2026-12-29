# Tactical flavor defaults

Generated from [operational terms and offsets](../../../../../civ5-dll/CvGameCoreDLL_Expansion2/VoxTactical/CvTacticalOperationalLoop.cpp) and [weights](../../../../../civ5-dll/CvGameCoreDLL_Expansion2/VoxTactical/CvTacticalOperationalWeights.cpp). Save in the [flavor editor](../../../../../../vox-deorum-rl/docs/frontend/index.md#tactical-flavor-editor) or run `npm --prefix frontend run flavors:docs` in vox-deorum-rl to regenerate. Do not edit this page by hand.

## VP mapping

Each column starts at 50. For each row, add `coefficient × (reading − 50)`, then round the column once and clamp to 0–100. Coefficients need not sum to one. A zero column stays neutral. [Custom military flavors](../flavors/overview.md) take precedence in play.

**Personality** reads the leader's base. **Intent** reads the grand strategy change around 50. **Strategy** reads military and economic changes together on the [game scale](../flavors/overview.md#the-game-scale). See [layer conversions and rollout overrides](../../../../../../vox-deorum-rl/docs/data/rollouts/flavor-matching.md#layers).

**Offense − Defense** is an optional row in each layer. It subtracts the raw inputs, then converts the gap once around 50. Equal values cancel. For example, strategy changes of +55 and +23 give a gap of +32, which reads 68. Converting separately gives 75 and 65, only 10 points apart. To replace the separate terms, zero their weights in that column. Only saved terms appear below.

| VP input | RISK | OCCUPATION | ATTRITION | HOLD_CITY | HOLD_GROUND |
| --- | ---: | ---: | ---: | ---: | ---: |
| Personality · OFFENSE | 0.2 | 0 | 0 | 0 | 0 |
| Personality · DEFENSE | -0.2 | 0 | 0 | 0 | 0 |
| Intent · OFFENSE | 0.1 | 0 | 0 | 0 | 0 |
| Intent · DEFENSE | -0.1 | 0 | 0.1 | 0 | 0.1 |
| Strategy · OFFENSE − DEFENSE | 1 | 1 | -0.3 | -0.3 | -0.3 |
| Personality · EXPANSION | 0 | 0.2 | 0 | 0 | 0 |
| Personality · HAPPINESS | 0 | -0.2 | 0 | 0 | 0 |
| Intent · EXPANSION | 0 | 0.1 | 0 | 0 | 0 |
| Intent · HAPPINESS | 0 | -0.1 | 0 | 0 | 0 |
| Strategy · OFFENSE | 0 | 0.1 | 0 | 0 | 0 |
| Strategy · CITY_DEFENSE | 0 | -0.2 | 0.2 | 0.5 | 0 |
| Personality · CITY_DEFENSE | 0 | 0 | 0 | 0.2 | 0 |

## Posture and command

Add the posture row in each zone before averaging by search plot count. Then add the command row and situation offsets. Round and clamp the result once. Aggression uses the same [geographic blend](execution.md#flavors-and-aggression) starting at RISK 50. Withdraw and Army March skip situation offsets and cap aggression at Low.

| Zone posture | RISK | OCCUPATION | ATTRITION | HOLD_CITY | HOLD_GROUND |
| --- | ---: | ---: | ---: | ---: | ---: |
| NONE | 0 | 0 | 0 | 0 | 0 |
| WITHDRAW | -30 | -20 | -20 | -20 | -10 |
| ATTRITION | -20 | -20 | 10 | 0 | 10 |
| EXPLOIT_FLANKS | -10 | -20 | 0 | 0 | 0 |
| STEAMROLL | 10 | 20 | 10 | 0 | -20 |
| SURGICAL_CITY_STRIKE | 10 | 30 | -20 | 0 | -10 |
| HEDGEHOG | -20 | -30 | 0 | 20 | -10 |
| COUNTERATTACK | -10 | -10 | 0 | 0 | 20 |

| Command kind | RISK | OCCUPATION | ATTRITION | HOLD_CITY | HOLD_GROUND |
| --- | ---: | ---: | ---: | ---: | ---: |
| UNIT_FIGHT | 0 | 0 | 0 | 0 | 0 |
| CITY_FIGHT | 0 | 0 | 0 | 0 | 0 |
| REINFORCE | 0 | 0 | 0 | 0 | 0 |
| OWN_CITY_FIGHT | 0 | 0 | 0 | 0 | 0 |
| WITHDRAW | -30 | -20 | -20 | -20 | -10 |
| ARMY_MARCH | -30 | -20 | -20 | -20 | -10 |

## Situation

Fights and Reinforce use unweighted [forecast values](execution.md#command-offset) in typical units. Gain `G` sums enemy city progress, unit destruction and friendly city danger or relief. `X` is uncovered exposure. A zero denominator gives zero offset.

| Setting | Default | Reads as |
| --- | ---: | --- |
| `city.units` | 3 | Full value of one city. |
| `flavor.focusSpan` | 40 | Points split between OCCUPATION, ATTRITION and HOLD_CITY. |
| `flavor.riskSpan` | 30 | Maximum RISK change in either direction. |
| `flavor.softener` | 1 | Typical units added to each denominator. |

- Focus per objective: `focusSpan × objective value / (G + softener)`.
- RISK: `riskSpan × (G − X) / (G + X + softener)`.
- HOLD_GROUND: `max(0, −RISK offset)` on our land, zero elsewhere.

### Siege progress

Let `D` be damage already taken divided by maximum HP, `F` the [attack fall share](value.md#city-allowance-and-fall-share) after healing, and `P = D + (1 − D) × F`. The city earns the fraction of remaining squared progress closed this turn:

`city progress = city.units × F × (P + D) / (1 + D)`

This equals `city.units × (P² − D²) / (1 − D²)` and stays defined at zero HP in the factored form. A stalled siege earns zero. A forecast capture earns the full allowance once. Fight priority applies the OCCUPATION weight to this value; search uses it directly. Reinforce can still count discounted unrealized value.

### Situation examples

The assault rows use a 200 HP city, one typical unit of destruction and two of uncovered exposure on enemy land. Net damage is zero when stalled and 40 otherwise, with a capturer at 40 HP. Defense uses one unit of destruction, full friendly city danger and five of uncovered exposure on our land. Values below are offsets before posture, command and rounding.

| Case · enemy city progress | RISK | OCCUPATION | ATTRITION | HOLD_CITY | HOLD_GROUND |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nothing at stake · 0.00 | 0 | 0 | 0 | 0 | 0 |
| Stalled · 0.00 | -7.5 | 0 | 20 | 0 | 0 |
| Fresh city · 0.12 | -6.41 | 2.26 | 18.87 | 0 | 0 |
| Half HP · 0.96 | -0.24 | 12.97 | 13.51 | 0 | 0 |
| Quarter HP · 2.33 | 6.31 | 21.53 | 9.23 | 0 | 0 |
| Capture · 3.00 | 8.57 | 24 | 8 | 0 | 0 |
| Defense · 0.00 | -3 | 0 | 8 | 24 | 3 |
