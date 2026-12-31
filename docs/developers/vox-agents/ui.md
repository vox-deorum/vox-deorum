# Portal

The portal is the set of browser pages Vox Agents serves to players and power users. From it you can start and stop games, chat with agents, read logs, and browse telemetry. The strategist, telepathist, Oracle, and Archivist consoles start the portal automatically; the main service (`npm run dev` in `vox-agents/`) starts it when `webui.enabled` is true in the config.

The portal uses the [Web API](web-api.md) for requests and live updates. The player-facing tool for rewatching a finished game is a separate project, the Vox Deorum Replayer (`vox-deorum-replay`), covered in the players' documentation.

## Views

The Vue app uses PrimeVue components, reactive stores, and virtual scrolling for long lists.

| View | Use |
| --- | --- |
| **Play** (`/session`) | Play a setup, or see, pause or stop the running game (`PlayHeader.vue`), and manage the saved setups (`SetupList.vue`). See [Starting a game](#starting-a-game). |
| **Chat** (`/chat`) | Talk with the leaders of the running game, or start and resume alternative chats. See [Chat](#chat). |
| **Newspaper** (`/papers`) | Read the newspapers of the running game and of past games. See [Newspaper](#newspaper). |
| **Telemetry** | Browse live contexts and stored databases, from database to trace to span tree, including each step's recorded messages. The main debugging tool for agent behavior. Upload a database with **Upload Database**, and when a stored database has a seat workspace, **Files** downloads the seat's workspace files as a zip (see [workspace store](workspace/store.md#reading-the-store-from-outside)). A stored database can also start a telepathist chat. |
| **Debug** | Logs from every service in one place. |
| **Settings** (`/config`) | Edit models, per-agent model assignments, API keys, game paths (`PathSettingsSection`), and game launch settings (`GameSettingsSection`), plus open the **Setup wizard** (see [Setup wizard](models/configuration.md#the-setup-wizard)). |

### Starting a game

A **setup** is a saved session config, and every game has one. The top of Play, the editor and the launch dialog offer the same two ways to play it: **Quick start** (`start` mode) and **Open Civ V** (`wait` mode). A setup with `autoPlay` can only start a new game, because a save opened with it could hand the player's civilization to the AI. When the person sets no strategy either, the button says **Watch a new game**. While a game runs, setups can only be saved.

**Top of the page** (`PlayHeader.vue`). While no game runs, it shows the setup last played or changed, or the one the player clicked in the list. It counts the Vox Populi leaders only when the size of the game is known: for a new game that is starting, a setup with `autoPlay`, or a loaded game. Otherwise Vox Populi "leads the rest", because **Open Civ V** can lead to a game of any size. The **Quick start** button gives the number of players it starts with. Its hex map (`PlayerMap.vue`) is decorative: one lit territory for each player, colored by who leads it. `presentation/player-map.ts` draws the same map for the same setup.

**Launch dialog** (`LaunchDialog.vue`). The console opens the root route `/` at every launch. It redirects to `/session?setup=launch`, which opens the dialog, or to `/session` while a game is running. New players see the overview first, and returning players start at the question. **New setup** on Play opens the same dialog.

| Choice | `setup` value |
| --- | --- |
| LLM leaders, and how many | `llm` |
| Vox Populi leaders and LLM diplomats | `diplomats` |
| Vox Populi leaders | `vp` |

`launchSetup` (`utils/play-style.ts`) turns the answers into a setup with a name such as "3 LLM leaders, Deity tactics". Playing it [saves it automatically](web-api.md#saving-and-switching-setups), and **All options** opens the editor with it. The browser remembers the last choice.

When a setup uses the Main AI, Play asks [`GET /api/config/check`](web-api.md#checking-the-main-ai) whether the Main AI can work. A setup in which every player has another model of its own starts without that check. If none has been chosen, or the check found a problem, it opens `/config?setup=llm&leaders=<count>` or `/config?setup=diplomats`. The wizard consumes the request once. Saving returns to `/session?setup=<value>` with the original `start` (setup name) and `way` (`new` or `open`). The game then starts without a second check, because a setup can name a model of its own that the wizard does not change. **Change play style** returns without those two values. Opening the wizard from Settings keeps the player there after saving.

**Tactical Difficulty** sits below the three choices and in the setup editor. It sets `game.tacticalSearchDifficulty`, so a Prince game can keep its bonuses and get Deity tactics. The default, **Same as difficulty**, leaves the field out. The list has only [the levels whose search differs](agents/strategists/game-session.md#tactical-search-in-games-vox-deorum-did-not-start), plus one the setup already uses. A loaded game uses its own setup's level.

**While Civ V starts,** the top of the page says it is waiting, and after **Open Civ V** that the player has to load or set up a game there. It shows no progress, because VD hears from Civ V only once a game loads.

**Running game.** The top of the page shows the setup the session really uses, which can differ from the one Civ V was opened with, because the session [follows the game the player opens](agents/strategists/game-session.md#following-the-players-games). **Use in this game** in the list records another setup for this game, and **Undo** at the top records the one in use again. After a switch (`nextSetup`) or an edit (the saved `updatedAt` is newer than the session's), the top offers **Apply now**, which stops the session and starts it again in `wait` mode with Civ V still open. When the AI cannot work, the player connects one first and the game then gets the setup. **Apply now** is left out during a run of several games and for a setup changed to `autoPlay`. A game with `autoPlay` has neither it nor **Use in this game**.

**Setup editor** (`SetupEditor.vue`). New, Edit and Duplicate open the same dialog. `utils/setup-form.ts` converts a config to the form and back. These rules keep the file and the form in step:

- Fields without a control, such as `prompts` and `files`, stay as the file has them.
- The first row decides `autoPlay`: a person there plays the game, and any other leader makes it an observed game.
- LLM options that most players have are shown once. A row shows only what differs.
- A player with model assignments beyond `default` shows **Set in the setup file**, and keeps them until another model is chosen.
- Without a Main AI, saving also makes the model chosen for all LLM leaders the Main AI if a list offers it, so Play does not send the player to the wizard.
- An odd number of players gets one more Vox Populi leader, because Civ V needs an even number.
- Settings and seats the file leaves out stay out until the player changes them. Changing the leaders or the number of players lists every seat, so each rival has a diplomat.
- With no victory chosen, Civ V keeps the ones last chosen there.
- Rules are saved as the game's own keys. A file with a short name such as `Emperor` gets `HANDICAP_EMPEROR` when it is saved here, which starts the same game. A map path stays as written until another map is chosen.
- Fixed seeds are listed by game. A dash leaves that game's seed to Civ V.
- Saving an edited setup sends `previousName`, and a new name renames it, so saved games still find it. Saving without `previousName` creates a setup, and the server refuses a name that is taken.
- An entry for player 0 in a game the person plays has no effect, and stays as the file has it.

**Game options.** The editor's civilizations, maps, sizes and rules, and the names in the setups list, come from [the player's own game](agents/strategists/game-session.md#game-options-in-the-portal) through `GET /api/session/options`. `stores/game-options.ts` holds the answer while Play is open, and `presentation/game-options.ts` turns keys into names.

| State | The editor shows |
| --- | --- |
| `ready` | The game's lists. A new setup starts with Communitu, Prince, Standard speed and the size for its number of players, each only when the game has it. |
| `building` | "Reading your game's maps and civilizations." The store asks again every three seconds. The lists then fill in, and a new setup gets the defaults for every rule the player has not changed. |
| `unavailable` | A request to open Civ V once, with the reason under **Details**. The store asks again when the editor opens or the window regains focus. |

In every state the setup can be saved, and it keeps the values it had. Without options, a new setup has random civilizations, the size for its number of players, the Ancient era, a temperate climate and a medium sea level. The map, difficulty and speed are the ones last used in Civ V. A saved value the game lacks stays selected, marked "Not in your game". A computer player is offered only the civilizations the AI can play.

**When Civ V is already open,** every start goes through `startGame` in `SessionView.vue`. The [server's answer](web-api.md#starting-while-civ-v-is-open) decides what happens:

| Answer | Play shows |
| --- | --- |
| `reason: "open"` | `OpenGameDialog.vue` with **Close Civ V and start** and **Cancel** |
| `reason: "openWithoutMods"` | The same dialog with **Reopen with the mods** and **Keep it open**. Keeping it open shows the steps to turn the mods on. |
| `joined: true` | That the player has to load or set up a game in Civ V. With a game already loaded (`inGame`), only the running game. |

The dialog stays open while the answer is carried out, and shows a failure there so the player can try again. The launch dialog behind it closes only when the start goes on.

**When a game ends on its own,** for example because its model is gone, `/api/session/status` returns the reason as `failure` until the next start, and Play shows it. A setup file that cannot be used, such as one with a seat that is not a number, is left out of the list and named in the log.

### Chat

**The list** (`ChatView.vue`) starts with how to open a conversation in Civ V. `stores/leaders.ts` reads the session status and `GET /api/session/leaders` every ten seconds while the page is open.

| Section | Holds |
| --- | --- |
| **Leaders in this game** | The person's own conversations, the same ones as in Civ V, latest first. A leader without a live context shows **No diplomat**. In a watched game every leader is named, and a click opens the **New chat** dialog. |
| **Alternative chat** | Every other chat: those with a spokesperson, those held in the name of another civilization, and those about a stored database. A diplomacy chat of another game is left out. |

**Spoilers.** The server leaves out the name of a leader the person has not met, so the page shows the same blurred placeholder for each. **Show** reads the name from `GET /api/session/players-summary?everyone=true`. The **Players** window on Play (`PlayersSummaryDialog.vue`) blurs the whole row of an unmet civilization in the same way. Both forget it when they close or another game is loaded. Alternative chats are not protected: the dialog names every leader.

**New chats.** `NewChatDialog.vue` asks for the leader, who answers (the spokesperson, or the diplomat, who negotiates for real) and as whom the person speaks. An observer can only talk to a spokesperson. The Telemetry page of a live session uses the same dialog. A chat about a stored database starts from Telemetry with `AgentSelectDialog.vue`, and first streams the telepathist's preparation progress.

**One conversation** (`ChatDetailView.vue`) is laid out like the in-game panel, with **Propose Deal** and **Goodbye** beside it. **Review** on a deal card opens the deal editor (`components/deal/DealScreen.vue`), which also accepts, refuses, counters and retracts. The person's own conversations (`ownChat` in the response) leave out reasoning and tool calls, as the game does. Alternative chats show them as lines that open on a click. A conversation closed this turn takes no messages until the next one. A new live chat is empty until the person writes (see [Live envoys](agents/diplomacy/envoys.md#live-envoys)). The [Diplomacy guide](../diplomacy.md) owns the conversation and deal rules shared with the in-game panel.

### Newspaper

**The list** (`NewspaperView.vue`) starts with how to open the newspaper in Civ V. The page's addresses start with `/papers` because the backend serves the reader at `/newspaper`. `stores/newspapers.ts` reads the session status every ten seconds, and the papers on a new turn or after 30 seconds. It shares `createGameFeed` in `stores/game-feed.ts` with the Chat page.

| Section | Holds |
| --- | --- |
| The person's civilization | The latest front page beside every issue, grouped into volumes like the list in Civ V. In a watched game this section is missing, and the next one is called **Newspapers in this game**. |
| **Other newspapers** | The other living civilizations' papers, readable ones first. It appears once a paper has an issue. |
| **Past games** | Every recorded game except the running one. Opening a game lists the paper of each civilization. A paper that was not saved during the game offers **Build**, which makes it from the recording. |

**Spoilers.** A paper the person may not read in the game has a blurred headline, and one of an unmet civilization has a blurred name too. **Show** asks the server for that paper with `reveal=true`. What was shown is kept in memory (`useRevealedPapers.ts`) and forgotten when the person leaves the page or reloads it. Papers of the running game are also forgotten when another game is loaded. It never appears in the page's address, so a link to a hidden paper opens the list. An unfinished past game keeps the same secrets, and a finished one has none. The [web API](web-api.md#newspapers-without-spoilers) enforces these rules.

**One issue** (`IssueFrame.vue`) is the reader's own page in a frame. See [read an issue inside the portal](newspaper/reader/renderer.md#read-an-issue-inside-the-portal).

### Look and themes

The portal opens in dark mode. The **Light Mode** button in the side menu switches it, and the browser remembers the choice. A short script in `index.html` applies the mode before the first paint. Fonts are bundled, so the page needs no outside requests.

Play, Chat, Newspaper, and Settings use larger text, and the title of Play, Chat, and Newspaper starts at the same place. Telemetry, Debug, and Writing Desk use the `.page-dense` class for smaller text and tighter rows.

### Menu on narrow screens

On wider screens the side menu is open by default and pushes the page to the right. At 768 px and narrower, such as on a phone, it starts closed so the page gets the full width: the **Open menu** button fixed at the top left of the window opens it over a dimmed page. Close it with the **Close menu** button at the top of the menu, a tap on the dimmed page, Escape, or a page choice; keyboard focus returns to the menu button. `App.vue` switches between the two modes when the window crosses 768 px.

### Strategist turn view

Opening a `strategist.turn.N` span in Telemetry shows a summary of that turn instead of raw attributes.

- **Finding it.** Spans and stored traces that have this view show a sliders icon. Clicking it in a trace list opens the view without leaving the list.
- **Switching.** The view shares a frame with the raw attributes dialog, and a header button switches between them. The header also shows the pacing flags (decided, interrupted, skipped).
- **Left side: decisions.** Strategy choices (including economic and military strategies in Strategy mode), flavor and persona scales, and relationship stances. The **Changed / All** filter defaults to Changed, which hides only untouched decisions (state `same`) and shows applied changes, failed changes, and explicitly reaffirmed values. Rationales render as Markdown.
- **Right side: metadata.** Status, model and tokens, pacing, and the strategist model's own steps.
- **Repeated calls.** When a tool was called several times, each field shows its latest value and outcome, including MCP errors.
- **Evaluator strategist.** It shares the same sections. Its rows add a score histogram and confidence, and hovering a row shows the evaluator's original answer.

`ui/src/presentation/strategist-turn.ts` builds the view from the trace. The components are in `ui/src/components/telemetry/strategist/`.

### Exit

**Exit** in the left menu opens `ui/src/components/shared/ExitDialog.vue`, which offers what [`GET /api/debug/exit`](web-api.md#debug-routes) says can close. The same dialog opens when `playerQuitAt` in the health status shows that the player has quit Civ V. The browser remembers the quit it asked about, so a reload does not ask again. See [First launch](../../players/getting-started.md#first-launch).

### Debug page

The Debug page polls this launch's status every two seconds while open. It shows initialized ports, game verification, service failures and retry.

The log card also offers the sample newspaper:

- **Tabs.** Live Winston logs from the process, filterable by level and source, plus file tabs for Vox Agents, the bridge, the MCP server, and Civ 5. Service tabs open the newest log whose name does not start with `error`, or the newest log when every file does; the Civ 5 tab opens `Lua.log` first when it exists. A file you already picked stays selected across refreshes. Each tab has a file picker, search, a level filter for structured logs, and Refresh. Large files show only their last 512 KB.
- **Download all.** Zips the latest logs for bug reports: the newest file of each rotated log family per service, such as `combined*.log` and `error*.log` (older rotations are left out and counted in `setup.txt`), every Civ 5 log (the game rewrites them each launch), and a `setup.txt` manifest with the Vox Deorum version, platform, Civ 5 logging state, installed mod folder names, and which files were included or skipped. A file over 10 MB contributes only its newest 10 MB. Never API keys, `.env`, config JSON, or telemetry databases.
- **Civ 5 logging switch.** Sets `LoggingEnabled` in the game's `config.ini`. Civ 5 reads it only at startup, so the page asks for a restart after a change.
- **Show newspaper.** Exports the packaged Steam-Press Broadsheet sample for the current seat and reports success once the game acknowledges opening it. See [show an issue in the game](newspaper/reader/renderer.md#show-an-issue-in-the-game) for setup and fallback behavior.

`ui/src/views/DebugView.vue` uses the components in `ui/src/components/logging/`. The [debug routes](web-api.md#debug-routes) handle logs and configuration on the server.

### Model lists

The setup editor, Settings and the Writing Desk offer the same models. `presentation/model-options.ts` builds the list for a role (`chat`, `judge` or `embedding`) from `stores/model-catalog.ts`, which holds the server's [cached catalog](web-api.md#listing-models). A list has the page's own choices, saved definitions, the models of each connected service, and **Set up X** for each service that is not connected and has models for the role. For example, **Set up TypeSafe** appears only for the Judge.

`components/shared/ModelSelect.vue` is the control to use for a new model field. Choosing **Set up X** calls `setUpService`, and `App.vue` opens the wizard over the page at that service. The wizard saves only the service's credentials and the definition of the chosen model, then the field takes the model. Unsaved edits on the page stay, and cancelling keeps the old value. In Settings the assignment itself still waits for **Save All**.

The wizard's **Customize models** step uses the same groups without **Set up X**. `utils/connection-services.ts` names the services for the wizard and the lists.

### Writing Desk

Open **Debug → Writing Desk** in a writable source checkout to draft and review stock newspaper variants. See the [Writing Desk guide](newspaper/editorial/writing-desk.md) for the editorial workflow.

## Source layout

| Under `vox-agents/ui/src/` | What it holds |
| --- | --- |
| `views/`, `router/` | Pages and their lazy-loaded routes. See `SessionView.vue` for Play and `ConfigView.vue` for Settings. |
| `components/`, `composables/` | Reusable views and behavior. `logging/LogTable.vue` and `chat/ChatMessages.vue` use virtual scrolling; `shared/AIMessagesViewer.vue` displays recorded model messages. |
| `api/client.ts`, `stores/` | The typed API client and shared reactive state. The browser's `EventSource` reconnects log and live span streams. `stores/logs.ts` retains the newest 1,000 log entries; the stored trace query in the API client defaults to 100 traces per page. |
| `presentation/`, `utils/` | Display transforms for telemetry, logs, and strategist turns, plus shared helpers and backend type exports. `utils/polling.ts` provides shared polling for the health, session, telemetry, and Writing Desk stores. UI code logs through `utils/logger.ts`, which writes to the browser console because Winston does not run in the browser. |
| `styles/`, `assets/` | Colors and sizes for both modes in `tokens.css`, mapped onto PrimeVue by the theme preset (`civ5-theme.ts`). General layout is in `global.css`, the side menu in `app-menu.css`, panels and tables in `panel.css` and `data-table.css`, feedback in `states.css`, conversations in `chat.css`, the parts Chat and Newspaper share in `game-page.css`, and the Chat page's list and dialogs in `chat-list.css`, plus one sheet per feature (newspaper, deal, config, setups, strategist turn, Writing Desk). `App.vue` toggles the `.dark-mode` class on the document root. `assets/hex-map.svg` is the background pattern. |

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
- Sloth trials set `SLOTH_TEST_SERVER=1`, which disables the `/api` proxy so trial pages get no API data and cannot reach a live portal.
- `npm run build` in `vox-agents/ui/` runs the type check alongside the Vite build and writes to `vox-agents/dist-ui/`. The build in `vox-agents/` includes the UI.
- In `ui/`, both `npm test` and `npm run type-check` build MCP if the required deal metadata or declarations are missing. After changing MCP sources, rebuild MCP explicitly to refresh existing output.
- Run `npm run type-check` to check the UI and its tests with `vue-tsc --build`. A bare `vue-tsc --noEmit` skips the test files.
