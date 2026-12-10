# Writing Desk

Open **Debug → Writing Desk** from a writable source checkout. Use a configured chat model to draft stock variants, then save approved copy to the catalogue. See the [catalogue and authoring reference](editorial.md) for template fields.

1. **Choose variants.** The list includes ordinary and combined stories. Use search, topic tags, or the All/Unsettled/Settled filter to narrow it. In **Templates**, check **Has unsettled variants** to hide fully settled templates. With **All** selected, the remaining templates still show their settled variants. Unsettled variants are checked by default; **Generate** uses checked variants that match the filters.
2. **Generate.** Pick choices per model and one or more models. Each request groups up to eight checked variants by voice, stance, and genre. The model gets the [writing guide](../writing.md) and each variant's saved catalogue copy as a reference for ideas to avoid. The desk [repairs placeholders](editorial.md#placeholders-and-facts) before checking and saving replies.
3. **Review.** A variant lists its current copy and candidates by model. Click an unsettled row to edit; those working drafts survive editor and variant switches.
4. **Settle.** Settling repairs placeholders in the submitted copy, saves it to the catalogue, and marks it settled. **Unsettle** reopens it. **Settle multiple…** keeps one copy at the original ID and appends the rest with numbered suffixes such as `-1` and `-2`. Ordinary copies go in a companion such as `war-variants.json`; combined copies go beside their source in the base file. Each inherits the original's style, eligibility, weight, and links.
5. **Reset.** Stop a running batch, then **Clear drafts** to remove generated candidates, their saved copies, and edits while keeping current copies.

Generated candidates are saved to `telemetry/newspaper/newspaper-desk-drafts.json` and come back after a restart. Each variant keeps its newest 30. Settling or reopening a variant drops its candidates. Your edits to a row last only for the current visit.

From the repository root, run `npm run newspaper:export-drafts` to review saved candidates in `.tmp/newspaper-drafts/`. Each Markdown report matches a template source, such as `espionage.md` for `espionage.json`. Under each variant, a candidate starts with its headline and shows any subheadline as `Byline:`, any author credit as `Credit:`, and any warnings after the body. Pass a different output folder after `--`. The export leaves the saved JSON unchanged.

The model field lists configured chat models; **More models…** adds a model from a saved provider connection for this visit. Choices default to 3 and cap at 30. **Edit style** corrects voice, stance, and genre and clears that variant's drafts for the old style; the article and its settled state stay. The writer sees each drafted template's settled variants and up to six from others with shared tags or style. Merge variants and `mode: llmOnly` templates are outside the desk.

In **Telemetry**, select an `agent.newspaper-writer` trace in the `newspaper-desk` database to read each call's prompt and reply. Search by variant or model; **Refresh** and **Load older traces** reach more. Replies are kept in `newspaper/newspaper-desk-player-0.db`. The desk shows provider token totals, and Telemetry splits visible output and reasoning.

The UI starts at `WritingDeskView.vue`. The catalogue and writer brief live in `vox-agents/src/newspaper/desk/`, and the prompt is `vox-agents/prompts/newspaper-writer.md`.
