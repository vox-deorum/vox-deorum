# Newspaper research

Research supporting [the feature specification](../spec.md), checked against the repository and local recordings on 13 November 2026. The findings are split into three parts. Each distinguishes existing behavior, proposed newspaper behavior, and questions that need a prototype. The [implementation roadmap](../implementation.md) defines the proposed build order and rendering stack.

| Part | Main finding |
| --- | --- |
| [UI and runtime images](../reader/research-ui.md) | The existing Lua/XML UI can support articles, archives, votes, and simple charts. A live DX11 experiment confirmed loading newly generated DDS files by absolute path, including files outside the mod folder. |
| [MCP stored data and recorded games](../editorial/research-data.md) | Local stores already contain long histories suitable for offline evaluation. They hold change records and some live-query snapshots, with gaps in lifecycle, observation timing, and structured identifiers. |
| [Visibility and foreign reporting](../editorial/research-visibility.md) | Stored visibility and live tool filtering provide useful precedents. The spec's trade and graded espionage reporting require an explicit newspaper policy and additional provenance. |

The strongest starting material is domestic city comparisons, the receiving civilization's trade relationships, and cultural or diplomatic developments among civilizations it has met. A sampled French campaign contains a useful trade series: Morocco's share of France's positive outgoing-route gold rises from about 70% at turn 225 to 83% at turn 250, then falls to 49% at turn 275. This is a share of route income, with the calculation and limitations explained in the data research.

The implementation starts with a fixture-based shared-renderer proof in the browser and game, then settles the reporting cutoff and permitted evidence before choosing triggers. Offline replay needs to preserve articles, series, votes, preferences, and each issue's chosen presentation. The [offline evaluation checklist](../editorial/research-data.md) identifies the remaining demonstrations, including a series returning after fading, a merged installment, continuity across editor modes, and generation failure. Live scheduling, MCP storage, and completion of the in-game reader follow that evaluation.

The [runtime texture experiment](../../../developers/vox-agents/newspaper/reader/runtime-texture-experiment.md) verifies local DDS loading during play. Live publication, checkpoint restoration, and foreign reporting still require implementation and in-game validation.
