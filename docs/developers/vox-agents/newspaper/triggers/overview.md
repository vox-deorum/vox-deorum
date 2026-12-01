# Newspaper trigger overview

A trigger tests the recorded facts one player can see. A match produces a **development**, such as a city shrinking after training settlers. A [story template](../editorial.md#authoring-choices) turns the match into copy that can compete for space.

```mermaid
flowchart TD
    A["Subject<br/>city, player, pair, event, incident or world"] --> B["when<br/>all entries must pass"]
    B --> C["Repeat eligibility<br/>rearm, once or a span"]
    C --> D{"Grouped rule?"}
    D -->|"No"| E["chance<br/>seeded draw"]
    E --> F["values<br/>shared group, then rule names"]
    D -->|"Yes"| G["values and groups<br/>group.by and group.min"]
    G --> H["chance<br/>seeded draw"]
    F --> I["tier and adjust<br/>stakes add points"]
    H --> I
    I --> J["Importance<br/>clamped to 0 through 100"]
    J --> K["Story template competition"]
```

| Stage | Job | Section |
| --- | --- | --- |
| Subject | One pass for each city, player, pair, event, incident or the whole world. | [Subjects](#subjects) |
| `when` | Conditions that rule out most subjects before any scoring. | [How a check evaluates triggers](#how-a-check-evaluates-triggers) |
| Repeat eligibility | Whether the same subject may fire again. | [Repeats](#repeats) |
| `chance`, `values`, `group` | A seeded draw, named expressions and group keys. | [Trigger entries](#trigger-entries), [Chance](#chance), [Grouping](#grouping) |
| `tier` and `adjust` | A base for the kind of development, plus [stakes](constants.md#stakes) and custom points. | [Tiers, adjustments, and stakes](#tiers-adjustments-and-stakes) |
| Importance | The development's final score. | [Tiers, adjustments, and stakes](#tiers-adjustments-and-stakes) |
| Story template competition | Templates and variants compete for space in an issue. | [Developments, selection, and continuity](../editorial.md#developments-selection-and-continuity) |

## Add a trigger

1. Describe the development in one sentence and pick its [subject](#subjects). A city-state switching allies is an `event`; a capital outgrown by another of our cities is a `world` comparison.
2. Find the [facts](facts.md) and [constants](constants.md) the rule needs. Choose a [tier](#tiers-adjustments-and-stakes) for the story and any adjustments that help it rank.
3. Add the rule to a topical file under `vox-agents/newspaper/triggers/`. Start `when` with conditions that rule out many subjects. Read the facts the story needs, such as both leaders' names, in `values`; a missing one stops the rule without a separate check. See [hidden and missing facts](facts.md#hidden-and-missing-facts) for when to write `get` instead of a bare read.
4. Add a template under `vox-agents/newspaper/templates/`. Name the rule's ID in `triggers` and add at least one eligible variant. Weights default to 1, so set one only to favor a template or variant. To tune existing coverage, use the [settler overlay](examples.md#a-city-shrinks-after-sending-settlers).
5. Start a fresh [replay](../replay.md#iterate-on-a-rule-or-overlay). Read the issue and audit together to see what matched, what was eligible, and what printed.

## A first example

The stock `settler-departure` rule checks our cities for a population drop after training settlers within `recent` (five Standard turns) and requires positive food income. It stores the population lost in `values.lost`, so the template can print `{{lost}}` and the score can rise with the size of the loss. The [worked overlay](examples.md#a-city-shrinks-after-sending-settlers) shows how to tune both scoring and wording.

## Trigger entries

Each file under `triggers/` holds a list of rules. To share values between rules in one file, wrap the list in a `rules` field and name the shared expressions under `valueGroups`.

- **Shared group:** `agreements.json` defines the `deal` group once, and each deal rule selects it with `useValues`. A grouped rule can also set `group.useValues` to fill its [group values](#grouping), as the combat rules in `war-fronts.json` do for their unit roster.
- **Overlays:** the loader expands the group before applying overlays, so an overlay can replace individual values by rule ID.
- **Saved replays and the Writing Desk:** both use the expanded values.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Stable name the template references. Keep it when moving or tuning the rule. |
| `summary` | No | A brief description of when the rule fires. The Writing Desk uses it for the template tooltip and the writer's brief unless the template sets its own `triggerSummary`. |
| `subject` | Yes | What the rule runs on. |
| `event` | For event rules | One event type or a list of types. |
| `window` | No | Lookback for `before`, `history`, `events`, and facts such as `city.trained`. A named span or number of Standard turns. Defaults to the open reporting period, which advances when an issue publishes. |
| `when` | Yes | One JavaScript expression or a list whose entries must all pass. |
| `useValues` | No | One group from `valueGroups` in the same file. |
| `values` | No | Expressions specific to this rule. They can add to or replace names from the shared group. Non-null scalar results can become placeholders in an ungrouped story. |
| `tier` | Yes | A [tier name](#tiers-adjustments-and-stakes) or an expression that returns one. |
| `adjust` | No | One expression or a list of expressions that add or subtract points from the tier base. |
| `urgent` | No | Expression that can qualify the development for the breaking front. |
| `access` | No | Expression that returns `exact`, `coarse` or `rumor`, the [level the story is told at](../editorial.md#access-levels-in-print). Event and city stories default to their subject's level and other stories to `exact`. An unreadable result keeps the default. |
| `group` | No | [Combines](#grouping) matches by key and can compute group values. |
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

An event or incident remains a subject when it falls inside the reporting period, even if the rule has a shorter `window`. The [facts reference](facts.md) lists the available globals and helpers.

- **Visibility:** a city enters the check when its plot is revealed, and a player when the receiver has met it.
- **City record:** once a city is visible, the rule reads its full record, including a foreign city's production, food and unhappiness causes.
- **Player record:** once a player is visible, the rule reads policy names, ideology and military strength without a diplomat.
- **Events:** an event enters when it names a civilization the receiver has met. A civilization the receiver has not met stays anonymous. See [visibility and subject access](facts.md#visibility-and-subject-access).
- **Access grade:** each city, player and event carries [`access` facts](facts.md#access-grade-facts) that say how well the receiver knows it. They adjust the score and set how exactly the story is told.

## How a check evaluates triggers

Each enabled rule tests its subjects against the same fact model.

1. `when` entries run in order and stop at the first false result, [hidden or missing fact](facts.md#hidden-and-missing-facts), or error. Conditions use JavaScript truthiness, so a readable nonempty `city.majorityReligion` passes.
2. After `when` and repeat eligibility pass, an ungrouped match tests `chance` before evaluating values and scoring.
3. A grouped match evaluates values and forms groups before testing `chance` and scoring.
4. Values run in order, starting with the shared group. A rule can replace a shared expression in place; new names come after the group.
5. A skipped publication still has an audit of results, errors and evidence.

## Expressions and authored choices

Every expression can read the check's [globals](facts.md#globals). Its other available names depend on where it runs:

| Place | Additional bindings |
| --- | --- |
| Trigger `when` | The subject, such as `city` or `pair` |
| Trigger `values`, `group.by`, and ungrouped `tier`, `adjust`, `urgent`, and `access` | The subject and any earlier values |
| `group.values`, then grouped `tier`, `adjust`, `urgent`, and `access` | The [group bindings](#grouping) and any earlier group values |
| Template and variant conditions and weight adjustments | The subject's visible facts, unambiguous value names, `values`, `triggerValues`, `subject`, `period`, plus `group`, `key` and `count` for a single group |
| Template `merge.match` | `lead` and `member`: the combining template's facts and a selected story's facts, with `member.templateIds` identifying its templates |
| Merge values and variants | The combining template's bindings, plus `merge.members` and `merge.count`; variants also get the computed `merge.values` |
| Style preferences | The variant bindings and `story`, with `tier`, `importance`, `urgent`, and `tags` |
| Page, design, layout, and masthead conditions and weight adjustments | No candidate bindings |

See [authoring choices](../editorial.md#authoring-choices) for how these expressions control eligibility and weight.

The QuickJS runner validates expressions, including shortcuts and stakes, when the catalogue loads.

- It cannot access the filesystem or network, tell the time or use randomness.
- It skips an expression that exceeds its budget for the rest of the check.
- Once eight distinct expressions overrun, it skips the remaining evaluations.
- Each batch has a 128 MiB memory limit.
- Facts cross into QuickJS as ASCII JSON. The runner sends an index first, then fetches rows and shared values as expressions read them; the guest keeps a bounded cache of each.
- Dates, gaps and citations stay intact, including for explicit reads outside the reporting window.

## Tiers, adjustments, and stakes

Choose a tier for what happened. Use shared stakes to reflect why it matters to the reader. Add a custom adjustment only when a separate fact should change the ranking.

| Tier | Stock base | Stock example |
| --- | --- | --- |
| `crisis` | 100 | We become a vassal |
| `major` | 75 | We enter a new era |
| `notable` | 60 | We gain a city-state ally |
| `routine` | 45 | A city completes a defense |
| `filler` | 30 | A city completes an ordinary building |

- A tier expression can distinguish stories of different kinds, such as `ours ? 'major' : 'notable'`.
- Use `adjust` for differences of degree. Each entry must return a finite number.
- A hidden fact or error contributes zero for that entry and is recorded in the audit; other entries can still count.
- A tier that cannot be resolved prevents the development from firing.
- The audit shows the tier, its base, each adjustment, and the final importance, clamped to 0 through 100.

[Stakes](constants.md#stakes) are shared adjustments that count only where a rule names one:

| To weigh | What to use | What it adds |
| --- | --- | --- |
| A city-state in the news | `player.stake.cityState` | Proximity and our ties to it |
| A foreign wonder's owner | `city.owner.stake.relation` | A friend whose capital is six tiles from our nearest city adds 11 points (5 for distance, 6 for friendship), while a distant neutral civilization subtracts 8 points. |
| News about two civilizations | `pair.stake.relation` | Relationship points for the pair |
| The city itself | `city.stake.place` | A foreign city six tiles from our nearest city gets +5 points; one 100 tiles away gets −8 points. Its access score is added. |
| How well we know the subject | `event.get('access.score') ?? 0`, or the same read on a `player` | The [access score](constants.md#access-scores): −10 for a civilization we have only met, and up to +10 with a strong diplomat or spy network. The place stakes already include it. |
| A foreign capital or a large foreign city | Visible `city.isCapital` or `city.population` | A separate point bonus you set in `adjust` |
| An offensive near a city | [Tactical observations](facts.md#tactical-observations) | A shift in posture. [Rank the offensive by the city's location](examples.md#a-nearby-offensive-outranks-a-distant-one). |

- City location and the owner's relationship can both add points. Check whether you want proximity counted twice, since the relationship stake also considers distance.
- Do not add a `nearby` or `neighbor` condition to a foreign rule to keep the story local; distance already ranks it through the place and relation stakes.
- Keep a distance condition where the story depends on it, such as a near and far pair covering both distance bands, or domestic news about a distant colony.
- Adjustments help eligible stories compete alongside [novelty, variety, and votes](../editorial.md#developments-selection-and-continuity).

## Repeats

| Policy | When a stateful rule can fire again on the same subject |
| --- | --- |
| `rearm` (default) | After an intervening check where `when` was false. A hidden fact or evaluation error does not rearm it. |
| `once` | Never, once a story for that rule and subject has printed. |
| A span such as `medium` | Once this many [Standard turns](constants.md#spans) have passed since publication, even if the condition stayed true. |

- City, player, pair and world rules spend their repeat only when the match contributes to a printed story. A match can compete again while it still qualifies.
- A false condition can rearm an existing match even on a skipped check.
- Event and incident rules always use `once`; the reporting period and printed fingerprints keep their developments from repeating.

## Publication memory

The `press` and `printed` globals describe issues already published. Rules, templates and presentation expressions can read them.

| Name | Value |
| --- | --- |
| `press.issues` | Number of published issues |
| `press.lastIssueTurn` | Latest issue turn, or `null` |
| `printed(ruleId)` | Latest publication `turn` and article `count` for the rule, or `null` |
| `printed(ruleId, subject)` | The same lookup for one city, player or pair |

- Grouped articles count toward the rule total and belong to the group key. An individual member gets no credit.
- Older articles without rule IDs contribute to issue history but have no attribution in `printed`.

See the [peace follow-up](examples.md#a-retraction-after-a-printed-peace) for a subject lookup.

## Chance

- A qualifying subject or group produces a development when its seeded draw is below `chance`.
- The seed combines campaign, receiver, check turn, rule ID and subject or group key, so repeating the same check gives the same result.
- A failed draw records `chance` in the audit and spends no repeat, so a later eligible check can try again.

## Grouping

To write a pattern rule, match each subject first, then group by what the matches have in common.

- Stock `neighbors-convert` groups foreign cities by their new majority religion and requires at least three matches.
- Set `group.by` to the common key and `group.min` to the minimum size (default 2).
- Score the group with `count`, `key`, or `matches`, for example by adding more points as the group grows. Each match supplies its subject key and evaluated values.
- Name expressions under `group.values` to describe the whole group. They run once per group, in order, before scoring, and read the same bindings. A failed group value drops the group, like a failed member value. For example, the stock combat rules build `roster` from `matches` so the copy can list the lost units.

A template can print `{{count}}`, a non-null `{{key}}`, and any group value for a single group. A member value prints only when every member shares it. When combining groups from multiple rules, use the rule ID, as in `{{triggerValues.conversions.count}}`. See [placeholders](../editorial.md#placeholders-and-facts).

## Where to work

- **Stock catalogue JSON:** [`vox-agents/newspaper/`](../../../../../vox-agents/newspaper/).
- **Rule evaluation and audit:** `vox-agents/src/newspaper/editorial/rules/`.
- **Catalogue validation and loading:** `vox-agents/src/newspaper/editorial/config/`.

See [where facts come from](facts.md) before extending the evidence.

From the repository root or `vox-agents/`, use `npm run --silent newspaper:triggers` to list stock IDs and their authored tiers, and `npm run newspaper:sort-triggers` to sort each stock file by ID. The list shows tier expressions as written, so evaluating them takes a replay.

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
