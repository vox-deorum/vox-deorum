---
name: add-newspaper-variants
description: Add placeholder writing variants to thin stock Vox Deorum newspaper pools. Export variant briefs, plan a new voice, stance and genre combination for every missing variant, and delegate one OpenCode writer per template file to append plain factual copy.
---

# Add newspaper variants

Each new variant carries a new style combination and plain factual copy. The copy prints in game immediately. Real prose comes later through the Writing Desk and `apply-newspaper-drafts`. The Writing Desk cannot edit merge variants, so merge placeholders need hand editing later.

1. From the repository root, pick a floor (default 5) and a fresh run directory. Run `npm run newspaper:audit-variants -- --min-variants <floor>` and `npm run newspaper:export-variant-briefs -- .tmp/newspaper-variant-briefs-<unique-run-id> --min-variants <floor>`. Use `npm.cmd` on Windows if needed. Keep the audit output for the final report. Stop if the export fails or lists no pools.
2. Fill the "Planned variants" table of every pool in every brief, one row per missing variant. Follow the tag policy below. Variant IDs follow `<template stem>-<voice>-<genre>`, with the stance added when two rows would collide, and must be unique across both pools of the template. When every existing variant of a pool has a `when`, name in the last column the sibling whose `when` the new variant copies, and spread the rows across the siblings.
3. Save a pre-run copy of every assigned `vox-agents/newspaper/templates/<stem>.json` in the run directory, including any local edits.
4. Load `delegate-opencode` and use its launcher. Start one independent OpenCode session per brief in parallel, one writer per JSON file. Send the prompt below as written, replacing the three path placeholders with absolute paths. Capture each response separately and account for failed jobs by filename.

## Tag policy

- No voice, stance and genre combination repeats inside a pool, and no new row uses `general`, `neutral` and `report` together.
- A tag must fit the story first, and the three tags must fit each other. Read the guidance in `style-tags.md` and picture the finished piece before accepting a row. Rarity only breaks ties among combinations that make sense, and an uneven tag balance is acceptable.
- Voice and genre: a voice only carries the genres its medium would print or say.

  | Voice | Genres that fit |
  | --- | --- |
  | `press`, `gazette` | report, analysis, editorial, letter, ledger, notice, obituary, anecdote |
  | `chronicle` | report, analysis, ledger, obituary |
  | `crier` | report, notice, proverb, obituary |
  | `spoken` | report, anecdote, proverb, joke, obituary |
  | `pamphlet` | report, editorial, notice, letter, joke, proverb |
  | `tabloid` | report, anecdote, joke, editorial, letter, obituary, notice |
  | `broadcast` | report, analysis, notice, anecdote, obituary |
  | `feed` | report, notice, joke, editorial, anecdote |
  | `rumor` | report, anecdote |

- Voice and era: keep `spoken`, `crier` and `chronicle` away from stories that can only happen late, such as espionage, the World Congress, ideologies, aircraft and nuclear weapons. Keep them away from the `industrialist` stance too.
- Stance: pick a stance with something to say about the topic. `devout` and `pluralist` belong to faith and policy stories, `artistic` to wonders, great works and celebrations, `industrialist` and `rationalist` to production, trade and science, `environmentalist` to land use, settlement and destruction, `hawkish` and `conciliatory` to war and foreign affairs, and `local` to city stories. `ambitious` does not suit losses.
- `ledger` needs figures or terms that the pool's placeholders supply.
- `rumor` is for news about other civilizations that we may know only by hearsay, such as the `foreign-` city stories and deals between two other civilizations. Our own news is never told as rumor, so no story we are a party to takes it: our deals, wars, fronts, units, spies, diplomats and city-state dealings. Check the trigger summary in the brief when unsure. Use at most one per pool.
- `obituary` suits stories about something that ended. `joke` does not suit deaths, sieges or lost cities.

## OpenCode prompt

```text
Add placeholder variants to the Vox Deorum newspaper templates in one JSON file. Read only these three files:

- Writing guide: <writing-guide>
- Brief: <brief-markdown>
- JSON to edit: <template-json>

Each `##` section of the brief names a template and a pool. Its "Planned variants" table lists the variants to add. For every row, append one new object to the end of that template's `variants` array, or to its `merge.variants` array when the section says so. Add exactly the planned rows and change nothing else in the file. Keep the existing indentation and formatting.

A new variant has these fields in this order: `id`, `voice`, `stance`, `genre`, `when` (only when the row names a sibling in the last column, copied exactly from that sibling), `headline`, and `body` with one string. Copy `id`, `voice`, `stance` and `genre` from the row. Do not add `settled`, `weight`, `subheadline`, `byline` or `links`.

The copy is a plain factual placeholder. Write a short subject-verb headline and one body paragraph that states the facts of the event in plain sentences. Do not imitate the voice, stance or genre. Use placeholders exactly as typed in the brief or in the existing variants of the same pool. Prefer the placeholders that the pool's existing variants without a `when` already use, and add reliable placeholders from the brief when they state another fact. Leave out a possibly empty placeholder unless the existing variants of the pool use it. Print every placeholder listed under "Links to keep". In a merge pool, state the merge values. Reuse the same headline and body for every planned variant of one pool. Where rows copy a `when` from different siblings, base each row's facts on its own sibling.

Use native file search, read, and edit tools within the assigned paths. Only plain read-only git diff is allowed through the shell, with the repository as workdir and Git Bash syntax on Windows. Do not run scripts, interpreters, builds, tests, linters, package managers, or other commands. Do not stage, commit, reset, or modify Git state. Preserve unrelated edits. If a shell command is rejected, do not retry variants; use the built-in tools or report it. Report blockers and uncertainty instead of attempting workarounds. Return affected paths and unresolved items. Do not ask questions.
```

## Review the edits

Compare each edited JSON with its pre-run copy. Confirm that every existing variant is unchanged and that the only additions are the planned variants, with the planned IDs and tags, in the planned pools. Rerun the audit at the same floor and expect no thin pools; the audit also validates the catalogue through `loadEditorialConfig`. Check the new ordinary variants with the Writing Desk's `templateVariables` and `variantWarnings`, and accept no `unknown-variable` or `dropped-link` warning. Run the newspaper mock tests from the repo root with `npm run test:mock -w vox-agents -- tests/mock/newspaper`. Ask the worker of a file to repair its deviations, or rerun it with a brief trimmed to the rows still missing.

Report the variants added per file, the remaining thin pools, any failed OpenCode sessions, and the tag shares before and after. Stage nothing unless the user explicitly asks.
