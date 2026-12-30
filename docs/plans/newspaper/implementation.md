# Newspaper implementation roadmap

This page lists the newspaper work that remains. The [newspaper developer guide](../../developers/vox-agents/newspaper/editorial/overview.md) covers what is built, and the [specification](spec.md) describes the behavior still to build.

## Remaining work

| Work | What is left |
| --- | --- |
| [Plan 1: renderer checks](reader/01-renderer.md) | Broader in-game renderer checks, and measuring the installer size against the budget of 30 MiB of added installed production files (dependencies and bundled assets included). Report any overrun with its cause. |
| [Plan 3: archive filters](reader/03-heuristic-editor.md) | Filter past issues in the browser reader. |
| [Plan 4c: variant checks](editorial/04c-variant-drafting.md) | Two automatic checks on drafted variants, and a neutral report in every voice for each template. |
| [Plan 7: LLM editors](editorial/07-llm-editors.md) | Constrained model editing with fallback, and a comparison with the authored editor. Verify it offline before enabling it in live play. |
| [Live acceptance](#live-acceptance) | Game checks of live publication and delivery. |

## Live acceptance

These checks have no recorded run.

1. The owner runs an all-AI game and watches as a pure observer. Checks publish for several civilizations, **Newspaper** in the menu opens the newest unread issue, the picker switches papers, closing an issue shows the list, and an earlier-report link opens the earlier issue.
2. From a human seat without a strategist, check the new-issue notification, the [foreign paper rules](../../developers/vox-agents/newspaper/editorial/live.md#newspaper-publication-tools), roster access ([covert presence and roster points](../../developers/vox-agents/newspaper/editorial/triggers/facts.md#covert-presence-and-roster-points)) and front reports ([tactical observations](../../developers/vox-agents/newspaper/editorial/triggers/facts.md#tactical-observations)).

The human-seat checks happen whenever a human game is next played. They do not block acceptance.

## Deferred work

- Archives that match each save's own timeline
- Saved votes and settings in live play
- A VD Newspaper page
- Graphs
- Special editions published between regular checks

## Design rules for remaining work

- The renderer consumes a completed issue. It never selects stories, changes series importance, or asks an LLM to rewrite an archived article.
- Use the installed Edge or Chrome. Never download a browser automatically.
- Shared contracts stay browser-safe: no Node, DOM, renderer runtime, absolute paths or live game objects.

## Keeping plans current

After implementing a work unit, fold its verified behavior, ownership, commands, and measured constraints into the relevant developer or player documentation. Rewrite the affected sections as a coherent reference, then remove executed instructions from the stage plan and link to that reference. Keep this roadmap accurate in the same change. Stage plans should contain only remaining work and acceptance gates. Keep unverified manual checks explicitly pending, and distinguish implementation completion from acceptance. Do not retain an execution log or revision history unless requested.
