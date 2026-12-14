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
| **Debug** | Logs from every service in one place. |
| **Config** | Edit models, per-agent model assignments, and API keys. |

### Menu on narrow screens

On wider screens the side menu is open by default and pushes the page to the right. At 768 px and narrower, such as on a phone, it starts closed so the page gets the full width:

- **Opening.** The **Open menu** button at the top left, beside the page title, opens the menu over a dimmed page. From the keyboard, Tab to the button and press Enter.
- **Closing.** Use the **Close menu** button at the top of the menu, tap the dimmed page, press Escape, or choose a page. Keyboard focus returns to the menu button.
- **Tables.** On Session, an expanded configuration's details and seat table fit the screen width, even while the row scrolls sideways to reach Actions.

`App.vue` switches the menu between the two modes when the window crosses 768 px.

### Strategist turn view

Opening a `strategist.turn.N` span in Telemetry shows a summary of that turn instead of raw attributes.

- **Finding it.** Spans and stored traces that have this view show a sliders icon. Clicking it in a trace list opens the view without leaving the list.
- **Switching.** The view shares a frame with the raw attributes dialog, and a header button switches between them. The header also shows the pacing flags (decided, interrupted, skipped).
- **Left side: decisions.** Strategy choices (including economic and military strategies in Strategy mode), flavor and persona scales, and relationship stances. Only changed values show by default. Rationales render as Markdown.
- **Right side: metadata.** Status, model and tokens, pacing, and the strategist model's own steps.
- **Repeated calls.** When a tool was called several times, each field shows its latest value and outcome, including MCP errors.
- **Evaluator strategist.** It shares the same sections. Its rows add a score histogram and confidence, and hovering a row shows the evaluator's original answer.

`ui/src/presentation/strategist-turn.ts` builds the view from the trace. The components are in `ui/src/components/telemetry/strategist/`.

### Debug page

The Debug page gathers logs into one card and can send the sample issue to the game:

- **Tabs.** Live Winston logs from the process, filterable by level and source, plus file tabs for Vox Agents, the bridge, the MCP server, and Civ 5. Service tabs open the newest log first (the Civ 5 tab opens `Lua.log`). Each tab has a file picker, search, a level filter for structured logs, and Refresh. Large files show only their last 512 KB.
- **Download all.** Zips the latest logs for bug reports: the newest rotated `combined*.log` and `error*.log` per service, every Civ 5 log (the game rewrites them each launch), and a `setup.txt` manifest with the Vox Deorum version, platform, Civ 5 logging state, installed mod folder names, and which files were included or skipped. A file over 10 MB contributes only its newest 10 MB. Never API keys, `.env`, config JSON, or telemetry databases.
- **Civ 5 logging switch.** Sets `LoggingEnabled` in the game's `config.ini`. Civ 5 reads it only at startup, so the page asks for a restart after a change.
- **Show newspaper.** Exports the packaged Steam-Press Broadsheet sample for the current seat and reports success once the game acknowledges opening it. See [show an issue in the game](newspaper/reader/renderer.md#show-an-issue-in-the-game) for setup and fallback behavior.

`ui/src/views/DebugView.vue` uses the components in `ui/src/components/logging/`. The [debug routes](web-api.md#debug-routes) handle logs and configuration on the server.

### Writing Desk

Open **Debug → Writing Desk** in a writable source checkout to draft and review stock newspaper variants. See the [Writing Desk guide](newspaper/editorial/writing-desk.md) for the editorial workflow.

## Source layout

| Under `vox-agents/ui/src/` | What it holds |
| --- | --- |
| `views/`, `router/` | Pages and their lazy-loaded routes. See `SessionView.vue` for the session page and `ConfigView.vue` for configuration. |
| `components/`, `composables/` | Reusable views and behavior. `logging/LogTable.vue` and `chat/ChatMessages.vue` use virtual scrolling; `shared/AIMessagesViewer.vue` displays recorded model messages. |
| `api/client.ts`, `stores/` | The typed API client and shared reactive state. The browser's `EventSource` reconnects log and live span streams. `stores/logs.ts` retains the newest 1,000 log entries; the stored trace query in the API client defaults to 100 traces per page. |
| `presentation/`, `utils/` | Display transforms for telemetry, logs, and strategist turns, plus shared helpers and backend type exports. `utils/polling.ts` provides shared polling used by views such as Telemetry. UI code logs through `utils/logger.ts`, which writes to the browser console because Winston does not run in the browser. |
| `styles/` | The Civ V theme preset (`civ5-theme.ts`), general layout in `global.css`, panels and tables in `panel.css` and `data-table.css`, feedback in `states.css`, and chat in `chat.css`. `App.vue` toggles the preset's `.dark-mode` class on the document root. |

The [UI contributor guide](../../../vox-agents/ui/AGENTS.md) gives the design rules for new pages.

## Development

Install the service dependencies from the repository root with `npm install`. The UI has its own package and lockfile outside the npm workspaces; install it from the same root with `npm install --prefix vox-agents/ui --include=dev`.

Start the backend with `npm run dev` in `vox-agents/`. In a separate terminal, run `npm run dev` in `vox-agents/ui/` and open Vite's printed URL. The Vite server forwards `/api` requests, including streams, to the backend on port 5555 by default.

- To run a second pair, set `WEBUI_PORT` (for example, `5557`) in both terminals and start the second UI with `npm run dev -- --port 5174`.
- `npm run build` in `vox-agents/ui/` runs the type check alongside the Vite build and writes to `vox-agents/dist-ui/`. The build in `vox-agents/` includes the UI.
- In `ui/`, both `npm test` and `npm run type-check` build MCP if the required deal metadata or declarations are missing. After changing MCP sources, rebuild MCP explicitly to refresh existing output.
- Run `npm run type-check` to check the UI and its tests with `vue-tsc --build`. A bare `vue-tsc --noEmit` skips the test files.
