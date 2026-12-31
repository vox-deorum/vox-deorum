# Writing Desk

Open **Debug → Writing Desk** from a writable source checkout to draft, review, and save **stock variants**, the versions of a story in the [newspaper catalogue](editorial.md#catalogue-and-eligibility).

1. **Select.** The list includes ordinary variants and [combined stories](editorial.md#combining-stories), including templates with only combined copy. It leaves out `llmOnly` templates and templates with neither ordinary variants nor a merge.
   Search, topic tags, and **All / Unsettled / Settled** narrow the rows. Unsettled rows start checked. In **Templates**, **Has unsettled variants** hides fully settled templates; it affects only the list, and a template it keeps can still show settled rows.
2. **Generate.** Pick one or more configured chat models and click **Generate**. The batch takes checked, unsettled rows that match search, topics, and status.
   **Choices per model** defaults to 3 per variant. Enter a whole number from 1 to 30. If the count is empty or invalid, the desk shows the range and disables **Generate** until you correct it. Each request covers up to eight variants with the same [voice, stance, and genre](editorial.md#variant-styles). The writer gets the [writing rules](../writing.md) and the saved copy to help it find a fresh angle.
   Each request also includes all settled variants from the templates being drafted, plus up to six settled examples from other templates that share a topic or style tag.
3. **Settle.** Open a variant to compare **Current** copy with candidates grouped by model. Click a row to edit it while the variant is unsettled. The desk [repairs placeholders](editorial.md#placeholders-and-facts) in drafts and when saving copy.
   Use the row's checkmark to save the copy and mark it reviewed. Use **Unsettle** to reopen it. The newspaper uses its [normal eligibility rules](editorial.md#authoring-choices) to decide what can print. If the variant changed on disk and the save is refused, reload it and try again.
   With **Settle multiple…**, approve at least two copies and choose **Keep ID** for the primary. It stays in its original file. New ordinary siblings go in a companion file; combined siblings stay in the original merge pool. Siblings inherit style, eligibility, weight, and links, and get numbered suffixes that skip IDs already in use.
4. **Clear.** Stop any running batch, then use **Clear drafts** and confirm with **Clear all drafts**. This removes generated candidates and edits to them, including rows hidden by filters. Current copy and your local edits to it stay.

For example, search for `war-on-three-fronts-account` and reopen `war-on-three-fronts-report` and `war-on-three-fronts-merged-press-notice`. Check just those two variants, generate drafts with one model, then review and use **Settle multiple…** on each to save two copies.
Both primaries stay in `war.json`. The ordinary sibling goes to `war-variants.json`; the combined sibling stays in the `war.json` merge pool and gets `-2` when `-1` is already used.

## Draft storage and export

Generated candidates return after a restart from `telemetry/newspaper/newspaper-desk-drafts.json`. The desk keeps the newest 30 per variant. Settling or reopening a variant drops its candidates. Unsaved row edits survive switching rows or variants and last only for the current visit.

Export one Markdown report per template source with saved candidates, such as `espionage.md` for `espionage.json`. Each report shows headlines, any subheadline as `Byline:`, any author credit as `Credit:`, and warnings after the body. The saved JSON stays unchanged. Run this from the repository root to write to `temp/newspaper-drafts/`, or pass another output folder after `--`:

```sh
npm run newspaper:export-drafts
```

## Troubleshoot drafts

The model list has the names from your settings, the models of connected services, and **Set up** entries that connect another service. A model added this way stays in the list for this visit. If the copy is being drafted in the wrong [style](editorial.md#variant-styles), use **Edit style**. Saving a style change clears that variant's generated drafts and leaves its copy and review mark in place.

To inspect a model call, open the `newspaper-desk` database (`telemetry/newspaper/newspaper-desk-player-0.db`) in [Telemetry](../../ui.md#views). Search by variant or model and open the `agent.newspaper-writer` trace for the prompt and reply.
The desk shows the provider's input and output token totals for the batch. Telemetry lists visible output and reasoning tokens separately when available.

For the implementation, start with the [Writing Desk view](../../../../../vox-agents/ui/src/views/WritingDeskView.vue), [catalogue and writer code](../../../../../vox-agents/src/newspaper/desk/), or [writer prompt](../../../../../vox-agents/prompts/newspaper-writer.md).
