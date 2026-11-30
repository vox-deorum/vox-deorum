---
name: apply-newspaper-drafts
description: Apply saved Vox Deorum Writing Desk proposals from newspaper-desk-drafts.json to unsettled stock newspaper variants. Export the proposals and delegate one OpenCode editor per template file to edit the JSON using verbatim candidate excerpts.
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

Follow the writing guide. Match each set of drafts to its template and variant in the JSON. Leave a variant alone if its own entry says `"settled": true`. Use the settled articles as examples of voice and style. A variant without that flag is open for editing.

For each open variant, treat the current article as blank when choosing copy. Build the replacement by clipping passages from that variant's drafts, or take one draft whole. Keep the draft wording, with small adjustments where clips meet. Use the event and variant details in the JSON to check that the article fits what happened and when. For example, a story about an adopted resolution should say it passed. Read the result as one article and cut repetition between the headline and lead. If the drafts cannot make a usable article for that event, leave the variant unchanged.

In the drafts, `Byline:` means the subheadline and `Credit:` means the author credit. Edit only the article copy in the assigned JSON. Use native read and edit tools; leave all other files and metadata alone. Do not follow links, run commands, delegate, or touch Git. Briefly report what you updated and any unresolved variants or blockers.
```

## Review the edits

Compare the edited JSON with the pre-run copy. Check which variants changed and confirm the changes are limited to `headline`, `subheadline`, `byline`, and `body` on matching regular variants without `settled: true`. Parse the JSON and validate it with the stock editorial catalogue loader (`loadEditorialConfig`). Use the Writing Desk's `templateVariables` and `variantWarnings` in `vox-agents/src/newspaper/desk/variables.ts` to check placeholders and links.

Keep the worker's edits for manual review. Intervene only for a concrete problem, such as an out-of-scope edit, a broken template, or a clear mismatch with the event. Flag uncertain issues for the reviewer. Added wording or a preference for the old copy is no reason to undo an edit. If a worker edited a scratch JSON for a companion pair, apply the in-scope fields to their original rows after checking that the source still matches the pre-run copy. Never stage changes.

Report the variant count, files changed, unresolved variants, and any failed OpenCode sessions.
