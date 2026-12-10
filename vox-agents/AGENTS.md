# AGENTS.md - Vox Agents

Backend LLM agent framework. For UI development, see `ui/AGENTS.md`.

## Critical Conventions

- **ESM**: Always use `.js` extensions in imports, even for `.ts` files (`"type": "module"`)
- **Winston logger only**: never `console.log/error/warn` in production code (OK in tests)
- **MCP tools**: Always read `mcp-server/src/tools/index.ts` to know which tools actually exist
- **Embedding models**: Set `options.embeddingSize` on model config. Use `embedder` alias in `config.llms`. Call `getEmbeddingModel()` from `agents/models/models.ts`
- **Agent triage**: Use `createTriage()` from `agents/runtime/triage.ts` with typed questions and an answer router. It reuses the prepared system prompt and initial messages by default. An optional, possibly async, projector can instead build a compact state for the triage model without mutating the prepared one (the diplomat uses `formatRecentConversation` plus any open deal). A shortcut can handle deterministic cases. Enable it with the `triage` setting (`true`, a list of agent names or the roles `strategist` and `diplomat`, or `false`, the default) on a seat, the session config, or the root `config.json`; the highest level that sets a value wins. Configure `evaluator` or `<agent>.evaluator`. Every `call-*` tool also accepts an optional `Tier` that overrides triage without requiring opt-in. Read the decision through `context.currentTriage`; share durable reads through `context.memoizeForExecution`.
- **Agent files**: The `files` setting (seat, session config, or root `config.json`, resolved by `resolveSeatFiles` like `triage`) gives every tool-using agent of a seat a `bash` tool over a just-bash workspace (`agents/workspace/player-workspace.ts`), on any provider. Add file features through it, never through CLI host tools: `hostTools` accepts only `Web`. With files on, the run's step limit becomes `quota` unless `maxSteps` is higher, the closing reminder counts down steps left, the initial prompt gets a cache anchor, and old bash output is compacted near `continuityThreshold`. Read `docs/developers/vox-agents/framework/compaction.md` before changing the step loop. The seat's `/workspace/records`, `/workspace/game`, and `/workspace/reference` live in a per-seat SQLite store (`agents/workspace/workspace-store.ts`); `knowledge/reference.ts` builds the reference from detailed database listings with in-game tooltips from the mod's `VoxDeorumReferenceTooltips` function and commits it into each store before the first turn. A run is in file mode when its resolved tools include bash: prompt builders check `fileMode(context)` from `knowledge/directions.ts` (the execution loop resolves run tools before `getSystem`) and insert the directions with `insertRecordsDirections` (a system message ahead of the overview or game context, plus a notes message before the game state that shows the newest `journal.md` entries from `agents/workspace/journal.ts` and names other recent notes) instead of guessing from the seat setting.
- **Game-state sections**: Render game-state sections (situation, players, cities, events, briefings, and so on) through `renderSection` in `knowledge/sections.ts`, and add or change a section's title, description, or default Markdown in its registry, not in a builder.
- **Seat workspace files**: Write them only through the workspace store: `SeatRecords` (`knowledge/records.ts`) for records, `writeGameReference` (`knowledge/reference.ts`) for the reference, and the bash tool for notes. Never write `.db` files or seat folders directly. `VoxPlayer.beginTimeline` rewinds the store on reload.
- **System prompts**: Prompt prose belongs in Mustache files under `prompts/` (`<agent-name>.md`, variants as `<agent-name>.<variant>.md`, shared fragments under `prompts/shared/`). `getSystem` calls `renderSystemPrompt(context, name, view)` from `agents/prompts/prompt-files.ts` and supplies only data and flags in the view, never prose. Escaping is off. Include fragments as partials on their own line at column 0, and end fragment files with one newline. The `prompts` setting (seat, session config, or root `config.json`, resolved by `resolveSeatPrompts`) layers a custom folder over the built-ins, and session start validates it. A custom template may only use the names its built-in counterpart uses, so adding a variable to a built-in file widens what custom files may use.
- **Prompt changes**: A prompt change (`prompts/` or prompt text in code) needs the owner's review. Keep each one as small as possible: change only the wording the task needs, and leave the rest of the prompt as it is.
- **Evaluation agents**: Implement `executeEvaluation()` to evaluate prepared state and process its answers without a chat loop. Use the selected agent model with `context.evaluate()` and forward the token sink; evaluation already accrues usage. Native evaluators and chat adapters share this path.
- **Provider-agnostic**: Model config supports openrouter, openai, google, compatible services. Apply middleware based on model characteristics (e.g., gemma-3)
- **Provider modules**: Provider-specific implementations live in `src/agents/models/providers/` and may import shared types or sibling helpers, but never `models.ts`
- **Config defaults**: `config.json` is gitignored. Effective values come from `src/agents/config/defaults.ts` merged by `src/agents/config/diff.ts`, loaded through `src/agents/config/load.ts`
- **Shared helpers**: Use `isRecord`/`asRecord` from `utils/guards.ts`, `errorMessage` from `utils/errors.ts` (the UI has its own in `ui/src/utils/errors.ts`), and `sendError` from `web/http-utils.ts` instead of local copies. Test fixtures (transcript rows, fake loggers, telemetry and knowledge databases, deferred promises) live in `tests/helpers/`; the telemetry fixture reuses `spansTableSql` from `agents/telemetry/schema.ts`
- **Use Map for registries** (players, handlers, etc.)
- **Graceful cancellation**: each root run owns its `AbortController`; pass the active root's signal (resolved from `AsyncLocalStorage`) to async operations. `context.abort()` cancels every active root

