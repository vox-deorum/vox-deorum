# Context records: a core prompt plus files

This implementation plan gives Vox Deorum agents durable game reports and editable system prompts. The detailed work is split into four stages below. Each stage owns its design, work items, verification, and completion criteria.

## Goals

- Render game-state sections through one **section registry**, so prompts and records share section keys, titles, and descriptions.
- Move system prompt prose into Mustache-templated Markdown under `vox-agents/prompts/`. Support validated prompt-folder overrides at seat, session, and root level.
- Preserve default system text and inline messages byte for byte when `files` and custom `prompts` are disabled, with the same MCP calls and no workspace-store writes.
- With `files`, archive every processed turn, including paced skips, and generated briefings. Expose reports through read-only `/workspace/records` and a once-per-game listing reference through `/workspace/reference`.
- Give the simple strategist a smaller core prompt and access to detailed reports through bash. The diplomat, spokesperson, and negotiator keep their inline content and gain records directions. Runs without bash, including every briefer and the diplomatic analyst, stay inline.
- Give file-mode strategists their current and last completed decision turns and per-turn event files, with categories reused from the briefer filter. They choose when and how to read events at every pacing cadence. Inline event input keeps merged windows and gradual importance filtering.
- Preserve records and notes across reloads and strategist changes, and let oracle replay read the files its source run saw without changing stored files.

## Overall approach

A **workspace store** keeps versioned files in one SQLite database per game and player, independent of the chosen strategist. Bash reads and writes it through a small subclass of just-bash's `InMemoryFs` that loads files lazily and records what each command changed. Shared folders and scratch space stay plain folders on disk. The game reference is committed into each seat store before the first turn and mounted read-only. A materialize command and a telemetry page download export a stored version for reading outside the game.

Each seat starts a timeline when its player is created and again after a backward or repeated real turn notification. Turn intake handles the human's proactive startup decision separately and retains the earliest reload turn even while the strategist is busy. The next accepted turn starts the timeline from that cut. Starting a timeline cancels the seat's running chats, resets its cached state and pacing, and rewinds its records and notes together to before that turn. Cancelled refreshes cannot publish into the reset cache. Shared folders and the reference never rewind. Discarded timelines remain in the store's history for analysis. The oracle replays only the last attempt at each turn, so turns lost to a reload are never replayed (see `docs/developers/vox-agents/agents/oracle-and-archivist/oracle.md`).

Each agent run records its files setting and prompt folder, then captures the seat store's head commit immediately before its first model step, after preparation. Every store starts with an empty initial commit, so early chats can pin a version before any records exist. Oracle uses recorded system text and that pinned commit, with disposable writes isolated per replay execution. Reference setup failures stop the session. Record, briefing, and rewind failures propagate to the affected turn or requesting run, and a failed rewind is retried on the next turn.

## Conventions

- Source paths in the stage files are relative to `vox-agents/src/` unless they start with `vox-agents/`, `mcp-server/`, or `docs/`.
- Tests use Vitest with existing mock contexts and temporary telemetry directories.
- Each stage updates the documentation for its behavior and runs its focused checks.

## Work stages

Implement in order. Keep prompts inline through Stage 2 so agents retain their reports until records are ready.

| Stage | Coherent batch | Completion gate |
| --- | --- | --- |
| [1. System prompt files](context-records/01-system-prompts.md) | Capture compatibility fixtures; move prose to templates; add overrides and validation. | Default output is unchanged and invalid templates stop setup. |
| [2. Sections, records, and reloads](context-records/02-records.md) | Add the section registry; store seat files with history; write records, catalog, briefings, and the game reference; rewind on reload. | Inline prompts are unchanged, every processed turn is recorded before pacing or decisions, and bash commits its writes. |
| [3. File mode and telemetry](context-records/03-file-mode.md) | Resolve run tools before prompt preparation; add records directions, last-decision context, and the simple strategist's core prompt; let file-mode strategists choose event reads; capture each run's first-step commit. | Bash-capable agents can read records; file-mode strategists choose reads at every cadence; inline event windows and filtering stay unchanged. |
| [4. Oracle workspaces](context-records/04-oracle-replay.md) | Restore pinned seat files and per-execution writes using recorded metadata. | Concurrent replays stay isolated and leave stores unchanged. |

## Acceptance

