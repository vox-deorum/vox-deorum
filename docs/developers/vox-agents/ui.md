# Web UI

Vox Agents ships a web dashboard for developers. From it you can start and stop games, chat with agents, read logs, and browse telemetry.

The dashboard uses the [Web API](web-api.md) for requests and live updates.

The strategist, telepathist, Oracle, and Archivist consoles start the dashboard automatically.

The player-facing tool for rewatching a finished game is a separate project, the Vox Deorum Replayer (`vox-deorum-replay`), covered in the players' documentation.

## The dashboard

The Vue app uses PrimeVue components, reactive stores, and virtual scrolling for long lists.

| View | Use |
| --- | --- |
| **Session** | Pick or edit a session config, start and stop the game, and watch the session state and player list. |
| **Chat** | Start a chat with a running game or a telemetry database, resume a thread, and watch streamed text, reasoning, and tool calls. An empty live chat shows a fixed greeting (see [Live envoys](agents/diplomacy/envoys.md#live-envoys)). A database chat first streams the telepathist's preparation progress. |
| **Telemetry** | Browse live contexts and stored databases, from database to trace to span tree, including each step's recorded messages. The main debugging tool for agent behavior. |
| **Debug** | Logs from every service in one place. `/logs` redirects here. |
| **Config** | Edit models, per-agent model assignments, and API keys. |

### Strategist turn view

Opening a `strategist.turn.N` span in Telemetry shows a summary of that turn instead of raw attributes.

- **Finding it.** Spans and stored traces that have this view show a sliders icon. Clicking it in a trace list opens the view without leaving the list.
- **Switching.** The view shares a frame with the raw attributes dialog, and a header button switches between them. The header also shows the pacing flags (decided, interrupted, skipped).
- **Left side: decisions.** Strategy choices (including economic and military strategies in Strategy mode), flavor and persona scales, and relationship stances. Only changed values show by default. Rationales render as Markdown.
- **Right side: metadata.** Status, model and tokens, pacing, and the strategist model's own steps.
- **Repeated calls.** When a tool was called several times, each field shows its latest value and outcome, including MCP errors.
- **Evaluator strategist.** It shares the same sections. Its rows add a score histogram and confidence, and hovering a row shows the evaluator's original answer.

`ui/src/presentation/strategist-turn.ts` builds the view from the trace. The telemetry and log presentation helpers share that folder; `ui/src/api/client.ts` owns API requests. The components are in `components/telemetry/strategist/`.

### Debug page

The Debug page gathers logs into one card and can send the sample issue to the game:

- **Tabs.** Live Winston logs from the process, filterable by level and source, plus file tabs for Vox Agents, the bridge, the MCP server, and Civ 5. Service tabs open the newest log first (the Civ 5 tab opens `Lua.log`). Each tab has a file picker, search, a level filter for structured logs, and Refresh. Large files show only their last 512 KB.
- **Download all.** Zips the latest logs for bug reports: the newest rotated `combined*.log` and `error*.log` per service, every Civ 5 log (the game rewrites them each launch), and a `setup.txt` manifest with the Vox Deorum version, platform, Civ 5 logging state, installed mod folder names, and which files were included or skipped. A file over 10 MB contributes only its newest 10 MB. Never API keys, `.env`, config JSON, or telemetry databases.
- **Civ 5 logging switch.** Sets `LoggingEnabled` in the game's `config.ini`. Civ 5 reads it only at startup, so the page asks for a restart after a change.
- **Show newspaper.** Exports the packaged Steam-Press Broadsheet sample for the current seat and reports success once the game acknowledges opening it. See [show an issue in the game](newspaper/reader/renderer.md#show-an-issue-in-the-game) for setup and fallback behavior.

`ui/src/views/DebugView.vue` uses the components in `ui/src/components/logging/`. The [debug routes](web-api.md#debug-routes) handle logs and configuration on the server.

### Writing Desk

Open **Debug ? Writing Desk** in a writable source checkout to draft and review stock newspaper variants. See the [Writing Desk guide](newspaper/editorial/writing-desk.md) for the editorial workflow.

## Development

Install the service dependencies from the repository root with `npm install`. The UI has its own package and lockfile outside the npm workspaces; install it from the same root with `npm install --prefix vox-agents/ui --include=dev`.

- From `vox-agents/`, `cd ui && npm run dev` starts the UI dev server, which proxies to the backend.
- `npm run build` at the `vox-agents` root builds both.
- To check that a UI change type-checks, run `npm run type-check` in `ui/`. It runs `vue-tsc --build`, which also checks `tests/`. A bare `vue-tsc --noEmit` can pass while the build fails, because it skips the test files.
