# Web UI

Vox Agents ships a web dashboard for players and power users. From it you can start and stop games, chat with agents, read logs, and browse telemetry. The strategist, telepathist, Oracle, and Archivist consoles start the dashboard automatically; the main service (`npm run dev` in `vox-agents/`) starts it when `webui.enabled` is true in the config.

The dashboard uses the [Web API](web-api.md) for requests and live updates. The player-facing tool for rewatching a finished game is a separate project, the Vox Deorum Replayer (`vox-deorum-replay`), covered in the players' documentation.

## The dashboard

The Vue app uses PrimeVue components, reactive stores, and virtual scrolling for long lists.

| View | Use |
| --- | --- |
| **Play** (`/session`) | Pick or edit a session config, start and stop the game, and watch the session state and player list. The launch dialog (`LaunchDialog.vue`) opens here (see [Launch dialog](#launch-dialog)). The view also has a guided game setup wizard (`GameSetupWizard.vue`), and starting a session opens a game mode dialog (`GameModeDialog.vue`). |
| **Chat** | Start a chat with a running game or a telemetry database, resume a thread, and watch streamed text, reasoning, and tool calls. New chats start from `AgentSelectDialog`, which asks for the agent and then, for a live game, the user identity. An empty live chat shows a fixed greeting (see [Live envoys](agents/diplomacy/envoys.md#live-envoys)). A database chat first streams the telepathist's preparation progress. An envoy chat has **Propose deal**, which opens the deal editor (`components/deal/DealScreen.vue`), and **Close conversation**. The [Diplomacy guide](../diplomacy.md) owns the shared conversation and deal rules for the dashboard and the in-game panel. |
| **Telemetry** | Browse live contexts and stored databases, from database to trace to span tree, including each step's recorded messages. The main debugging tool for agent behavior. Upload a database with **Upload Database**, and when a stored database has a seat workspace, **Files** downloads the seat's workspace files as a zip (see [workspace store](workspace/store.md#reading-the-store-from-outside)). A stored database can also start a telepathist chat. |
| **Debug** | Logs from every service in one place. |
| **Settings** (`/config`) | Edit models, per-agent model assignments, API keys, game paths (`PathSettingsSection`), and game launch settings (`GameSettingsSection`), plus open the **Setup wizard** (see [Setup wizard](models/configuration.md#the-setup-wizard)). |

### Launch dialog

The console opens the root route `/` at every launch. It redirects to `/session?setup=launch`, which opens the dialog, or to `/session` while a game is running. The browser remembers the last choice, so a returning player starts at the question.

| Choice | `setup` value | Next step |
| --- | --- | --- |
| LLM leaders | `llm` | `/config?setup=llm` when no model is connected |
| Vox Populi leaders and LLM diplomats | `diplomats` | `/config?setup=diplomats` when no model is connected |
| Vox Populi leaders | `vp` | No model check |

After that, the player stays on Play if a saved config has the chosen kind of leaders. Otherwise the game setup wizard opens, and it skips the agentic AI questions for both Vox Populi choices. The Setup wizard hands over to it through `/session?setup=<value>`. Both Vox Populi choices save the same seats.

### Look and themes

The dashboard opens in dark mode. The **Light Mode** button in the side menu switches it, and the browser remembers the choice. A short script in `index.html` applies the mode before the first paint. Fonts are bundled, so the page needs no outside requests.

Play, Chat, and Settings use larger text. Telemetry, Debug, and Writing Desk use the `.page-dense` class for smaller text and tighter rows.

### Menu on narrow screens

On wider screens the side menu is open by default and pushes the page to the right. At 768 px and narrower, such as on a phone, it starts closed so the page gets the full width: the **Open menu** button fixed at the top left of the window opens it over a dimmed page. Close it with the **Close menu** button at the top of the menu, a tap on the dimmed page, Escape, or a page choice; keyboard focus returns to the menu button. `App.vue` switches between the two modes when the window crosses 768 px.

- **Tables.** On Play, an expanded configuration's details and seat table fit the screen width, even while the row scrolls sideways to reach Actions.

### Strategist turn view

Opening a `strategist.turn.N` span in Telemetry shows a summary of that turn instead of raw attributes.

- **Finding it.** Spans and stored traces that have this view show a sliders icon. Clicking it in a trace list opens the view without leaving the list.
- **Switching.** The view shares a frame with the raw attributes dialog, and a header button switches between them. The header also shows the pacing flags (decided, interrupted, skipped).
- **Left side: decisions.** Strategy choices (including economic and military strategies in Strategy mode), flavor and persona scales, and relationship stances. The **Changed / All** filter defaults to Changed, which hides only untouched decisions (state `same`) and shows applied changes, failed changes, and explicitly reaffirmed values. Rationales render as Markdown.
- **Right side: metadata.** Status, model and tokens, pacing, and the strategist model's own steps.
- **Repeated calls.** When a tool was called several times, each field shows its latest value and outcome, including MCP errors.
- **Evaluator strategist.** It shares the same sections. Its rows add a score histogram and confidence, and hovering a row shows the evaluator's original answer.

`ui/src/presentation/strategist-turn.ts` builds the view from the trace. The components are in `ui/src/components/telemetry/strategist/`.

### Debug page

The Debug page polls this launch's status every two seconds while open. It shows initialized ports, game verification, service failures and retry. **Exit Vox Deorum** asks for confirmation during play. After exit the tab reports the request and points to the console for the final result. See [First launch](../../players/getting-started.md#first-launch).

The log card also offers the sample newspaper:

- **Tabs.** Live Winston logs from the process, filterable by level and source, plus file tabs for Vox Agents, the bridge, the MCP server, and Civ 5. Service tabs open the newest log whose name does not start with `error`, or the newest log when every file does; the Civ 5 tab opens `Lua.log` first when it exists. A file you already picked stays selected across refreshes. Each tab has a file picker, search, a level filter for structured logs, and Refresh. Large files show only their last 512 KB.
- **Download all.** Zips the latest logs for bug reports: the newest file of each rotated log family per service, such as `combined*.log` and `error*.log` (older rotations are left out and counted in `setup.txt`), every Civ 5 log (the game rewrites them each launch), and a `setup.txt` manifest with the Vox Deorum version, platform, Civ 5 logging state, installed mod folder names, and which files were included or skipped. A file over 10 MB contributes only its newest 10 MB. Never API keys, `.env`, config JSON, or telemetry databases.
- **Civ 5 logging switch.** Sets `LoggingEnabled` in the game's `config.ini`. Civ 5 reads it only at startup, so the page asks for a restart after a change.
- **Show newspaper.** Exports the packaged Steam-Press Broadsheet sample for the current seat and reports success once the game acknowledges opening it. See [show an issue in the game](newspaper/reader/renderer.md#show-an-issue-in-the-game) for setup and fallback behavior.

`ui/src/views/DebugView.vue` uses the components in `ui/src/components/logging/`. The [debug routes](web-api.md#debug-routes) handle logs and configuration on the server.

### Writing Desk

Open **Debug → Writing Desk** in a writable source checkout to draft and review stock newspaper variants. See the [Writing Desk guide](newspaper/editorial/writing-desk.md) for the editorial workflow.

## Source layout

| Under `vox-agents/ui/src/` | What it holds |
| --- | --- |
| `views/`, `router/` | Pages and their lazy-loaded routes. See `SessionView.vue` for Play and `ConfigView.vue` for Settings. |
| `components/`, `composables/` | Reusable views and behavior. `logging/LogTable.vue` and `chat/ChatMessages.vue` use virtual scrolling; `shared/AIMessagesViewer.vue` displays recorded model messages. |
| `api/client.ts`, `stores/` | The typed API client and shared reactive state. The browser's `EventSource` reconnects log and live span streams. `stores/logs.ts` retains the newest 1,000 log entries; the stored trace query in the API client defaults to 100 traces per page. |
| `presentation/`, `utils/` | Display transforms for telemetry, logs, and strategist turns, plus shared helpers and backend type exports. `utils/polling.ts` provides shared polling for the health, session, telemetry, and Writing Desk stores. UI code logs through `utils/logger.ts`, which writes to the browser console because Winston does not run in the browser. |
| `styles/`, `assets/` | Colors and sizes for both modes in `tokens.css`, mapped onto PrimeVue by the theme preset (`civ5-theme.ts`). General layout is in `global.css`, the side menu in `app-menu.css`, panels and tables in `panel.css` and `data-table.css`, feedback in `states.css`, and chat in `chat.css`, plus one sheet per feature (chat launch, deal, config, strategist turn, Writing Desk). `App.vue` toggles the `.dark-mode` class on the document root. `assets/hex-map.svg` is the background pattern. |

The [UI contributor guide](../../../vox-agents/ui/AGENTS.md) gives the design rules for new pages.

## Development

Install the service dependencies from the repository root, then the UI package, which has its own package and lockfile outside the npm workspaces:

```bash
npm install
npm install --prefix vox-agents/ui --include=dev
```

Start the backend in `vox-agents/` and the UI in `vox-agents/ui/` in separate terminals, then open Vite's printed URL. The Vite server forwards `/api` requests, including streams, to the backend on port 5555 by default:

```bash
npm run dev  # in vox-agents/
npm run dev  # in vox-agents/ui/
```

- To run a second pair, set `WEBUI_PORT` (for example, `5557`) in both terminals and start the second UI with `npm run dev -- --port 5174`.
- Sloth trials set `SLOTH_TEST_SERVER=1`, which disables the `/api` proxy so trial pages get no API data and cannot reach a live dashboard.
- `npm run build` in `vox-agents/ui/` runs the type check alongside the Vite build and writes to `vox-agents/dist-ui/`. The build in `vox-agents/` includes the UI.
- In `ui/`, both `npm test` and `npm run type-check` build MCP if the required deal metadata or declarations are missing. After changing MCP sources, rebuild MCP explicitly to refresh existing output.
- Run `npm run type-check` to check the UI and its tests with `vue-tsc --build`. A bare `vue-tsc --noEmit` skips the test files.
