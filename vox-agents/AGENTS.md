# Vox Agents

Vox Agents runs the language-model agents. See the [developer overview](../docs/developers/vox-agents/overview.md) and the [UI guide](ui/AGENTS.md) when working on the dashboard.

## Commands and tests

Run from `vox-agents/`: `npm run dev`, `npm run build`, `npm run type-check`, and `npm run lint`.

- Put routine tests under `tests/mock/`, mirroring the source. Run `npm test` (also `npm run test:mock`), `npm run test:watch`, `npm run test:coverage`, or `npm run test:ui`. Shared fixtures go in `tests/helpers/`. `npm run test:real` is reserved and currently runs nothing.
- Run `npm run test:game` for `tests/live/game/` only when validating game-launch or process changes with Civ V on Windows. Keep it sequential. Don't edit this tier unless changing `VoxCivilization` or `ProcessManager`.
- Run `npm run test:obs` for `tests/live/obs/` with OBS Studio's WebSocket server. Don't edit this tier unless changing OBS code or `ProductionMode`.
- Run `npm run test:claude-code` for `tests/live/claude-code/` after Agent SDK or Claude Code provider changes. It needs a logged-in CLI and uses subscription usage.
- For newspaper reader layout, interaction, or export, use `tests/browser/newspaper/` with an installed browser; see [renderer testing](../docs/developers/vox-agents/newspaper/reader/renderer.md#run-the-tests). Use mock tests for the rest of the newspaper code.

## Rules

- Put shared agent infrastructure in `src/agents/`, game control and recording in `src/game/`, and game-state and report helpers in `src/knowledge/`. Add agents to the relevant family and register built-ins in `agentRegistry`.
- Keep envoy agents in `src/envoy/` and conversation plumbing in `src/diplomacy/`. Depend from envoy to diplomacy and import specific modules without adding barrels.
- Check `mcp-server/src/tools/index.ts` before using an MCP tool. Import MCP report types from the server's build output.
- Open an active root run with `withRun()` before calling `execute()` or `callAgent()`; use `forkRun()` for detached work. Read seat state through `baseParameters` or `currentParameters`. Pass the active run's signal to async work and use `run.abort()` to cancel a single run.
- Register shutdown hooks and telemetry cleanup with `processManager`. Route session recording and streaming through `ProductionController`.
- Keep provider code in `src/agents/models/providers/`; it must never import `models.ts`. Resolve embeddings through `getEmbeddingModel()` with the `embedder` alias and `options.embeddingSize`.
- Put shared configuration defaults in `src/agents/config/defaults.ts`; `config.json` is local.
- Build triage hooks with `createTriage()`. Evaluation agents implement `executeEvaluation()`, call `context.evaluate()` with the selected model, and forward the token sink without counting usage again.
- Add file access through the [seat workspace](../docs/developers/vox-agents/workspace/files.md), never CLI host tools. Detect file mode with `fileMode(context)` and use `insertRecordsDirections`. Read [compaction](../docs/developers/vox-agents/framework/compaction.md) before changing the step loop.
- Write seat files through the workspace store: `SeatRecords` for records, `writeGameReference` for reference, and the bash tool for notes. Never write seat folders or their SQLite files directly.
- Render game-state sections with `renderSection` in `src/knowledge/sections.ts`. Change shared headings, descriptions, and Markdown defaults in that registry.
- **System prompts**: Put prose in Mustache files under `prompts/` (`<agent-name>.md`, variants as `<agent-name>.<variant>.md`, common fragments under `prompts/shared/`). Have `getSystem` call `renderSystemPrompt(context, name, view)` with data and flags only. Put partials on their own line at column 0 and end fragment files with one newline. Check the [custom template contract](../docs/developers/vox-agents/framework/prompt-files.md#custom-folders) when changing template inputs.
- **Prompt changes**: A prompt change (`prompts/` or prompt text in code) needs the owner's review. Keep each one as small as possible: change only the wording the task needs, and leave the rest of the prompt as it is.
- Keep the telepathist's source telemetry database read-only. Use `createTelepathistParameters()` for its separate writable analysis database.
- In newspaper tests, load the stock catalogue with `stockEditorialConfig()` and spread it to make changed copies. The shared fixture is frozen.
