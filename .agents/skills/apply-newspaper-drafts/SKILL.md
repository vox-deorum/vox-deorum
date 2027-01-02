---
name: apply-newspaper-drafts
description: Apply saved Vox Deorum Writing Desk proposals from newspaper-desk-drafts.json to unsettled regular and merged stock newspaper variants using verbatim candidate excerpts.
---

# Apply newspaper drafts

1. From the repository root, run `npm run newspaper:export-drafts -- .tmp/newspaper-drafts-<unique-run-id>`. Use a fresh ID because the exporter leaves stale files in place, and use `npm.cmd` on Windows if needed. Stop if the export fails or produces no drafts. The exporter reads `vox-agents/telemetry/newspaper/newspaper-desk-drafts.json`.
2. Pair each exported `<stem>.md` with `vox-agents/newspaper/templates/<stem>.json`. The third input is `docs/developers/vox-agents/newspaper/writing.md`. Save a pre-run copy of each assigned JSON for review, including any local edits. If a `<stem>-variants.json` companion exists, give the worker one editable scratch JSON with the companion variants appended to their matching base templates. Record where each row came from so verified edits can go back to the right source. Report missing or ambiguous pairs.
3. Load `delegate-opencode` and use its launcher with an explicit configured model ID. Start one independent OpenCode session per pair in parallel, one writer per JSON file. Send the prompt below as written, replacing the three path placeholders with absolute paths. For a pilot, run only the requested pair and review its diff before launching more workers. Capture each response separately and account for failed jobs by filename.

## OpenCode prompt

```text
Edit the Vox Deorum newspaper articles in this JSON. Read only these three files:

- Writing guide: <writing-guide>
- Drafts: <draft-markdown>
- JSON to edit: <template-json>

Follow the writing guide. Match each draft by template ID and variant ID. Look in both `variants` and `merge.variants`, including templates with no regular variants. Leave a variant alone if its own entry says `"settled": true`. Use the settled articles as examples of voice and style. A variant without that flag is open for editing.

For merged stories, read the merge conditions and values. Check how each placeholder reads in the sentence. For example, `{{merge.values.peace}}` can supply complete sentences with their own punctuation. A vote on our proposal can fail even when the first measure in a roundup passes.

For each open variant, treat the current article as blank. Paste a whole candidate or assemble the article from exact excerpts of the matching candidates. Copy every word, punctuation mark, capital letter, and placeholder exactly. You may choose, omit, or reorder excerpts and join them with spaces or paragraph breaks. Every piece of headline, subheadline, credit, or body must come from the corresponding part of a candidate for this variant. Do not add words, rewrite transitions, or reuse the current text. If exact excerpts cannot make a coherent article that fits the event and its timing, leave the variant unchanged.

In the drafts, `Byline:` means the subheadline and `Credit:` means the author credit. You may set `"settled": true` on a variant you rewrote when you are confident the facts, timing, placeholders and style fit the story. Leave uncertain edits unsettled and report what needs review.

Edit only the article copy and that flag in the assigned JSON. Use native read and edit tools. Do not follow links, run commands, delegate, or touch Git. Briefly report how many variants you updated and settled, and list unresolved variants or blockers.
```

## Review the edits

Compare the edited JSON with the pre-run copy. Account for every exported draft in `variants` or `merge.variants`. Allow changes to `headline`, `subheadline`, `byline`, and `body` on matching unsettled rows in their original pools. Allow `settled` to change to `true` only on those rows whose copy changed. Verify that every changed article uses exact excerpts from its candidates. Ask the worker to repair any deviations. If a worker edited a scratch JSON for a companion pair, transfer the verified fields to their original rows after checking the sources against the pre-run copies. Parse the JSON and validate it with `loadEditorialConfig`.

When the user explicitly requests staging, wait for all editors to finish and stage only their verified template changes. Use that index as the baseline for factual review. Use the Writing Desk's `templateVariables` and `variantWarnings` to investigate broken placeholders or links. Fix only severe factual errors, such as getting the event, actor, or outcome wrong. Prefer exact candidate wording and keep each fix as close to the selected wording as possible. Leave your corrections unstaged. Leave style decisions and uncertain issues for the user.

Report updated and newly settled counts for regular and merged variants, files changed, unresolved variants, any failed OpenCode sessions, and any corrections made after staging.