Use the checks in each stage as the acceptance checklist. Confirm all default prompts passed the temporary golden tests, then delete the local copies. They are gitignored and never committed. Keep the behavior and contract tests.

Run the existing caching, step-budget, envoy, analyst, negotiator, pacing, and oracle suites, then `npm run build:all` and `npm run test:all` from the repository root.

Manual checks:

1. Run several turns with a file-enabled simple strategist. Check the core prompt, bash reads, records, reference, catalog, and note commits.
2. Kill the game process mid-run and let crash recovery reload an earlier autosave. Once the strategist begins the reloaded turn, it decides on fresh state, open chats are cancelled, and the discarded records and notes disappear from the seat's view and remain in history. The oracle skips the discarded turns.
3. Replay a recorded decision and confirm its pinned files and mounts.
4. Materialize a seat store from the command line and download it from the telemetry page, then check the notes.
5. Start a seat with a custom strategist prompt and confirm the recorded system text and `context.prompts`.
6. Restart the same game with a different strategist for that seat and confirm it opens the same store and reads the earlier strategist's notes.
7. Check a files-disabled seat for unchanged prompts and an untouched store.
8. Decide on turn 0, skip turns 1-4 through pacing, and decide on turn 5 in file mode. Confirm the strategist knows its last completed decision was turn 0 and can choose among `turn-0/events-all.md`, `turn-0/events-economic.md`, the other categories, and later turn folders. Compare an every-turn run for the same access rules; confirm inline consumers still merge events and filter on overflow.

Finally, confirm the documentation describes the final behavior:

| File | Covers |
| --- | --- |
| `docs/developers/vox-agents/framework/prompt-files.md` | Section registry, prompt files, Mustache usage, template names, lookup order |
| `docs/developers/vox-agents/framework/prompts.md` | File mode: core prompts, records directions, last-decision context, per-turn event categories, strategist-chosen reads, inline event filtering |
| `docs/developers/vox-agents/workspace/store.md` | Workspace store, bash view, records, game reference, catalog, reload rewinds |
| `docs/developers/vox-agents/agents/oracle-and-archivist/oracle.md` | File telemetry, pinned replay workspaces, last-attempt rule, replay limitations |
| `docs/players/configuration.md` | Records and reference mounts, notes in the seat store, the materialize command and telemetry page download, notes rewinding on reload, disk use, the `prompts` setting |
| `vox-agents/AGENTS.md` | Render game-state sections through the registry; write workspace files only through the store; keep system prompt prose in `vox-agents/prompts/` |
| `docs/plans/strategist-orchestrator/02-working-folder.md` | Its working folder should reuse the section registry, records, and workspace store |

## Open decision and limitations

The simple strategist's strategic players summary will be designed after the first revision lands. Until then, its file-mode prompt keeps full players inline while cities, military, and events move to records.

- **Growth:** history grows without pruning.
- **Reload timing:** a same-game reload takes effect when the strategist next accepts a turn after detecting a backward or repeated notification. Chats before then still use the abandoned timeline, and any still running at that point are cancelled. Before the human startup turn's first real end-turn notification, a same-turn reload without an observed DLL reconnection or other backward notification can be mistaken for its normal acknowledgement.
- **Forward loads:** loads to an earlier or repeated turn are detected, subject to the startup acknowledgement above. Loading an earlier save and then a later save from the original timeline does not rewind. Notes from the branch in between carry over, and the catalog shows a gap in turns.
- **Shared folders:** they never rewind, so they can keep knowledge from a discarded timeline. Replay sees their current contents.
- **Snapshot gap:** a live run's first bash call can see commits made after its first-step snapshot, such as host writes during its first model call. Replay shows the snapshot, so such files can differ.
- **Portability:** replaying a file-enabled row needs its telemetry database and its seat store.
- **Old notes:** notes written before the store existed stay in the old seat folder on disk and are not imported.

## Out of scope

Configurable core-section lists, a generic layout system, new agent variants, moving briefing inputs or conversation/deal/history context, and reference-detail queries beyond the four listings. Also excluded: per-agent note ownership, versioned shared folders, history pruning or compaction, cross-game note continuity, screenshots and image tools, a web file browser or prompt editor, telepathist special-message instructions, inline re-rendering of recorded file prompts, full-history oracle replay, and the orchestrator's offline renderer.