## Testing

### Commands

| Command | What it runs |
| --- | --- |
| `npm test` | Default in-process mock tier |
| `npm run test:mock` | Default in-process mock tier |
| `npm run test:watch` | Watch mode for the mock tier |
| `npm run test:real` | Future real MCP Server and mock Bridge tier; currently passes with no tests |
| `npm run test:game` | Live Civilization V tests |
| `npm run test:obs` | Live OBS tests |
| `npm run test:claude-code` | Live check of Claude Code native tools against the real CLI |
| `npm run test:newspaper:browser` | Newspaper reader and export tests in an installed browser |
| `npm run test:coverage` | Coverage report for the mock tier |
| `npm run test:ui` | Vitest browser UI |

### Test Pathways

- **Mock** (`tests/mock/**`): Default mock tier. Tests run in-process, except the Archivist CLI test, which runs the source CLI through tsx against SQLite and DuckDB fixtures in a temp folder. Telepathist coverage lives in `tests/mock/telepathist` and can skip when recorded telemetry is unavailable.
- **Real** (`tests/real/**`): Reserved for a future out-of-process real MCP Server and mock Bridge bottom. `npm run test:real` currently passes with no tests.
- **Game** (`tests/live/game/**`): Live Civilization V tier. Launches Civilization V with long timeouts and sequential execution through `singleFork: true`.
- **OBS** (`tests/live/obs/**`): Live OBS tier. Requires OBS Studio with its WebSocket server and skips gracefully when OBS is unreachable.
- **Claude Code** (`tests/live/claude-code/**`): Live Claude Code tier. Requires a logged-in Claude Code CLI and uses a little subscription usage. Rerun it after upgrading the Agent SDK or the Claude Code provider.
- **Newspaper browser** (`tests/browser/newspaper/**`): Opt-in tests for reader layout, replay controls, and image export. See [renderer testing](../docs/developers/vox-agents/newspaper/reader/renderer.md#run-the-tests) for setup.

### Test Rules

- Test decisions, data flow, and observable effects. Do not lock tests to hard-coded prompt, documentation, or message wording.
- **Don't touch OBS tests** unless changing OBS-related code (`obs-manager.ts`, `ProductionMode`)
- **Don't touch game tests** unless changing `VoxCivilization` or `ProcessManager`
- Use Vitest (not Jest). Test files: `tests/**/*.test.ts`, setup: `tests/setup.ts`
- Newspaper tests read the stock catalogue through `stockEditorialConfig()` in `tests/helpers/newspaper-config.ts`. It loads once per file and is frozen, so build changed copies with spreads.
- Use nested describe blocks, `"should"` convention for test names

## Entry Points

- `npm run dev`: Development with hot reload (index.ts)
- `npm run strategist`: Strategist workflow (strategist/console.ts)
- `npm run telepathist`: Telepathist console (telepathist/console.ts)
- `npm run oracle -- -c <experiment.js>`: Oracle prompt replay (oracle/console.ts)
- `npm run archivist -- -a <archive-path> -o <output.duckdb> [-n <limit>] [-m <model>] [--stories [--story-turns <count>] [--seed <seed>]]`: Archivist batch pipeline (archivist/console.ts)
- `npm run newspaper:audit-replay -- --help` from the repository root: Offline newspaper examples from a saved MCP recording, with catalogue overrides, audit JSON, and optional PNG previews. See `docs/developers/vox-agents/newspaper/editorial/replay.md`.
- `npm run newspaper:preview` from the repository root: Build MCP's queries, then serve the newspaper reader at `127.0.0.1:5600` for built-in design mockups and recorded replay.
- **Debug → Writing Desk**: Draft and settle stock newspaper variants in a source checkout. The routes and writer live in `src/newspaper/desk/`.
- Each workflow has a dedicated entry point with shared instrumentation (loaded via `--import`)

## Build

- `npm run dev`: Development with hot reload (tsx)
- `npm run build`: TypeScript compilation to dist/
- `npm run type-check`: Type checking without emit
- `npm run lint`: ESLint checks

## Agent Architecture

Shared execution code lives in `src/agents/`, split into `runtime/`, `models/`, `mcp/`, `tools/`, `workspace/`, `telemetry/`, `config/`, and `prompts/`. Keep game launch, settings, seating, and recording in `src/game/`; conversation plumbing in `src/diplomacy/`; and game-state formatting, database access, and episode retrieval in `src/knowledge/`. `src/utils/` holds small shared helpers. Strategist orchestration belongs in `strategist/session/`, player state in `strategist/seats/`, evaluator implementations in `strategist/evaluator/`, and pacing in `strategist/pacing/`. Tests retain their mock and live tiers.

Classes registered in `agentRegistry` (`src/agents/runtime/agent-registry.ts`):

```
VoxAgent (Base)
├── Briefer (Game state analysis)
│   ├── SimpleBriefer (General briefing)
│   └── SpecializedBriefer (Military, Economy, Diplomacy)
├── Strategist (Strategic decisions)
│   ├── NoneStrategist (Baseline)
│   ├── NullStrategist (Neutral-reset baseline)
│   ├── HumanStrategist (Human occupies the seat)
│   └── SimpleStrategistBase (Shared turn loop)
│       ├── SimpleStrategist (Direct)
│       ├── SimpleStrategistBriefed (Single-briefer)
│       └── SimpleStrategistStaffed (Multi-briefer collaborative)
│           └── SimpleStrategistLearned (Adds episode retrieval)
├── Analyst (Fire-and-forget analysis)
│   └── DiplomaticAnalyst (Intelligence gatekeeping)
├── Librarian (Database research)
│   └── KeywordLibrarian (Keyword-based search)
├── Envoy (Chat-based interactions)
│   ├── LiveEnvoy (Game-specific chat)
│   │   ├── Diplomat (Intelligence gathering)
│   │   └── Spokesperson (Official representative)
│   └── Telepathist (Database-backed conversations)
│       └── TalkativeTelepathist (Post-game analysis)
├── Negotiator (Sole decider of deal terms)
├── EpisodeRetriever (Programmatic episode lookup, no LLM)
├── Summarizer (Unified turn/phase summarization)
├── StoryScout (Newspaper pitches from recorded game state)
└── OracleAgent (Counterfactual prompt replay)
```

### Creating New Agents

1. Choose base class (Briefer, Strategist, Analyst, Librarian, or Envoy)
2. Define parameter types (input, output, store)
3. Implement lifecycle hooks: `getModel()`, `getSystem()`, `getActiveTools()`, `getExtraTools()`, `getInitialMessages()`, `prepareStep()`, `stopCheck()`, `getOutput()`, `postprocessOutput()`
4. Register in `agentRegistry`

### Diplomacy & Envoy Layout

`src/envoy/` owns envoy agents; `src/diplomacy/` owns chat-route and conversation plumbing.

```
src/envoy/          envoy.ts, live-envoy.ts (base classes)
  agents/           diplomat, negotiator, spokesperson, resolve-negotiator
  tools/            send-message-tool, close-conversation-tool
  ledger/           deal-ledger, give-receive-menu, ledger-grammar, ledger-resolver
  context/          diplomacy-context, diplomat-utils, negotiator-utils

src/diplomacy/        constants.ts (cross-cutting constants)
  transcript/       transcript, transcript-utils
  turn/             chat-turn-commit, active-turn-state, live-turn
  deal/             deal, deal-reduce, deal-actions
  ingame/           ingame-bridge, notify, civ5-markup
```

Dependency direction is `envoy/` → `diplomacy/`. `tests/mock/{diplomacy,envoy,web}/` mirror these subfolders. Import the specific module without adding `index.ts` barrels.

## Dual Mode

- **Standalone**: Entry via `console.ts`. Configure `StrategistSessionConfig` with `llmPlayers` array, `autoPlay`. Session loops with crash recovery
- **Component**: Integrates through `VoxContext` API for web UI. Supports interactive control and manual intervention

## Infrastructure

### ProcessManager (`src/agents/runtime/process-manager.ts`)

Singleton signal handler (SIGINT, SIGTERM, SIGBREAK, SIGHUP). `processManager.register(name, hook)`: hooks execute in insertion order during shutdown. All console entry points register here.

### ObsManager (`src/game/recording/obs-manager.ts`)

Controls OBS Studio for recording/livestreaming via `obs-websocket-js` (WebSocket v5).

- Lifecycle: `initialize()` → `setGameID()` → `startProduction()` → `pauseProduction()`/`resumeProduction()` → `stopProduction()` → `destroy()`
- Creates game capture scenes, organizes recordings under `{baseRecordDir}/{gameID}/`
- Health checks every 10 seconds; recovery retries with backoff capped at 60 seconds until recovery or shutdown. Self-registers with ProcessManager
- See the [game recording guide](../docs/developers/vox-agents/agents/strategists/recording.md) for OBS capture and the narrators pipeline

### ProductionController (`src/game/recording/production-controller.ts`)

Wraps ObsManager to add segment-based recording driven by game render events.

- Recording: major-player panel switches start segments; panel switches and animation-start events extend a 10-second grace period
- Livestream: pass-through to ObsManager
- Writes `segments.jsonl` with faithful wall-clock timestamps per segment
- Strategist session always calls through this, so no mode branching is needed

### ProductionMode

- `'none'` | `'test'` | `'livestream'` | `'recording'`
- `isVisualMode(mode?)`: true for test/livestream/recording (play animations)
- `isObsMode(mode?)`: true for livestream/recording (use OBS)

## Advanced Patterns

- **Run model**: `execute()`/`callAgent()` require an active root run. Open one with `withRun()` (or `forkRun()` for detached work). Read seat state through `baseParameters`/`currentParameters` (the active root's composed view); the old `lastParameter` field is gone. Run-model types live in `agents/runtime/vox-run.ts`
- **Fire-and-forget agents**: Set `fireAndForget: true`. Detaches via `forkRun()` into its own root run (independent signal and token sink), caller continues immediately
- **Special messages**: `{{{MessageType}}}` triple-brace tokens trigger behaviors via `getSpecialMessages()` in Envoy subclasses
- **Tool rescue middleware**: Extracts JSON tool calls from malformed LLM text responses via `toolRescueMiddleware()`
- **Concurrency**: Per-model rate limiting via `streamTextWithConcurrency()` with semaphore-like tracking
- **Global agent registry**: Singleton `agentRegistry` pre-registers all core agents. Import and call `.get(name)` to resolve
- **Dual-database**: Telepathist uses read-only telemetry DB plus read-write analysis DB via `createTelepathistParameters()`
- **Archivist pipeline**: Phase A extracts episodes, Phase B selects landmarks, and Phase C generates summaries and embeddings. `--stories` mines pitches in place of Phase C. CLI flags: `--skip-telepathist`, `--skip-embeddings`, `--force`, `--model`, `--stories`, `--story-turns`, `--seed`
- **game_outcomes table**: Populated in Phase A. Reader's `fetchOutcomes()` uses `LEAST(turn + horizon, max_turn)` for outcome turn capping
- **TelepathistTool**: Abstract base for DB query tools with span hierarchy traversal helpers and `Summarizer` integration
- **Unified Summarizer**: Flexible instruction parameter, content-hash caching, shared historian guidelines

## Type Safety

- **GameState**: Import types from MCP server build output: `import type { CitiesReport } from "../../../mcp-server/dist/tools/knowledge/get-cities.js"`
- **Zod schemas**: Agent tools use Zod for input/output validation via `dynamicTool` wrapper
- **Config**: Interface-driven with environment variable overrides

## Documentation Maintenance

After each successful implementation, update relevant docs:

- **AGENTS.md** if new patterns or conventions were introduced
- **README.md** if the public-facing interface changed
- Keep docs concise. Describe what exists, not implementation details that get outdated

## Common Pitfalls

1. Calling `execute()` or `callAgent()` outside an active run (open one with `withRun()`/`forkRun()` first)
2. Forgetting sequential test execution for IPC tests
3. Not handling crash recovery in standalone mode
4. Missing telemetry flushing on exit
5. Forgetting `.js` extensions in imports
6. Not using proper shutdown handlers via ProcessManager
