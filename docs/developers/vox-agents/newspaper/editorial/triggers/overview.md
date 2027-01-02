# Newspaper trigger overview

Use this guide to write a **trigger** or find out why it did not fire. A trigger tests facts available to the **receiver**, the player the paper is written for. A match produces a **development**, such as a city shrinking after training settlers. A [story template](../editorial.md#authoring-choices) turns that development into copy that can compete for space.

```mermaid
flowchart TD
    A["Subject<br/>city, player, pair, event, incident or world"] --> B["Subject guards<br/>when and repeat eligibility"]
    B --> C{"Grouped rule?"}
    C -->|"No"| D["Subject chance"]
    D --> E["Subject values"]
    C -->|"Yes"| F["Member values and partition by key"]
    F --> G["Minimum group size"]
    G --> H["Group chance"]
    H --> I["Group values"]
    E --> J["Rating<br/>tier, adjustments, urgency and access"]
    I --> J
    J --> K["Development<br/>importance clamped to 0–100"]
    K --> L["Story template competition"]
```

## Add a trigger

1. Describe what happened in one sentence and pick a [subject](#subjects). A city-state switching allies is an `event`; a capital outgrown by another of our cities is a `world` comparison.
2. Find the [facts](facts.md) and [constants](constants.md) the rule needs. Choose a [tier](#tiers-adjustments-and-stakes) and any adjustments that help the story rank.
3. Write the rule in a topical file under [`triggers/`](../../../../../../vox-agents/newspaper/triggers/). Start `when` with tests that reject many subjects, and bind facts needed by the story in `values`.
4. Add a template under [`templates/`](../../../../../../vox-agents/newspaper/templates/). Name the rule's ID in `triggers` and add at least one eligible variant. Template and variant weights default to 1.
5. Start a fresh [replay](../replay.md#iterate-on-a-rule-or-overlay). Read the issue and audit together to see what matched, what qualified for selection and what printed.

## A first example

Stock `settler-departure` checks our cities for a population drop over `recent` (5 Standard turns), eligible settler training in that window since the last issue, and positive food income. `values.lost` binds the population difference for `{{lost}}` and for the score. Try the [two-file overlay](examples.md#a-city-shrinks-after-sending-settlers) to change the score and wording.

## Trigger entries

Each file holds a list of rules. To share named expressions within a file, wrap the list in `rules` and define `valueGroups`. For example, `agreements.json` defines the `deal` value group. The loader expands shared values before applying overlays, so overrides can replace individual expressions by rule ID. Saved replays and the Writing Desk use the expanded values.

| Field | Required or default | Meaning |
| --- | --- | --- |
| `id` | Required | Stable name referenced by templates. Keep it when moving or tuning the rule. |
| `summary` | Omitted | Explains when the rule fires in the Writing Desk tooltip and writer's brief; the template can override it with `triggerSummary`. |
| `subject`, `event` | Subject required; event types required for `event` subjects | What to test; `event` is a type or list of types. See [subjects](#subjects). |
| `when` | Required | A JavaScript condition, or a list of conditions called **guards** that must all pass. |
| `useValues`, `values` | No named values | Shared group from the same file and rule expressions, in that order. `group.useValues` supplies shared expressions for `group.values`. |
| `window` | Open reporting period | Positive [Standard duration](#timing) given as a span name or a number of turns. |
| `tier`, `adjust` | Tier required; no adjustments | Named base or expression returning a tier name, plus one or more optional [point adjustments](#tiers-adjustments-and-stakes). |
| `urgent` | False | An expression whose truthy result can qualify the development for a breaking front. |
| `access` | City and event: subject's level if available; otherwise `exact` | Expression returning `exact`, `coarse` or `rumor`. A group defaults to its least exact member level. If the result is hidden or invalid, the default still applies. |
| `group` | One development per match | [Combines](#grouping) matches by key; `group.min` defaults to 2. |
| `repeat` | `rearm` for stateful subjects | [Controls](#repeats) when a city, player, pair or world match can fire again. Events and incidents ignore it. |
| `chance` | 1 | [Probability](#chance) from 0 to 1 that an eligible subject or group fires after passing its earlier stages. |
| `tags`, `enabled` | No tags; enabled | Labels for selection, pages and feedback; set `enabled: false` to disable the rule. |

### Subjects

| Subject and expression name | The rule runs once for |
| --- | --- |
| `city` | Each visible city at the cutoff |
| `player` | Each known player, including the receiver and city-states |
| `pair` | Each visible pair with a known war or peace observation |
| `event` | Each permitted event of a listed type in the reporting period |
| `incident` | Each inferred [war or peace incident](war-and-peace.md) in the reporting period |
| `monopoly` | Each of our revealed resources with award readings at the previous publication boundary and cutoff, regardless of the rule window |
| `world` | The whole check; use globals such as `cities` and `players` |

For an allowed event type, a named civilization the receiver has met is a common route into the event list. The type's access policy still applies: some outcomes are public, private events go through participant projection, and events with only unmet civilizations can become teasers or be dropped. Events with no named civilization normally need recorded access. See [the visibility policy](../visibility.md) and [readable subject facts](facts.md#visibility-and-subject-access).

### Timing

The **reporting period** runs after the previous publication boundary through the current cutoff, the turn the editor checks. `window` sets a lookback for `before`, `history` and event-list reads such as `events` and `city.trained`. Use a positive number or a [named span](constants.md#spans); both use Standard turns and scale with game speed. Event and incident subjects still come from the full reporting period, even when `window` is shorter.

## How a check evaluates triggers

Guards in `when` run in order and stop on the first falsy result, hidden read or error. Conditions use JavaScript truthiness: a readable nonempty `city.majorityReligion` passes.

Values run in order. Replacing a shared expression keeps its position; new names come after the shared values. A hidden read or evaluation error in a member or group value stops that match or group. A known `null` can be bound for later expressions, but cannot fill a placeholder by itself. For an optional value, use `get` with an explicit fallback, such as `city.get('owner.name') ?? null`. See [hidden and missing facts](facts.md#hidden-and-missing-facts).

Use the audit's first failing guard or value to diagnose a missing match. A skipped publication still records results, errors and evidence.

## Expressions and authored choices

Every expression can read the check's [globals](facts.md#globals). Other names depend on where it runs:

| Place | Additional bindings |
| --- | --- |
| `when` in a rule | Its subject, such as `city` or `pair` |
| `values`, `group.by` and ungrouped rating | The subject and earlier values |
| `group.values` and grouped rating | The [group bindings](#grouping) and earlier group values |
| Template and variant conditions and weights | Visible subject facts, unambiguous values, `values`, `triggerValues`, `subject` and `period`; for a single group, also `group`, `key` and `count` |
| Template `merge.match` | `lead` and `member`; `member.templateIds` identifies the selected member's templates |
| Merge values and variants | The combining template's bindings, `merge.members` and `merge.count`; variants also get `merge.values` |
| Style preferences | Variant bindings and `story` with `tier`, `importance`, `urgent` and `tags` |
| Page, design, layout and masthead choices | No candidate bindings |

See [authoring choices](../editorial.md#authoring-choices) for eligibility and weights. Catalogue expressions are trusted code, validated at load. They run in a shared V8 context with frozen globals and no clock or randomness. Live checks use a worker thread; browser and command-line replays run on the main thread. A batch timeout of 2 seconds fails the whole check. Fact views preserve dates, gaps and citations for explicit reads outside the reporting window.

## Tiers, adjustments, and stakes

**Importance** is the tier base plus adjustments, clamped to 0–100. Pick a tier for what happened; use adjustments for differences of degree.

| Tier | Stock base | Stock example |
| --- | --- | --- |
| `crisis` | 100 | We become a vassal |
| `major` | 75 | We enter a new era |
| `notable` | 60 | We gain a city-state ally |
| `routine` | 45 | A city completes a defense |
| `filler` | 30 | A city completes an ordinary building |

A tier expression must resolve to a known tier. Each `adjust` expression must return finite points. A hidden read, error or invalid number contributes zero for that entry; the audit records it alongside the other adjustments, tier base and final importance.

A [**stake**](constants.md#stakes) is a reusable adjustment. Access grade affects [how the story prints](../editorial.md#access-levels-in-print); to change importance, add `access.score` in an adjustment or use a stake that includes it. For two foreign cities six and 100 tiles from our nearest city, the distance component of `city.stake.place` is +5 and -8 points, respectively, before adding each city's access score.

Both place and relation stakes can count distance, so check for double counting if you use both. Use a distance guard when distance defines the story, such as coverage of a distant colony. [Selection](../editorial.md#developments-selection-and-continuity) also weighs factors such as novelty and variety.

## Repeats

A **stateful match** is a city, player, pair or world match. It spends its repeat only when it contributes to a published story, including through a combined story. A match that fires without printing can compete again while it still qualifies.

| Policy | When the same rule and subject can fire again |
| --- | --- |
| `rearm` (default) | After a check with a falsy guard, even if no issue publishes. A hidden guard or error leaves the prior state in place. |
| `once` | Never after a story it supported has printed. |
| A duration such as `medium` | After this many [Standard turns](constants.md#spans) since publication, even if the condition stayed true. |
| `{ "groupChangeAfter": 10 }` | On a grouped stateful rule, after the wait in Standard turns, if a guard cleared or the subject now belongs to a different group than when it printed. |

Event and incident rules always use `once`. The reporting period bounds their subjects, and published fingerprints suppress developments the paper has already covered.

The shared city grievance rule uses a 10-turn wait. A city that appeared in a culture story can join a distress story once that wait has passed, if at least three eligible cities share distress as their leading complaint. The wait also applies when a guard clears. If an older checkpoint has no saved cause for a city, a guard must clear before it can join another story. Hidden facts or errors leave repeat memory unchanged.

## Publication memory

Rules and choices can read `press.issues` (published issue count), `press.lastIssueTurn` (latest issue turn or `null`) and `printed(ruleId)` (latest publication `turn` and article `count` for the rule, or `null`). Use `printed(ruleId, subject)` for a city, player or pair.

A grouped article counts toward the rule total and belongs to its group key; individual members get no credit. Older articles without rule IDs count toward issue history but have no attribution in `printed`. See the [peace follow-up](examples.md#a-retraction-after-a-printed-peace).

## Chance

The draw must be below `chance`. Its seed combines the campaign, receiver, check turn, rule ID and subject or group key, so repeating the same check gives the same result. A failed draw records `chance` in the audit and spends no repeat. A later eligible check can try again.

## Grouping

Set `group.by` to the common key and `group.min` to the number of matches needed (default 2). Stock `neighbors-convert` groups foreign cities by their new majority religion and requires three matches.

After the group passes chance, `group.values` run once in order. They and the rating can read `count`, `key` and `matches`, whose entries contain a subject key and its evaluated values. For example, stock unit rules build a `roster` from `matches` with up to three entries and a count of any remaining units.

For a single group, a template can print `{{count}}`, a non-null `{{key}}` and group values. A member value prints when every member shares it. For several grouped rules, qualify a value with the rule ID, as in `{{triggerValues.conversions.count}}`. See [placeholders](../editorial.md#placeholders-and-facts).

## Where to work

Start with the [stock catalogue](../../../../../../vox-agents/newspaper/), [rule evaluation and audit](../../../../../../vox-agents/src/newspaper/editorial/rules/), [catalogue loading and validation](../../../../../../vox-agents/src/newspaper/editorial/config/) or [facts reference](facts.md).

From the repository root, list stock IDs and their authored tiers with `npm run --silent newspaper:triggers`. Tier expressions appear as written; evaluate them in a replay. Use `npm run newspaper:sort-triggers` when you want to rewrite stock files in ID order.

## Tune with an overlay

An **overlay** is a folder that mirrors the stock catalogue. Keep the IDs you want to change. Lists such as `when`, `adjust` and `tags` replace the inherited lists. Use `enabled: false` to turn off a stock rule. See [constant overrides](constants.md#change-or-add-a-name) and [catalogue merges](../editorial.md#catalogue-and-eligibility), then [load the overlay in a fresh replay](../replay.md#iterate-on-a-rule-or-overlay).

## Probe catalogue behavior

The optional probe catalogue adds synthetic stories, designs and an Opinion page. See [how to load it and what to check](examples.md#probe-catalogue-examples).

## Verify changes

For catalogue edits, compare fresh replays of the same recording, receiver, range and frequency. For engine changes, build MCP first, then run the Vox Agents newspaper tests and type check from the repository root:

```sh
npm run build -w mcp-server
npm run test:newspaper
npm run type-check -w vox-agents
```

Run `npm run test:mock -w mcp-server -- tests/newspaper` for projection changes and `npm run build:newspaper` for reader changes.
