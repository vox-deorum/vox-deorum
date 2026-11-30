---
name: apply-newspaper-drafts
description: Apply saved Vox Deorum Writing Desk proposals from newspaper-desk-drafts.json to unsettled stock newspaper variants. Export the proposals, delegate one OpenCode editor per template file, and build the final copy from verbatim candidate excerpts.
---

# Apply newspaper drafts

1. From the Vox Deorum repository root, run `npm run newspaper:export-drafts -- .tmp/newspaper-drafts-<unique-run-id>`. Replace the placeholder with a fresh ID; the exporter does not remove stale Markdown. On Windows use `npm.cmd` if needed. Stop on export failure or report that there are no saved drafts if no Markdown was produced. The exporter reads `vox-agents/telemetry/newspaper/newspaper-desk-drafts.json`.
2. Pair each exported `<stem>.md` with `vox-agents/newspaper/templates/<stem>.json`. The third input is `docs/developers/vox-agents/newspaper/writing.md`. If a `<stem>-variants.json` companion exists, the parent can make one scratch JSON view by appending companion variants to the matching base template's `variants` array, keyed by template ID. Give the worker that one view in place of the base JSON and retain the actual source paths for edits. Flag missing or ambiguous pairs instead of guessing.
3. Load the local `delegate-opencode` skill and use its launcher. Pass an explicit configured model ID, following any model choice the user gave. Start one independent OpenCode session per Markdown/JSON pair in parallel, using concurrent batches if needed. Give each worker the following brief with the three absolute paths filled in. Capture each response separately so large batches do not truncate one another. Wait for all results and account for failed jobs by filename.

## OpenCode worker brief

Read exactly these three files using native read tools: `<writing-guide>`, `<draft-markdown>`, and `<template-json>`. Follow the writing guide from that file. Do not follow its links, read or search other files, run commands, edit files, change Git state, or ask questions. Report blockers instead of attempting workarounds.

Match each proposal by both the `## templateId` and the `### variantId` headings. Only propose copy for existing, regular variants with candidates and no `settled: true`. Use settled copy in the assigned JSON as examples of voice, stance, genre, and quality. Leave it untouched and never use it as a source of excerpts. Skip missing IDs and variants without usable copy, and give a short reason for each unresolved item.

Assemble one coherent version per eligible variant. Use exact, contiguous excerpts from the candidate articles under that same pair of IDs. Each article starts with a `####` headline; number them from 1 in the order shown. In the export, `Byline:` holds the subheadline and `Credit:` holds the actual byline. Mix and match fields, sentences, or clauses as useful. Keep an intact candidate when it reads best. Prefer the clearest headline, event lead, useful detail, and specific ending that fit the existing variant's style and conditions. Do not paraphrase, invent words or connective phrases, or fix a placeholder by rewriting it. At joins, adjust only whitespace and punctuation outside placeholders. Read the assembled copy as a whole. Heed candidate warnings, keep placeholders intact, and avoid claims or placeholders that the target cannot support. If a clean assembly is impossible, leave the variant unchanged.

Return one clip recipe per proposal in your response. Give the template and variant IDs, then list the exact clips in order for the headline and each body paragraph. Label each clip with its candidate number and source field or body paragraph number, and specify any join punctuation. Use the same format when replacing an optional subheadline or byline; otherwise say whether to keep or remove it. For example, take the headline from Candidate 2 and join the lead from Candidate 1 with the closing sentence from Candidate 3. Report a count of settled skips and list unresolved IDs with reasons.

## Verify and apply

The parent checks coverage against the exported variant IDs and assembles copy from the verified clips and joins. Reject any added prose or placeholder changes, and check that the chosen facts and placeholders fit the target's conditions and preserve its links. Use the Writing Desk's `templateVariables` and `variantWarnings` checks in `vox-agents/src/newspaper/desk/variables.ts` to validate the assembled copy. If the verified copy does not improve the current version, keep what is there.

Recheck each target against the current source before writing. Edit only the reviewed copy fields in the actual JSON source, preserving all other fields, formatting, and unrelated edits. Leave the `settled` flag as it is unless the user explicitly asks to mark the changes settled. Keep the saved draft store and exports untouched. Parse the changed JSON, validate it with the stock editorial catalogue loader (`loadEditorialConfig`), and review the diff to confirm that settled rows and template metadata stayed intact. Never stage changes.

Report the number of variants updated, the files changed, and any unresolved variants or failed jobs. Report that OpenCode handled the editorial passes.
