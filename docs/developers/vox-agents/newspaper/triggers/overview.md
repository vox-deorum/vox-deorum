# Newspaper trigger overview

A trigger tests recorded facts visible to one player. A match produces a **development**, such as a city shrinking after training settlers. A [story template](../editorial.md#authoring-choices) turns the match into copy that can compete for space.

## Add a trigger

1. Describe the development in one sentence and pick its [subject](#subjects). A city-state switching allies is an `event`; a capital outgrown by another of our cities is a `world` comparison.
2. Find the [facts](facts.md) and [constants](constants.md) the rule needs. Choose a [tier](#tiers-adjustments-and-stakes) for the story and any adjustments that help it rank.
3. Add the rule to a topical file under `vox-agents/newspaper/triggers/`. Start `when` with conditions that rule out many subjects. Read facts the story needs, such as both leaders' names, in `values`; a missing one stops the rule without a separate check. See [hidden and missing facts](facts.md#hidden-and-missing-facts) for when to write `get` instead of a bare read.
4. Add a template under `vox-agents/newspaper/templates/`. Name the rule's ID in `triggers` and add at least one eligible variant. Weight defaults to 1, so set it only to favor a template or variant. To tune existing coverage, start with the [settler overlay](examples.md#a-city-shrinks-after-sending-settlers).
5. Start a fresh [replay](../replay.md#iterate-on-a-rule-or-overlay). Read the issue and audit together to see what matched, what was eligible, and what printed.

## A first example

The stock `settler-departure` rule checks our cities for a population drop after training settlers within `recent` (five Standard turns). It also requires positive food income. The rule stores the population lost in `values.lost` so the template can print `{{lost}}` and the score can rise with the size of the loss. The [worked overlay](examples.md#a-city-shrinks-after-sending-settlers) shows how to tune both scoring and wording.

## Trigger entries

Each file under `triggers/` holds a list of rules. To share values between rules in one file, put the list under `rules` and name the shared expressions under `valueGroups`. For example, `agreements.json` defines the `deal` group once, and each deal rule selects it with `useValues`. The loader expands the group before applying overlays, so overlays can replace individual values by rule ID. Saved replays and the Writing Desk use the expanded values.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Stable name the template references. Keep it when moving or tuning the rule. |
| `summary` | No | A brief description of when the rule fires. The Writing Desk shows it in the template tooltip and the writer's brief. |
| `subject` | Yes | What the rule runs on. |
| `event` | For event rules | One event type or a list of types. |
| `window` | No | Lookback for `before`, `history`, `events`, and facts such as `city.trained`. A named span or number of Standard turns. Defaults to the open reporting period, which advances when an issue publishes. |
| `when` | Yes | One JavaScript expression or a list whose entries must all pass. |
| `useValues` | No | One group from `valueGroups` in the same file. |
| `values` | No | Expressions specific to this rule. They can add to or replace names from the shared group. Non-null scalar results can become placeholders in an ungrouped story. |
| `tier` | Yes | A [tier name](#tiers-adjustments-and-stakes) or an expression that returns one. |
| `adjust` | No | One expression or a list of expressions that add or subtract points from the tier base. |
| `urgent` | No | Expression that can qualify the development for breaking front page coverage. |
| `group` | No | [Combines](#grouping) matches by key. |
| `repeat` | No | [Controls](#repeats) when a city, player, pair, or world rule can fire again. Events and incidents ignore it. |
| `chance` | No | [Probability](#chance) from 0 to 1 that a qualifying subject or group produces a development. |
| `tags` | No | Labels used in editorial selection, pages and feedback. |
| `enabled` | No | Set to `false` to disable the rule. |

### Subjects

| Subject and expression name | The rule runs once for |
| --- | --- |
| `city` | Each visible city at the cutoff |
| `player` | Each known player, including the receiver and city-states |
| `pair` | Each visible pair with a known war or peace observation |
| `event` | Each permitted event of the listed types in the reporting period |
| `incident` | Each inferred [war or peace incident](war-and-peace.md) in the reporting period |
| `world` | The whole check; use globals such as `cities` and `players` |

An event or incident remains a subject if it is inside the reporting period even when the rule has a shorter `window`. See the [facts reference](facts.md) for the available globals and helpers.

Visibility decides the subject, not the story. Once a city is visible, the rule reads its full record, including a foreign city's production, food and unhappiness causes. Once a player is visible, the rule reads its policy names, ideology and military strength without a diplomat. Event visibility, contact and the event-level insight gates still decide which stories a reader can receive. See [visibility and subject access](facts.md#visibility-and-subject-access).

## How a check evaluates triggers

Each enabled rule tests its subjects against the same fact model. A `when` list runs in order and stops at the first false result, [hidden or missing fact](facts.md#hidden-and-missing-facts), or error. Conditions use JavaScript truthiness: for example, a readable nonempty `city.majorityReligion` passes.

After `when` and repeat eligibility pass, an ungrouped match tests `chance` before evaluating values and scoring. A grouped match evaluates values and forms groups before testing `chance` and scoring. Values run in order, starting with the shared group. A rule can replace a shared expression in place; new names come after the group. A skipped publication still has an audit of results, errors, and evidence.

## Expressions and authored choices

All expressions can read the check's [globals](facts.md#globals). Other names depend on where the expression runs:

| Place | Additional bindings |
| --- | --- |
| Trigger `when` | The subject, such as `city` or `pair` |
| Trigger `values`, `group.by`, and ungrouped `tier`, `adjust`, and `urgent` | The subject and any earlier values |
| Grouped `tier`, `adjust`, and `urgent` | The [group bindings](#grouping) |
| Template and variant conditions and weight adjustments | The subject's visible facts, unambiguous value names, `values`, `triggerValues`, `subject`, `period`, and `group`, `key` and `count` for a single group |
| Template `merge.match` | `lead` and `member`: the combining template's facts and a selected story's facts, with `member.templateIds` identifying its templates |
| Merge values and variants | The combining template's bindings, plus `merge.members` and `merge.count`; variants also get the computed `merge.values` |
| Style preferences | The variant bindings and `story`, with `tier`, `importance`, `urgent`, and `tags` |
| Page, design, layout, and masthead conditions and weight adjustments | No candidate bindings |

See [authoring choices](../editorial.md#authoring-choices) for how these expressions control eligibility and weight.

The QuickJS runner validates expressions, including shortcuts and stakes, when the catalogue loads. It has no filesystem, network, clock, or random source. It skips an expression that exceeds its budget for the rest of the check. After eight distinct expressions overrun, it skips remaining evaluations.

Each batch has a 128 MiB memory limit. Facts cross into QuickJS as ASCII JSON. The runner sends an index first, then fetches rows and shared values as expressions read them. The guest keeps a bounded cache of each. Dates, gaps, and citations stay intact, including for explicit reads outside the reporting window.

## Tiers, adjustments, and stakes

Choose a tier for what happened. Use shared stakes to account for why it matters to the reader. Add a custom adjustment only when a separate fact should change the ranking.

| Tier | Stock base | Stock example |
| --- | --- | --- |
| `crisis` | 100 | We become a vassal |
| `major` | 75 | We enter a new era |
| `notable` | 60 | We gain a city-state ally |
| `routine` | 45 | A city completes a defense |
| `filler` | 30 | A city completes an ordinary building |

A tier expression can distinguish stories of different kinds, for example `ours ? 'major' : 'notable'`. Use `adjust` for differences of degree. Each entry must return a finite number. A hidden fact or error contributes zero for that entry and is recorded in the audit; other entries can still count. A tier that cannot be resolved prevents the development from firing. The audit shows the tier, its base, each adjustment, and the final importance, clamped to 0 through 100.

[Stakes](constants.md#stakes) are shared adjustments that a rule applies by name. They apply only where a rule uses them:

| To weigh | What to use |
| --- | --- |
| A city-state in the news | `player.stake.cityState`, for proximity and our ties to it |
| A civilization's relationship to the reader | For a foreign wonder, use `city.owner.stake.relation`: a friend within seven tiles can add 14 points, while a distant neutral civilization can subtract 8. A diplomat at their capital and a spy in their cities add intel after the clamp, up to 15 more. For news about two civilizations, use `pair.stake.relation`. |
| The city itself | Use `city.stake.place`. A foreign city six tiles from our nearest city gets +5; one 100 tiles away gets −8. `city.stake.intel` adds 3 for our spy on arrival, up to the cap of 10 from 1300 network points, plus 5 for our diplomat at the owner's capital. Use visible `city.isCapital` or `city.population` to add a separate bonus for a foreign capital or a large foreign city. |
| An offensive near a city | Use [tactical observations](facts.md#tactical-observations) to detect a shift in posture. [Rank the offensive by the city's location](examples.md#a-nearby-offensive-outranks-a-distant-one). |

City location and the owner's relationship can count separately. Check whether you want proximity in both, since the relationship stake also considers distance. Do not add a `nearby` or `neighbor` condition to a foreign rule just to keep the story local; distance already ranks it through the place and relation stakes. Keep a distance condition where the story depends on it, such as a near and far pair covering both distance bands, or domestic news about a distant colony. Adjustments help eligible stories compete alongside [novelty, variety, and votes](../editorial.md#developments-selection-and-continuity).

## Repeats

| Policy | When a stateful rule can fire again on the same subject |
| --- | --- |
| `rearm` (default) | After an intervening check where `when` was false. A hidden fact or evaluation error does not rearm it. |
| `once` | Never, once a story for that rule and subject has printed. |
| A span such as `medium` | After this many [Standard turns](constants.md#spans) have elapsed since publication, even if the condition stayed true. |

City, player, pair, and world rules spend their repeat only when the match contributes to a printed story. A match can compete again while it still qualifies. A false condition can rearm an existing match even on a skipped check. Event and incident rules always use `once`; the reporting period and printed fingerprints keep their developments from repeating.

## Publication memory

The `press` and `printed` globals describe already published issues. Rules, templates and presentation expressions can read them.

| Name | Value |
| --- | --- |
| `press.issues` | Number of published issues |
| `press.lastIssueTurn` | Latest issue turn, or `null` |
| `printed(ruleId)` | Latest publication `turn` and article `count` for the rule, or `null` |
| `printed(ruleId, subject)` | The same lookup for one city, player or pair |

Grouped articles count toward the rule total and belong to the group key. An individual member gets no credit. Older articles without rule IDs contribute to issue history but have no attribution in `printed`. See the [peace follow-up](examples.md#a-retraction-after-a-printed-peace) for a subject lookup.

## Chance

A qualifying subject or group passes when its seeded draw is below `chance`. The seed combines campaign, receiver, check turn, rule ID and subject or group key. Repeating the same check gives the same result. A failed draw records `chance` in the audit and spends no repeat, so a later eligible check can try again.

## Grouping

To write a pattern rule, match each subject first, then group by what the matches have in common. The stock `neighbors-convert` rule groups foreign cities by their new majority religion and requires at least three matches. Set `group.by` to the common key and `group.min` to the minimum size (default 2). Rate the group with `count`, `key`, or `matches`, for example by adding more points as the group grows. Each match supplies its subject key and evaluated values.

A template can print `{{count}}` and a non-null `{{key}}` for a single group. When combining groups from multiple rules, use the rule ID, as in `{{triggerValues.conversions.count}}`. See [placeholders](../editorial.md#placeholders-and-facts).

## Where to work

Stock catalogue JSON lives under [`vox-agents/newspaper/`](../../../../../vox-agents/newspaper/). Rule evaluation and audit code live in `vox-agents/src/newspaper/editorial/rules/`, with catalogue validation and loading in `editorial/config/`. See [where facts come from](facts.md) before extending the evidence.

From the repository root or `vox-agents/`, use `npm run --silent newspaper:triggers` to list stock IDs and their authored tiers, and `npm run newspaper:sort-triggers` to sort each stock file by ID. The list shows tier expressions as written; evaluating them takes a replay.

## Tune with an overlay

Mirror the catalogue structure and keep the IDs of rules you want to change. Lists such as `when`, `adjust`, and `tags` replace the inherited lists. Use `enabled: false` to turn off a stock rule. See [constant overrides](constants.md#change-or-add-a-name) and [catalogue merges](../editorial.md#catalogue-and-eligibility).

Follow the [replay workflow](../replay.md#iterate-on-a-rule-or-overlay) to load an overlay in a fresh run.

## Probe catalogue behavior

The optional probe catalogue adds synthetic stories, designs and an Opinion page. See [how to load it and what it covers](examples.md#probe-catalogue-examples).

## Verify changes

Compare fresh replays using the same recording, receiver, range and frequency. For engine changes, build MCP first, then run the Vox Agents newspaper tests and type check:

```sh
npm run build -w mcp-server
npm run test:mock -w vox-agents -- tests/mock/newspaper
npm run type-check -w vox-agents
```

Run `npm run test:mock -w mcp-server -- tests/newspaper` for projection changes and `npm run build:newspaper -w vox-agents` for reader changes.
