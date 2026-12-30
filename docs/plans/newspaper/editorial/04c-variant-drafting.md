# Plan 4c: variant checks

The [Writing Desk](../../../developers/vox-agents/newspaper/editorial/writing-desk.md) drafts, reviews and saves variants, and the [audit and brief commands](../../../developers/vox-agents/newspaper/editorial/editorial.md#audit-and-fill-stock-variant-pools) find thin pools. This plan covers what remains.

## Remaining work

| Item | Behavior |
| --- | --- |
| Unsupported claims | A model other than the writer compares a draft with the facts the template establishes, and flags invented specifics such as a named attacker or a number that is not a placeholder. |
| Near-duplicates | Embed the drafts for one template and drop those that are too similar. The desk currently flags only repeated text. |
| Voice coverage | Every template has a neutral report in every voice in `vox-agents/newspaper/styles/voice.json`. |

The owner chooses the checker model. Test each check with controlled drafts, then have the owner review a sample of the new variants for each voice. [Replay](../../../developers/vox-agents/newspaper/editorial/replay.md#audit-variant-and-style-distributions) shows which of them can print.
