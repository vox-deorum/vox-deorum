# Newspaper editorial decisions

Use this reference to choose a stock template, write copy whose placeholders can print, and check which variant the editor selected. A **development** is a [trigger match](triggers/overview.md) for one player: a rule matched a visible subject. A **candidate** is a template's proposed story from one or more developments. A **variant** is a version of its prose.

```mermaid
flowchart LR
  A["Trigger matches"] --> B["Eligible candidates and variants"]
  B --> C["Rank, place, and combine stories"]
  C --> D["Draw prose and build the issue"]
  D --> E["Archive the issue for the reader"]
```

Start with [catalogue and eligibility](#catalogue-and-eligibility) to write a story, the [writing guide](../writing.md) for craft, and the [Writing Desk](writing-desk.md) to work in the UI. To diagnose a choice, [compare fresh replays](replay.md#iterate-on-a-rule-or-overlay) and read the [selection outcomes](#developments-selection-and-continuity).

## Catalogue and eligibility

Find these files in the [stock catalogue](../../../../../vox-agents/newspaper/).

| Catalogue file | Controls |
| --- | --- |
| `defaults.json` | Frequency, sections kept, scoring and penalties, style repetition, [rumor wrappers and anonymous names](#access-levels-in-print), and votes |
| `constants.json`, `triggers/*.json` | [Shared values](triggers/constants.md) and [which developments qualify and how they score](triggers/overview.md#trigger-entries) |
| `templates/*.json`, `root-templates.json` | Prose variants and shared links |
| `civic-terms.json`, `styles/` | Civic vocabulary, style tags, writing guidance, and rules that adjust variant weights |
| `pages.json`, `designs/*.json`, `mastheads/*.json` | Page order and eligibility, visual layouts, titles, mottoes, and section labels |

The loader reads stock groups in filename order. A sibling file ending in `-variants.json` adds ordinary variants to the template file with the same stem. Name the template by `id` and give each added variant an ID distinct from its ordinary and merge variants. Every template needs at least one tag accepted by a section.

An **overlay** is a folder that mirrors the stock catalogue. Keep the IDs of entries you want to override. Lists of entries with IDs, including variants, merge by ID; lists such as tags, conditions, and paragraphs replace the inherited list. Defaults and constants merge by field. Grouped overlays take precedence over corresponding flat files. [Style rules](#variant-styles) require new IDs. Replay validates and saves the effective catalogue for resume.

## Authoring choices

| Template field | Meaning |
| --- | --- |
| `id`, `triggers`, `tags`, `variants` | Required: stable ID, matching rule IDs, topic and scope tags, and ordinary prose choices |
| `triggerMatch` | `all` (default) requires every named rule to match the same subject during overlapping evidence periods. Groups must have the same member kind and group key. `any` considers each rule's match separately, so a template can cover either a deal rule or a state rule. |
| `triggerSummary` | Eligibility summary in the Writing Desk, which falls back to rule summaries or readable IDs |
| `mode` | `authored` (default); the current editor skips `llmOnly` |
| `when`, `weight` | Eligibility and scoring |
| `names`, `extends`, `links`, `merge` | [Name styling and links](#sharing-links) and rules for [combining reports](#combining-stories) |

A candidate supported by several matches keeps their common period and combined tags, takes the tier and importance of the strongest development, and is urgent if any match is urgent. **Importance** is the adjusted tier score before the editor adds rank bonuses.

Put conditions that define an action, role, outcome, or direction on the template's `when`. A city-state friendship beginning and one ending can share a trigger and use separate templates. Use variant conditions for supporting details, access, or style. When two templates cover the same match, their weights help decide which story ranks higher. If a variant moves to a new template, update its overlay to use the new template ID.

Each variant needs an `id`, `headline`, and `body` (one entry per paragraph). It can add `subheadline`, `byline`, `when`, `weight`, `links`, and [style tags](#variant-styles). The `settled` mark records Writing Desk review and leaves selection unchanged. Saved copy can print as soon as it is eligible.

| Eligibility check | Why a choice can fail |
| --- | --- |
| `when` | A false result, expression error, or hidden [fact](triggers/overview.md#expressions-and-authored-choices) rules out the choice. A batch exceeding its two-second expression limit fails the check. |
| `weight` | `weight.base` (1 by default) plus the adjustments for true conditions must be positive. False conditions, errors, and unavailable facts add zero. Template weight adds to rank; other weights govern draws. |
| Printable prose | The prose and any link labels it uses must have values for all their placeholders. The variant must also suit the story's [access level](#access-levels-in-print). |

### Placeholders and facts

Prose and links use `{{name}}` placeholders. Let a numeric placeholder supply its own unit: write `on {{observedTurn}}`. Require facts that define the story in the trigger's `when`, including before counting roundup members. Articles cite the evidence behind the facts and terms they print.

| Placeholder | Value |
| --- | --- |
| `{{city}}`, `{{cityId}}` | City name and ID for a city subject or an event's linked city. If the linked name is unavailable, `{{city}}` uses the event's recorded `cityName` when present. |
| `{{subject.name}}`, `{{subject.id}}` | Visible subject's name and ID. World and group subjects have neither automatically. |
| `{{turn}}`, `{{observedTurn}}` | The issue cutoff and the observation date, respectively. By default the latter comes from the event or incident, or from a date shared by every group member. |
| `{{period.from}}`, `{{period.to}}` | The matched rules' shared evidence window: exclusive lower bound and inclusive cutoff |
| `{{city.owner.name}}`, `{{city.owner.leader}}` | Identity from a direct reference. The owner's name and ID also have aliases `{{owner}}` and `{{ownerId}}`. |
| `{{lost}}`, `{{originCity}}` | Trigger values, such as a population drop or a trade route's origin |
| `{{terms.<name>}}` | A [catalogue term](triggers/constants.md#terms). `civilization`, `civilizationAdjective`, and `leader` describe the receiver. For modded or localized names, use the recorded name or supply an adjective. |

Identity placeholders follow one reference, as in `{{event.city.name}}`. To print the event city's owner, expose the fact as a trigger value. Do the same for a reference name the desk does not offer, such as `city.formerOwner`. Pantheon stories use the belief's in-game name; older recordings that stored only its effects can still print a founding brief.

For a single group, use `{{key}}`, `{{count}}`, a [group value](triggers/overview.md#grouping) such as `{{roster}}`, or a value shared by all members, such as `{{opponent}}` in a combat roundup. Use `{{example.unit}}` for the first available unit name in a mixed group; conditions can read `example.unit` and `group.matches`. If several rules define the same value, qualify it: `{{triggerValues.conversions.count}}` names one group's count, and `triggerValues.conversions.matches` exposes its members to expressions. An ambiguous bare value leaves the variant out.

The Writing Desk lists trigger values, short reference names such as `owner`, and `merge.values.*` for combinations. With `triggerMatch: "any"`, it offers only trigger values shared by all alternatives, using bare names. It omits IDs, `subject.*` and `period.*` but lets you keep placeholders from saved copy. Before checking copy, it repairs a spelling that matches one listed name by alias or by ignoring case, punctuation, and a trailing `name`. For example, `{{city.name}}` and `{{cityName}}` become `{{city}}` when that is the only match. It removes stray braces and repeated units such as `{{turnsLeft}} turns`. The editor still accepts longer runtime aliases and IDs.

| Name pattern for a numeric value | Printed unit |
| --- | --- |
| Exact `period.from` or `period.to`; a final segment of `turn` or ending in `Turn` except `PerTurn` (case-sensitive) | `turn 42`, or `Turn 42` at the start of a sentence |
| Final segment exactly `population` or `largestPopulation` | Census estimate from Civ V's population formula. Other counts, such as citizens affected by famine, keep their scale. |
| Final segment exactly `tourism` | `1 tourism point per turn` or `600 tourism points per turn` |
| Ends in `percentage` or contains `happiness` or `weariness` (case-insensitive) | percent |
| Contains `points`, `turns`, or `distance` (case-insensitive) | point, turn, or tile, with plurals as needed |

Use `{{count|power|powers}}` to append a noun to a plain count. String values print as text, with a [deal terms exception](#access-levels-in-print).

### Sharing links

Set `extends` to `city` to inherit the root link from `{{city}}` to `{{cityId}}`. Roots in `root-templates.json` have an `id` and `links` only; an overlay root with the same ID replaces the whole root. A template inherits links from its root, and ordinary, companion, and merge variants inherit from the template. An explicit list replaces the inherited one; `[]` disables it. Omit an overlay field to keep the stock value, use `links: null` to inherit again, or use `extends: null` to clear the root.

A link names a prose placeholder, a display label, and a typed destination. For `pedia`, use a single concept with its own Civilopedia article and set `entry` to its printed name, such as `Mining`, or a placeholder such as `{{tech}}`. Civilization V looks up the full title, ignoring case, and opens Game Concepts if no article matches. Leave era names, policies, and ideology tenets unlinked; their printed names are unreliable, and an ideology such as Order can match another article first. Unique buildings and units are indexed with a civilization prefix, so links using only their printed names fall back to Game Concepts.

A label must resolve only when its placeholder occurs in the headline, subheadline, byline, or body. A missing destination, such as a city ID, leaves the label as plain text. List name placeholders without braces in `names`, such as `terms.leader`, to let designs style them. An underline marks a link.

### Civic vocabulary

Use `{{terms.civic.government}}`, `{{terms.civic.people}}`, `{{terms.civic.leaderTitle}}`, and `{{terms.civic.leaderAddress}}` for the receiver, or a qualified name such as `{{city.owner.civic.people}}` for a visible player. Ordinary references use the cutoff, dated references use their own date, and unresolved references supply no terms.

An eligible active ideology takes precedence. Otherwise the editor picks the highest eligible branch tier, then the largest policy count. It breaks ties alphabetically and uses alphabetical order alone if any count in that tier is missing. The stock tiers are in `civic-terms.json`; an optional `eras` list restricts a profile to those recorded eras.

Terms layer from `defaults` to the winning branch or ideology, then the civilization's terms, then its overrides for the winner. Add slots to `defaults`. Key civilization entries by recorded name, for example `civilizations.Rome.branches.Progress.government` for Rome under Progress. Use `null` to disable an inherited branch, ideology, or civilization entry. The words express the paper's point of view.

### Access levels in print

Each story has an [access level](visibility.md#access-grade): `exact`, `coarse`, or `rumor`. A rule's [`access` result](triggers/overview.md#trigger-entries) takes precedence. Otherwise a city or event uses its `access.level` (default `exact`), and other subjects default to `exact`. A group takes its least exact member level; a story supported by several rules takes the least exact of their levels.

| Level | Effect on print |
| --- | --- |
| `exact` | Numbers use their usual formats. Excludes rumor variants. |
| `coarse` | Counts, amounts, populations, and percentages use [coarse words](triggers/constants.md#coarse-words). Turn dates, spans, points, and distances keep their usual formats. Excludes rumor variants. |
| `rumor` | Uses the same coarse words. If any eligible variants use the `rumor` voice, only those enter the draw. Otherwise the other eligible variants can print with a wrapper at the start of the first body paragraph. |

A placeholder that names one of the receiver's own figures, such as `{{ourStrength}}` or `{{ourUnits}}`, keeps its exact format in a coarse or rumor story. Give such a trigger value an `our` prefix. Foreign values such as `{{theirStrength}}` still print as coarse words.

An authored rumor variant with missing placeholders, a failed condition, or nonpositive resolved weight does not prevent that fallback. With `defaults.rumorWrapper` (`true`) and a nonempty `rumorWrappers` pool, one wrapper is drawn per story and stays the same on a rerun. `anonymousNames` supplies phrases such as “a distant empire” for an unmet civilization returned by [`nameOf`](triggers/facts.md#access-grade-facts). The phrase varies by story and placeholder and prints without name styling.

Deal events and peace incidents can carry a separate terms level. When present, that level controls numeric formatting even if the story level differs. At `coarse` or `rumor` terms level, standalone figures inside string substitutions also become coarse words. A [combined story](#combining-stories) uses the least exact story level among its sources. If any source has a terms level, take the least exact of each source's terms level, or its story level when it has no terms level. Combined prose uses the same voice and wrapper rules.

### Variant styles

Set voice (how the piece sounds), stance (its point of view), and genre (its form) together or use the defaults: `general`, `neutral`, and `report`. Their definitions and drafting guidance are in `styles/voice.json`, `styles/stance.json`, and `styles/genre.json`. Topic tags decide placement; style tags affect the prose draw.

Each style rule has an `id`, `match`, `when`, and nonnegative `multiplier`. A variant must match an allowed tag for every kind named in `match`. The editor reads `voice-rules.json`, `stance-rules.json`, `genre-rules.json`, then `mixed-rules.json` for rules spanning multiple kinds, with overlays after stock. Overlays can redefine tags; added rules need new IDs.

The editor multiplies the factors from applicable rules. A zero removes matching variants from the draw when another choice remains. If the rules exclude every variant, the editor keeps the original weights so the selected story can still print. Rules that match the entire pool are skipped.

Stock rules exclude `broadcast` before the Modern era and `feed` before the Information era when the era is known. The factor for `feed` is 1.5 in the Information and Future eras. The `general` rule has `when: "true"` and a multiplier of 0.5.

Rules can read `story.tier`, `story.importance`, `story.urgent`, and `story.tags`. Guard subject-specific reads, for example with `subject.kind === 'city'` before `city.happinessDelta`. A false condition, error, or hidden fact leaves weight unchanged; the audit includes evidence from applied rules. Put facts the copy requires in the variant's own `when`.

The editor draws prose in page order, starting with the lead when there is one. On the front it draws the first story on a different subject second, when available. Each earlier article with the same tag applies a factor from `defaults.styleRepeat`: 0.8 for `general` through `voiceOverrides`, 1.25 for other voices, 1 for stance, and 0.75 for genre.

The editor also remembers the template and variant that supplied each article. Stock `variant: 0` excludes copy already used anywhere in the issue. Stock `previousVariant: 0.15` gives copy from the last published issue 15% of its usual draw weight. If these factors leave no choice, the editor draws from the original eligible pool. Omitting either factor gives it a value of 1.

### Combining stories

Use `merge.match` to test a selected `member` against the combining candidate, `lead`. The lead can supply a combination even if its ordinary article was never selected. `merge.min` sets the minimum number of other stories; a higher `merge.priority` wins when combinations compete.

`merge.variants` and `merge.values` can use `merge.members` and `merge.count`. A scalar value named `attackers` prints as `{{merge.values.attackers}}`. Use an empty ordinary `variants` list for a merge-only template. Set a stock variant's `when` to the string `"false"` to suppress it, or set `merge: null` to disable a stock combination in an overlay. See [war coverage](triggers/war-and-peace.md#combining-declaration-reports) for an example and [combining during selection](#combining-during-the-loop) for slot and fallback rules.

For example, the Congress roundup combines ordinary votes from one sitting and can absorb the matching call to vote. A lost city-state alliance can run with the new ally, the end of friendship and our withdrawal of protection. The protection rule itself checks the last action by each protector for each city-state, so a pledge withdrawn before publication gets one account of the reversal.

### Audit and fill stock variant pools

From the repository root, use these commands to count stock prose and prepare briefs at the same floor. Pass a fresh output directory when exporting.

```sh
npm run newspaper:audit-variants -- --min-variants 5
npm run newspaper:export-variant-briefs -- .tmp/variant-briefs-review --min-variants 5
```

Both count authored ordinary and merge pools separately and omit the empty ordinary pool of a merge-only template. Counts include companion files, conditional and unsettled variants, and default styles for untagged variants. The audit defaults to 3 and reports pools below the floor plus counts and shares by style tag; `--json` gives raw counts for all pools and tags. Export defaults to 5 and `.tmp/newspaper-variant-briefs`. It writes one brief per base file with a thin pool, listing saved variants, placeholders, and a planning table, plus `style-tags.md` with counts and guidance. See the [repository's variant drafting skill](../../../../../.agents/skills/add-newspaper-variants/SKILL.md) for the workflow, and use replay to check whether a variant can print for a given story.

### Pages and designs

`pages.json` defines one front and six sections, in the order below. Section eligibility uses its condition and topic tags. The broad `domestic` and `international` sections come last; see [selection](#developments-selection-and-continuity) for how stories find a slot.

| Order | ID | Label | Tags |
| --- | --- | --- | --- |
| 0 | `front` | The Record | Any story |
| 1 | `war` | The Front Lines | `military` |
| 2 | `assembly` | The Assembly | `congress` |
| 3 | `economy` | Trade and Livelihood | `economy`, `trade` |
| 4 | `learning` | Faith, Arts and Learning | `religion`, `culture`, `science` |
| 5 | `home` | At Home | `domestic` |
| 6 | `abroad` | Beyond Our Borders | `international` |

| Page | Briefs | Most stories | When it takes a lead |
| --- | --- | --- | --- |
| Front | Exactly 4 | 5 | The first urgent story leads a breaking page. Otherwise a page of 5 needs its highest-importance story to beat the runner-up by at least 15 importance points. |
| Section | 2 or 4 | 5 | The same 15-point gap on a page of 3 or more stories. |

After repairing the front, the editor removes the weakest briefs until section briefs come in pairs and drops sections below two stories. It keeps the best `defaults.sections` (2) by total story score, in page order. Dropped and trimmed stories move best first to a kept section that takes their tags and has room. After reflow, the editor trims odd brief counts again; two arrivals can complete a pair.

Each kept section can then replace its weakest nonurgent brief with one higher-scoring displaced story if the page still fits. For example, a lone deal tagged `trade` and `international` can move from Trade and Livelihood to a full Beyond Our Borders page. An article prints on one page, and the [design](design-selection.md#which-design-runs) determines how it looks.

### Masthead rules

After choosing a design, the editor draws a **masthead**, the publication's title and optional motto, with optional section labels. For the Steam-Press Broadsheet, *The Workers' Herald of Rome* under Order calls the home section *Everyday Life*, while *The Free Press of Rome* under Freedom calls it *The Public Square*.

| Rule field | Use |
| --- | --- |
| `id`, `title` | Unique rule ID and printable title; overlays override by ID |
| `when`, `weight` | Eligibility and relative weight (base 1 by default). Set `when` to the string `"false"` to disable a stock rule. |
| `designs` | Compatible design IDs. Omit to allow any design. |
| `motto`, `pageLabels` | Optional motto and labels keyed by page ID |

Use [terms](triggers/constants.md#terms) in titles, mottoes, and labels, as in `The {{terms.capital}} Courant`. An unprintable title or authored motto rules out the candidate. The draw stays stable for the same campaign, receiver, and design while eligibility and weights stay the same. Labels fall back from a printable rule label to the design label, then the page default.

Without a winning rule, the design tries a printable exact civilization title, then `"*"`, then its base title. Use `civilizationTitles: null` to clear custom titles. An unresolved placeholder in the final title or motto makes the design ineligible; an empty resolved title uses `defaults.publicationTitle` (`The Civic Record`). The archive saves the choices. Use [**Recorded** replay](../reader/replay.md) to see the saved issue, the CLI audit to find the winning rule and evidence, and **Mockups** to see design fallbacks.

## Developments, selection, and continuity

The editor takes the best remaining candidate by urgency, then rank, then ID. It tries the front first, then the earliest eligible section whose tags match and that has room. It skips a nonurgent candidate with nonpositive rank, or a candidate sharing a key with a placed story: the trigger match, a continuing series (rule and subject), or a conflict key such as a war or peace incident. Different matches of the same rule can both print; the shared rule ID reduces rank. The loop ends when candidates run out or every page holds five stories.

| Rank component | Stock calculation |
| --- | --- |
| Importance and template weight | Adjusted tier score plus resolved template weight |
| Template bonus | +1 for each earlier check where the template had a printable candidate in contention and missed publication, until it prints |
| Series history | 15% of the highest series score. Published importance adds to the series, which decays by 0.94 per recorded turn. |
| Novelty and variety | +6 if none of the candidate's series has printed; +8 if it adds a tag the issue has not placed yet |
| Votes | [Feedback](#votes-and-preferences), capped at ±25 |
| Rule repetition | Subtract `defaults.rulePenalty` (15) per earlier placed story with an overlapping rule ID |
| Rule fatigue | Subtract `defaults.ruleFatigue` (10) per printed item with an overlapping rule ID, faded by `defaults.decayPerTurn` (0.94) per turn since its issue |

### Template bonuses

A **template bonus** gives kinds of stories that keep missing the paper a better chance later. A template gains one point per completed check, even if several candidates miss or the check publishes no issue. Candidates without printable ordinary variants and stories already covered in an earlier issue do not earn a point. An issue clears the bonus for each template it prints, including the templates credited in a roundup. For example, after three checks where eligible building openings miss the issue, the next opening gets three extra rank points. The bonus leaves importance, urgency and page rules unchanged. The CLI audit records it as `templateBonus` on candidate scores where it applies.

### Rule penalties

Repetition counts earlier placements in the current issue. Fatigue counts only printed items from earlier issues, so a story trimmed or dropped before printing adds no fatigue. For example, a third foreign wonder report loses 30 points for the two earlier placements (`2 × 15`). If two matching reports also printed five turns ago, fatigue deducts about 14.7 more (`2 × 10 × 0.94^5`), for about 44.7 points off its rank.

### Combining during the loop

After each placement the editor rebuilds combinations with eligible prose. A combination keeps its sources and urgency and scores as its strongest placed member. On the earliest page containing a member, the combination occupies the first slot belonging to a member. If the combining candidate's own article was selected, it counts as a member and is replaced too. The freed slots can take more stories, and an urgent combination must be on the front. If the front remains short after repairs, the editor fills again without the lowest-priority combining template in use. It repeats until the front fills or no combination is left.

### Front subjects and the reserve

When the first three front stories share a subject, the editor saves the next slot for a different one. A story that fits the front's brief and lead limits but loses out on subject variety and finds no section goes into a **reserve**. After placement, if the front still shares one subject, the editor moves in the best story of another subject from a section. If it replaces a brief, that brief returns to the section when its tags fit and there is room. The editor fills any remaining front slots from the sections and reserve, which lets a one-subject issue print when needed.

In the [CLI audit](replay.md#generate-examples-from-the-command-line), compare trigger results, ranks, combinations, placement, `selectedVariants`, and `selectedStyles`. Design, layout, and prose draws use separate seeds. The coverage outcomes tell you where a candidate stopped:

| Coverage outcome | Meaning |
| --- | --- |
| `outranked` | The candidate found no page that could take it under the placement rules. |
| `unplaced` | The candidate was selected but did not appear in a published issue, for example after a section was trimmed. |
| `unpublished` | The candidate was selected but the check skipped. |
| `conflict`, `printed-before` | A placed story shares a trigger match, series, or conflict key; or the story's fingerprint was already covered in an earlier issue. |
| `not-positive`, `no-variants` | The candidate was nonurgent and had nonpositive rank, or had no eligible ordinary variants. |

Publication closes the reporting period and spends [repeat memory](triggers/overview.md#repeats) for printed series, including stories covered by a combination. The front needs four briefs besides any lead. If it falls short, the check skips. A skip advances the schedule and keeps the reporting period open. Series scores decay on both outcomes.

## Votes and preferences

Each unique article has one current vote: -1, 0, or +1. Replacing or clearing it removes its previous contribution at the next check. Past issues stay intact, and article importance does not multiply votes.

| Adjustment | Computation |
| --- | --- |
| Series | Sum votes for items carrying the series, then multiply by `feedback.series` (10). Series votes do not expire. |
| Tag window | Latest unique items, including unrated ones, up to `feedback.window` (50) |
| Tag distinctiveness | `1 + ln((N + 1) / (df + 1))`, where N is the number of items in the window and df is the number carrying the tag |
| Tag bonus | Sum each carrying item's vote divided by its distinct tag count, then multiply by distinctiveness and `feedback.tag` (3). |
| Candidate adjustment | Add the candidate's series adjustments to the mean bonus for its distinct tags, then cap the total at `±feedback.bound` (±25). |

The decision saves the votes and adjustments used at the cutoff. [Replay preferences](../reader/replay.md#stop-resume-or-start-fresh) control future checks. If LLM editing is requested, the editor records the fallback to authored rules.

## Ownership and inputs

[Catalogue loading](../../../../../vox-agents/src/newspaper/editorial/config/load.ts) prepares the inputs, [the check](../../../../../vox-agents/src/newspaper/editorial/check.ts) runs the editor, and [page filling](../../../../../vox-agents/src/newspaper/editorial/selection/fill.ts) selects the stories. [Presentation](../../../../../vox-agents/src/newspaper/editorial/presentation/issue.ts) builds the issue document with the chosen masthead and page layouts. The [archive](replay.md#source-storage-and-api) saves that document, and the [reader](../../../../../vox-agents/newspaper/src/reader/story.ts) renders it. See the [publication state contract](../../../../../vox-agents/src/newspaper/contracts/publication.ts) and [verification commands](triggers/overview.md#verify-changes).
