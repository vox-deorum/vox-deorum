# Plan 7: LLM editors and offline comparison

**Status: draft.** The behavior to build is in the [LLM editor specification](../spec.md#3-llm-editor). It builds on the [variant styles](../../../developers/vox-agents/newspaper/editorial/editorial.md#variant-styles), story ideas from the [Archivist](../../../developers/vox-agents/agents/oracle-and-archivist/archivist.md), and the [variant checks](04c-variant-drafting.md). Verify LLM editing offline before enabling it in [live publication](../../../developers/vox-agents/newspaper/editorial/live.md).

## Goal and success criteria

Add an optional LLM editorial mode that shares the authored editor's evidence, language styles, series, and publication rules. Compare the two from the same starting state and show where model editing improves a real issue, such as combining several related research developments into a concise roundup. A failed model call still yields the authored result for the same check, and switching modes preserves the reader's archive, votes, and series history.

## Current state

Paths are relative to `vox-agents/src/newspaper/` unless they name `mcp-server/`.

- `editorial/check.ts` prepares a check and selects authored stories. When `llmEnabled` is set, the decision records a `fallbackReason`.
- Templates accept `mode: 'llmOnly'`, and the authored editor skips them.
- `contracts/publication.ts` allows only `heuristic` as the recorded editor.
- `replay/session.ts` orchestrates replay. `replay/store.ts` validates checkpoints, and `mcp-server/src/newspaper/archive/replay-store.ts` commits them.
- Vox Agents has provider and prompt conventions in `src/agents/models/` and `prompts/`. Check that the chosen evaluation path works from standalone replay before building on it.

## Ordered work

1. **Prepare the editor input and proposals.** Use `editorial/check.ts` to share projected developments, eligible candidates, prior installments, feedback, and presentation choices with a constrained adapter in `editorial/llm.ts`. In LLM mode, include eligible `llmOnly` templates and keep the authored editor's filter. Pass only the relevant evidence and any owner guidance for the voice, stance and genre tags. Use a bounded history and context budget and the existing Mustache prompt convention. Apply provider selection, cancellation, and token accounting through the existing evaluation path. The model receives prepared data and returns proposals only. Define the proposal schema in `editorial/proposal.ts`: candidate selections, merges, prose, and optional ad hoc angles with typed subjects and supporting references. Require one registered voice, stance and genre tag on every proposed article.
2. **Validate before publishing.** Check proposed subjects, evidence IDs, reported quantities, page and layout eligibility, the three tags, reading length, and canonical series and item identity. Existing candidates keep their computed importance, mergers use the existing maximum rule, and ad hoc importance cannot exceed the allowed range or the highest supporting trigger. Require ad hoc proposals to use observable evidence and recognized subject and angle identities. Produce the final issue through the shared presentation path. Apply the [fallback rules](../spec.md#3-llm-editor). Extend the decision schema in `contracts/publication.ts` to record the requested and accepted editor and any fallback. Commit one accepted result or skip, and cancel obsolete checks before committing.
3. **Add reproducible comparisons.** Extend replay with an evaluation runner (`replay/evaluation.ts`), versioned records, and server entry points using the existing routes and store. Record a few recording segments from different eras as the comparison set. Fork the same evidence sequence and initial state into isolated authored and LLM runs. Apply one scripted set of votes to both through the replay feedback path at fixed cutoffs, matching articles by subject and series or canonical identity, and record unmatched votes as differences. Capture inputs, model and configuration, proposals, accepted output, fallbacks, token usage, and latency. Run a separate mode-switch scenario on one archive to check continuity.
4. **Read and assess the results.** Review both sets of issues for useful selection, merging, brevity, continuity, voice, and supported claims, using the [evaluation questions](../spec.md#7-evaluating-the-llm-editor). A valid reference gives traceability, and the reviewer still needs to check that it supports the claim. Document important differences, failures, and cost in the [evaluation guide](../../../developers/vox-agents/newspaper/editorial/evaluation.md).

## Verification

Use a controlled adapter to exercise valid proposals, a missing or unregistered tag, unknown subjects, unavailable evidence, inflated quantities or importance, duplicate series, malformed output, provider failure, and cancellation. Verify item and whole-check fallback, including omission of a model-only item with no authored fallback. Verify that the disabled setting makes no model calls, and that switching modes continues the same series, votes, and prior articles. Include an ad hoc angle that a matching authored template can continue. Use a real configured provider for the reading comparison and record cost and latency separately. Run focused editorial, replay, and contract tests, then `npm run build:all` and `npm run test:all`.
