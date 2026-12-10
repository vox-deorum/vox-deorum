# Newspaper editorial decisions

The editor turns [trigger matches](triggers/overview.md) into stories for one player. A **development** is a matched rule and subject. A **candidate** is a template's proposed story based on one or more developments. The editor ranks candidates with printable prose, combines related reports, and places the winners on pages.

Start in `vox-agents/newspaper/` to author coverage or `vox-agents/src/newspaper/editorial/check.ts` to trace a check. After adding a trigger and template, [compare fresh replays](replay.md#iterate-on-a-rule-or-overlay).

## Catalogue and eligibility

| Catalogue file | Controls |
| --- | --- |
| `defaults.json` | Frequency, sections kept, scoring and rule penalties, style repetition, [rumor wrapper lines and anonymous names](#access-levels-in-print), and feedback |
| `constants.json` | [Shared thresholds, lists, tiers, stakes, shortcuts, and terms](triggers/constants.md) |
| `triggers/*.json` | [Which developments qualify and how they score](triggers/overview.md#trigger-entries) |
| `templates/*.json`, `root-templates.json` | Story variants and shared link lists |
| `civic-terms.json` | Government, people, and leader terms by policy and civilization |
| `styles/` | Style tags, writing guidance, and rules that adjust variant weights |
| `pages.json` | Front page, section order, topic tags, and eligibility |
| `designs/*.json`, `mastheads/*.json` | Visual designs, layouts, titles, mottoes, and section labels |

The loader reads stock groups in filename order. A sibling file ending in `-variants.json` adds ordinary variants to the template file with the same stem. Name the template by `id` and give each added variant an ID distinct from its regular and merge variants.

To override stock entries, mirror the catalogue structure in an overlay and keep their IDs. Lists of entries with IDs, including variants, merge by ID. Lists such as tags, conditions, and paragraphs replace the inherited list. Defaults and constants merge by field. Grouped overlays take precedence over corresponding flat files. [Style rules](#variant-styles) add new IDs instead. Replay validates and saves the effective catalogue for resume. The loader rejects a template with no tag that some section takes, because the front cannot hold every story.

## Authoring choices

An optional `when` tests [permitted facts](triggers/overview.md#expressions-and-authored-choices). A false result, expression error, or hidden fact leaves the choice out. Weighted choices use `weight.base` (default 1) plus each adjustment whose condition is true. An adjustment adds nothing if its condition is false, raises an error, or reads an unavailable fact. If an expression batch exceeds its two-second limit, the whole check fails. The final weight must be positive. Template weight adds to rank; other weights affect draws. Pages use their conditions and topic tags.

When a template names several rules under the default `triggerMatch: "all"`, they must match the same subject with overlapping evidence periods. Groups must share a subject kind and group key. The candidate keeps the overlap, combined tags, strongest development's tier and score, and urgency from any match.

| Template field | Meaning |
| --- | --- |
| `id`, `triggers`, `tags`, `variants` | Required: stable template ID, matching rule IDs, topic and scope tags, and ordinary prose choices |
| `triggerMatch` | `all` (default) or `any`. `all` requires every named rule to match the same subject with overlapping evidence periods; `any` accepts a match from any one rule, as a template shared by a deal rule and a state rule does. |
| `triggerSummary` | Eligibility summary for the Writing Desk, which falls back to rule summaries or readable IDs |
| `mode` | `authored` (default) or `llmOnly`, which the current editor skips |
| `when`, `weight` | Template eligibility, base weight, and conditional adjustments |
| `names` | Placeholders to style as names |
| `extends`, `links` | Root template ID and typed link list |
| `merge` | Rules and variants for combining selected stories |

Each variant needs an `id`, `headline`, and `body` (one entry per paragraph). It can also set `subheadline`, `byline`, `when`, `weight`, `links`, and [style tags](#variant-styles). The `settled` mark records review in the [Writing Desk](writing-desk.md) and leaves selection unchanged. Use the [writing rules](../writing.md) to draft the copy.

Give each distinct development its own template. Put conditions that decide the action, the actors' roles, the outcome, or the direction of a change on the template's `when`. For example, a city-state friendship beginning and one ending can share a trigger and have separate templates, and so can gaining and losing Congress votes. If two templates can cover the same match, set their weights to reflect which story matters more. When a split moves a variant to a new template, point any overlays for that variant at its new template ID.

Use variant conditions for supporting details and for differences in access or style. Follow the [naming rules](../writing.md#name-the-people-and-places-that-define-the-story) when writing new variants for a split.

### Combining stories

A template with `merge` can combine selected stories even when its own ordinary article was not selected. `merge.match` tests a selected `member` against the combining candidate, `lead`. Set `merge.min` to the minimum number of other stories; higher `merge.priority` wins when combinations compete.

`merge.variants` and `merge.values` can use `merge.members` and `merge.count`. A scalar value named `attackers` prints as `{{merge.values.attackers}}`. Use an empty ordinary `variants` list for a new merge-only template. To suppress a stock variant in an overlay, set its `when` to the string `"false"`. Set `merge` to `null` in an overlay to disable the combination.

A combination uses one slot, keeps the original evidence and urgency, and replaces the combining template's own article if it was selected. It needs eligible combined prose; when a combination leaves the front short, the editor fills the pages again without the lowest-priority combining template it used. See [war coverage](triggers/war-and-peace.md#combining-declaration-reports) for an example.

### Variant styles

Set all three tags together or use the defaults. The tag definitions in `styles/voice.json`, `stance.json`, and `genre.json` also hold drafting guidance. Style affects prose choice; placement uses the candidate's topic tags.

| Kind | What it describes | Default |
| --- | --- | --- |
| Voice | How the piece sounds, such as a crier or the press. The `rumor` voice is reserved for [stories told as rumor](#access-levels-in-print). | `general` |
| Stance | Its point of view, such as neutral or pro-government | `neutral` |
| Genre | Its form, such as a report or letter | `report` |

Each style rule has an `id`, `match`, `when`, and positive `multiplier`. A variant needs an allowed tag for every kind in `match`. Put single-kind rules in `voice-rules.json`, `stance-rules.json`, or `genre-rules.json`, and rules that test multiple kinds in `mixed-rules.json`. Rules are read in that order, with overlays after stock. Overlays can redefine tags; added rules need new IDs.

In draws with multiple voices, the stock rules halve the weight of `general` and give `feed` 1.5 times its weight in the Information and Future eras. Rules can read `story.tier`, `story.importance` (adjusted tier score before ranking bonuses), `story.urgent`, and `story.tags`. Guard subject-specific reads. For example, test `subject.kind === 'city'` before `city.happinessDelta`. A false condition, error, or hidden fact leaves the weight unchanged. Applied style evidence goes into the audit. Use the variant's own `when` for facts its copy needs.

The editor draws variants for placed articles in page order, lead story first on each page and the front's different-subject story next. Each earlier article with the same tag applies that tag's repeat factor from `defaults.styleRepeat`: 0.8 for `general` through `voiceOverrides`, 1.25 for other voices, 1 for stance, and 0.75 for genre.

### Audit and fill stock variant pools

From the repository root, use the `newspaper:audit-variants` npm script to find ordinary and merge pools with fewer than three variants. Set a different floor with `--min-variants`. The audit shows the count and share for every voice, stance, and genre tag. Use `--json` for raw counts for every pool and tag. Counts include companion files, conditional and unsettled variants, and default styles for untagged variants. Use replay to see which variants can run for a particular story.

The `newspaper:export-variant-briefs` npm script defaults to a floor of five and writes to `.tmp/newspaper-variant-briefs`. Pass a fresh output directory and audit at the same floor. The script writes one brief per base template file with a thin pool, plus `style-tags.md` with tag counts and guidance. Each brief lists the variants already in the pool, the available placeholders, and an empty planning table.

The `add-newspaper-variants` skill starts with these briefs. Plan distinct style combinations and assign one OpenCode worker per base template file to append plain factual copy. Rerun the audit and check the new placeholders. Placeholder copy can appear in game immediately. Use the Writing Desk to revise both ordinary and combined stories.

### Access levels in print

Each candidate is told at an [access level](visibility.md#access-grade): `exact`, `coarse` or `rumor`. `storyAccess` in `selection/templates.ts` picks it.

| Story | Level |
| --- | --- |
| Its rule sets [`access`](triggers/overview.md#trigger-entries) | The rule's result |
| Event or city subject | The subject's `access.level` |
| Group | The least exact level among its members |
| [Combined story](#combining-stories) | The least exact level among the stories it combines. When one of them carries deal terms, the terms level is also no more exact than any combined story, so no figure prints more exactly than its source story allows. Its `merge.variants` follow the same voice and wrapper rules as ordinary variants. |
| Any other subject | `exact` |

A template that joins several rules takes the least exact of their levels.

| Level | Effect on the printed story |
| --- | --- |
| `exact` | Numbers print as recorded. |
| `coarse` | Counts, amounts, populations and percentages print as [coarse words](triggers/constants.md#coarse-words). Turns, points and distances stay exact. |
| `rumor` | The same coarse words. Variants with the `rumor` voice win when the template has any. Otherwise the ordinary variants run and the first paragraph opens with a line from `rumorWrappers`. |

Rumor variants stay out of `exact` and `coarse` stories. For a deal, the level of its terms decides whether figures print as coarse words, including the figures inside the terms text.

| `defaults.json` key | Use |
| --- | --- |
| `rumorWrapper` (`true`) | Whether a rumor story without a rumor variant gets a wrapper line |
| `rumorWrappers` | The pool of wrapper lines. One is drawn per story and stays the same on a rerun. |
| `anonymousNames` | Generic phrases for a civilization the receiver has not met, such as "a distant empire". A value from [`nameOf`](triggers/facts.md#access-grade-facts) prints one, varied by story and placeholder, without name styling. |

### Placeholders and facts

Prose and links use `{{name}}` placeholders. A placeholder prints its own unit, so copy writes it alone: `on {{observedTurn}}`, not `on turn {{observedTurn}}`. Require the facts that define the story in the trigger's `when`, including before counting items in a roundup. If a supporting detail is missing, a variant that prints it is ineligible. Articles cite the evidence behind facts and terms they print.

| Placeholder | Value |
| --- | --- |
| `{{city}}`, `{{cityId}}` | City name and ID for a city subject or the city linked to an event |
| `{{subject.name}}`, `{{subject.id}}` | Name and ID of the visible subject |
| `{{turn}}` | The current turn, which is the issue's cutoff |
| `{{observedTurn}}` | The turn of an event or incident, or the common turn of a group whose members all share that date |
| `{{period.from}}`, `{{period.to}}` | Matched rules' shared window, with an exclusive lower bound and inclusive cutoff. Each prints as `turn X`. |
| `{{city.owner.name}}`, `{{city.owner.leader}}` | Identity of a directly referenced subject. A city owner's name and ID also have the aliases `{{owner}}` and `{{ownerId}}`. |
| `{{lost}}`, `{{originCity}}` | Rule-defined values, for example a population drop or one endpoint in the stock trade routes |
| `{{key}}`, `{{count}}` | A single group's key and member count |
| `{{terms.civilization}}`, `{{terms.civilizationAdjective}}`, `{{terms.leader}}` | Receiver's civilization name, English adjective, and leader. For a modded or localized name, use its recorded name or supply the adjective in the catalogue. |
| `{{terms.<name>}}` | A printable [term](triggers/constants.md#terms) defined by the catalogue |

In event stories, `{{city}}` prints the linked city's name when it is known and uses the event's recorded `cityName` otherwise. When neither is available, the newspaper can only use variants that do not need the name.

Pantheon stories use the belief's in-game name. Older recordings that only stored the belief's effects can still print a founding brief.

The Writing Desk lists trigger values and short reference names such as `owner`. With `triggerMatch: "any"`, it suggests only the trigger values shared by every alternative, using their bare names. Combined stories also list their `merge.values.*` placeholders. You can keep a placeholder from the saved copy even if it is absent from the list. The list omits IDs, `subject.*` names and `period.*` names.

Before checking copy, the desk repairs a spelling that matches just one listed name, either through a runtime alias or by ignoring case, punctuation and a trailing `name`. For example, `{{city.name}}` and `{{cityName}}` become `{{city}}` when `city` is the only match. The same step drops stray braces and removes redundant units in phrases such as `{{turnsLeft}} turns` or `turn {{observedTurn}}`. The runtime still accepts longer aliases and IDs for links and overlays.

Identity placeholders follow one reference from a subject. For example, an event can use `{{event.city.name}}`. To print its city's owner, define a trigger value for that fact. World and group subjects have no automatic name or ID. If a reference such as `city.formerOwner` is missing from the Writing Desk's variable list, expose the name as a trigger value to use it there.

For a single group, print `{{key}}`, `{{count}}`, or a [group value](triggers/overview.md#grouping) such as `{{roster}}`. Other values print when every member has the same value. For example, `{{opponent}}` can name a common opponent in a combat roundup. Use `{{example.unit}}` for the first available unit name in a mixed group; a variant condition can read it as `example.unit`. Expressions can also read `group.matches`. If several rules supply the same value, qualify it: `{{triggerValues.conversions.count}}` names the group from the `conversions` rule. Its members are available in `triggerValues.conversions.matches`. Ambiguous bare values leave the variant out.

List name placeholders without braces in `names`, such as `terms.leader`. This lets designs style them as names. A name without a single link destination prints as plain text. The underline marks a link.

The editor matches unit patterns against the placeholder name, ignoring case.

| Name pattern | Unit |
| --- | --- |
| `turn`, `period.from`, `period.to`, or a name ending in `Turn` other than `PerTurn` (such as `observedTurn`) | `turn 42`, capitalized as `Turn 42` at the start of a sentence |
| Ends in `percentage` or contains `happiness` or `weariness` | percent |
| Contains `points`, `turns`, or `distance` | point, turn, or tile, with a plural as needed |

Use `{{count|power|powers}}` to append a noun to a plain count. `{{population}}` and `{{largestPopulation}}` convert city size to a census estimate using Civ V's population formula. Counts tied to a game effect, such as citizens affected by famine, keep their original scale.

### Sharing links

Set `extends` to `city` to inherit the root link from `{{city}}` to `{{cityId}}`. Root entries in `root-templates.json` have an `id` and `links`; they supply links only. An overlay root with the same ID replaces the entire stock root.

A template inherits its root's links, and ordinary, companion, and merge variants inherit the template's links. A supplied list replaces the inherited list; `[]` disables it. An omitted overlay field keeps the stock setting. Use `links: null` to clear a stock list and inherit again, or `extends: null` to clear the root reference.

Each link names a prose placeholder, a display label, and a typed destination. Use a `pedia` target for a single technology, building, wonder, unit, religion, belief, or other concept with its own Civilopedia article. Set `entry` to its printed display name, such as `Mining`, or to a placeholder that supplies it, such as `{{tech}}`. These links open the Civilopedia in Civilization V, which matches the article title exactly and otherwise opens its Game Concepts page. Era names, policies and ideology tenets have no reliable article under their printed name, and an ideology name such as Order can match another article first, so leave those unlinked. Unique buildings and units are indexed with a civilization prefix, so their links currently open Game Concepts.

A variant can print only if the placeholders it uses resolve, including the label of any link whose placeholder appears in the headline, subheadline, byline, or body. A link's destination is optional: when a destination value such as a city ID is missing for a story, the label prints as plain text and the variant still prints.

### Civic vocabulary

Use `{{terms.civic.government}}`, `{{terms.civic.people}}`, `{{terms.civic.leaderTitle}}`, and `{{terms.civic.leaderAddress}}` for the receiver. Use qualified terms such as `{{city.owner.civic.people}}` for a visible player. Ordinary references use the cutoff, dated references use their own date, and an unresolved reference leaves its terms unavailable.

The active ideology takes precedence. Otherwise, choose the highest branch tier, then the largest policy count. Break ties alphabetically; use alphabetical order alone if any count in that tier is missing. See `civic-terms.json` for the stock tiers. An optional `eras` list restricts a profile to those recorded eras.

Terms layer from `defaults` to the winning branch or ideology, then civilization terms and the civilization's overrides for the winner. Add new term slots to `defaults`. Key civilization overrides by recorded name. For example, set `civilizations.Rome.branches.Progress.government` to “senate.” Set an inherited branch, ideology, or civilization entry to `null` to disable it. Civic vocabulary reflects the paper's voice; it does not establish an office or constitution.

### Pages and designs

`pages.json` sets one front page and six sections. A section takes stories whose tags include one of its tags, and the editor tries the sections in this order. A story with several tags goes to the earliest match, so the broad `domestic` and `international` catch-alls come last.

| Order | ID | Label | Tags |
| --- | --- | --- | --- |
| 0 | `front` | The Record | None; takes any story with room for it |
| 1 | `war` | The Front Lines | `military` |
| 2 | `assembly` | The Assembly | `congress` |
| 3 | `economy` | Trade and Livelihood | `economy`, `trade` |
| 4 | `learning` | Faith, Arts and Learning | `religion`, `culture`, `science` |
| 5 | `home` | At Home | `domestic` |
| 6 | `abroad` | Beyond Our Borders | `international` |

| Page | Briefs | Most stories | When it takes a lead |
| --- | --- | --- | --- |
| Front | Exactly 4 | 5 | The first urgent story leads a breaking page. Otherwise the top story leads a full page of five when its importance beats the runner-up by at least 15 points. |
| Section | 2 or 4 | 5 | The same 15-point gap on a page of 3 or more stories. |

Sections print briefs in pairs, so a section holds 2, 3 (a lead and 2 briefs), 4, or 5 (a lead and 4 briefs) stories. A fifth story only prints when the page also has a lead. Importance here is the story's adjusted tier score, before rank bonuses and votes.

After the loop, the editor trims the sections:

1. A section with an odd number of briefs gives up its weakest story, never its lead. Three stories without a lead keep the best two.
2. A section with fewer than 2 stories is dropped. The rest are ranked by the total score of their stories, and the edition keeps the best `defaults.sections` (2) in page order.
3. Stories from dropped sections, and stories trimmed in step 1, move best first to a kept section that takes one of their tags and has room. For example, a lone trade deal tagged `trade` and `international` moves from Trade and Livelihood to Beyond Our Borders.
4. Each kept section is trimmed to pairs again. Two arrivals can complete a pair, so a section of 2 that takes 2 moved stories prints all 4. A single arrival that leaves an odd count stays only when it beats the section's weakest brief.

A check that cannot fill the front with four briefs skips and keeps the reporting period open. A printed article appears on just one page. [Designs](design-selection.md#which-design-runs) determine how it looks.

### Masthead rules

After choosing a design, the editor looks for a title, motto, and section labels. For example, Rome's *Workers' Herald* under Order and its *Free Press* under Freedom can label the same section differently without changing its ID or stories.

| Rule field | Use |
| --- | --- |
| `id`, `title` | Unique rule ID in the folder and printable title |
| `when`, `weight` | Eligibility and relative weight (base 1 by default). Use the string `"false"` to disable a stock rule. |
| `designs` | Optional list of compatible design IDs. Omit to allow every design. |
| `motto`, `pageLabels` | Optional motto and labels keyed by page ID |

Rules in `mastheads/` override by ID. Use [terms](triggers/constants.md#terms) in titles, mottoes, and labels to name places from the current game. For example, `The {{terms.capital}} Courant` follows the receiver's capital. An unprintable title or authored motto rules out that candidate. The draw stays stable for the same campaign, receiver, and design while eligibility and weights stay the same.

- A winning rule supplies its title and any motto. Labels fall back from a printable rule label to the design label, then the page default.
- Without a winning rule, the design tries a printable exact civilization title, then `"*"`, then its base title. Set `civilizationTitles: null` to clear custom titles. An unresolved placeholder in the final title or motto makes the design ineligible; an empty resolved title uses `defaults.publicationTitle`.

The issue saves these choices. Use **Recorded** replay to see rule results and the CLI audit for the winner and evidence. **Mockups** show design fallbacks.

## Developments, selection, and continuity

Selection is one loop. It takes the best remaining story, urgent first, then rank, then ID, and prints it on the front if there is room, otherwise in the first section that takes its tags. It skips a story that shares a series, trigger, or conflict key with a placed story, and a nonurgent story without a positive rank. The loop ends when the candidates run out or every page holds five stories. A development, continuing series (rule and subject), or war or peace incident can support only one story per issue.

| Rank component | Stock calculation |
| --- | --- |
| Importance and template weight | Adjusted tier score plus resolved template weight |
| Series history | 15% of the highest series score. Published importance adds to the series, which decays by a factor of 0.94 per recorded turn. |
| Novelty | +6 when none of the story's series has printed |
| Variety | +8 when the story adds any tag not yet placed in the issue |
| Votes | [Feedback](#votes-and-preferences), capped at ±25 |
| Rule repetition | -15 for each story from a rule already placed in this issue |
| Rule fatigue | -10 for each printed item of the same rule, times 0.94 per turn since its issue |

### Rule penalties

A rule that fills the paper loses value twice. Repetition counts the stories placed earlier in this issue. Fatigue counts every printed item whose rules overlap, faded by `defaults.decayPerTurn` (0.94). A story that was trimmed or dropped never printed, so it adds no fatigue.

| Case | Calculation | Loss |
| --- | --- | --- |
| A third foreign wonder report in the same issue | 2 × 15 | 30 |
| Two reports printed 5 turns ago | 2 × 10 × 0.94^5 | ≈ 14.7 |
| Two reports printed 10 turns ago | 2 × 10 × 0.94^10 | ≈ 10.8 |

### Combining during the loop

After each placement the editor rebuilds combined reports from the placed stories. A combination occupies one slot, at its earliest member's place, scores as its strongest member, and frees the other slots for later passes of the loop. An urgent combination must sit on the front, where it can lead.

If combining leaves the front without its four briefs, the editor turns off the lowest-priority combining template it used and runs the loop again, repeating until the front fills or no combination is left.

### Front subjects and the reserve

The front keeps a mix of subjects. When its first three stories share one subject, the fourth brief goes to a story from another subject. A story that no page takes, but that the front has room for by count, waits in a reserve. After the loop, the editor repairs the front. When the front still shares one subject, it moves the best story of another subject from a section and gives the replaced brief back to that section when its tags fit. It then tops the front up to four briefs from the sections and the reserve. The reserve is what lets the front print from one subject when the whole issue has only one.

Coverage records why a candidate did not print. `outranked` means no page had room or took its tags. `unplaced` means the story was selected but did not appear in the printed edition, for example because its section was dropped or trimmed to pairs. `conflict`, `printed-before`, `not-positive`, and `no-variants` name the other skips.

Publication closes the reporting period and spends [repeat memory](triggers/overview.md#repeats) for printed series, including stories covered by a combination. A skip advances the schedule and keeps the reporting period open. Series scores decay on both outcomes.

The [CLI audit](replay.md#generate-examples-from-the-command-line) shows trigger results, candidate ranks, combined reports, placement, and the final `selectedVariants` and `selectedStyles`. Design, layout, and prose draws use separate seeds.

## Votes and preferences

Each unique article has one current vote: -1, 0, or +1. Replacing or clearing it removes its earlier contribution at the next check. Votes leave past issues intact, and article importance does not multiply them.

| Adjustment | Computation |
| --- | --- |
| Series | Sum the votes of items carrying the series, then multiply by the configured series coefficient (10). These votes do not expire. |
| Tag window | Latest configured number of unique items, including unrated items (50 by default). |
| Tag distinctiveness | `1 + ln((N + 1) / (df + 1))`, where N is the number of items in the window and df is the number carrying that tag. |
| Tag bonus | Sum each carrying item's vote divided by its distinct tag count; multiply by distinctiveness and the tag coefficient (3). |
| Candidate adjustment | Add its series adjustments to the mean bonus for its distinct tags, then cap the total (±25). |

The decision records the votes and adjustments used at the cutoff. [Replay preferences](../reader/replay.md#stop-resume-or-start-fresh) control future checks. The current editor uses authored rules even when LLM editing is requested, recording the fallback.

## Ownership and inputs

Under `vox-agents/src/newspaper/editorial/`, `config/load.ts` loads the catalogue, `check.ts` runs a check, `selection/fill.ts` fills the pages, and `presentation/` renders them. The publication state lives in `contracts/publication.ts` one level up. See [replay storage](replay.md#source-storage-and-api) and [verification commands](triggers/overview.md#verify-changes).
