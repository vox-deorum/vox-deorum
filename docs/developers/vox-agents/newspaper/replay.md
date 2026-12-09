# Newspaper replay and evidence

Replay reads an MCP knowledge database to generate issues or inspect the evidence available to one player at a given turn. You can use the browser or CLI without Civilization V, the bridge, or a live MCP connection.

## Open a recording in the browser reader

Install the [workspace dependencies](../../setup.md) and run from the repository root:

```sh
npm run newspaper:preview -w vox-agents
```

The command builds MCP's queries and opens the source reader at [127.0.0.1:5600](http://127.0.0.1:5600/). Use **Mockups** to try designs, layouts, and tints. Press Ctrl+C in the terminal to stop the preview.

1. Switch to **Recorded** and open **Recording**. Choose a full MCP knowledge database, such as a game archive under `mcp-server/archive/`. The form can suggest the latest archive. A per-player telemetry database (`-player-<id>.db`) lacks the game evidence.
2. Enter the receiving **Player ID** (0 to 21) and the inclusive first and last turns. Click **Generate**.
3. Use **Edition** to read a saved issue. The batch opens the latest edition if you haven't changed or focused the selection. Appearance controls affect the current browser view; choose **As published** and **Design default** to restore the saved appearance.

On the normal Vox Deorum server, open `/newspaper/`. To run that server from source, build MCP and the reader before starting Vox Agents:

```sh
npm run build -w mcp-server
npm run build:newspaper -w vox-agents
npm run dev -w vox-agents
```

Relative paths resolve from the host's working directory; the source preview uses the directory where you invoked npm.

### Set the reporting window

Replay checks the first turn, advances by the interval, and checks the final turn even if it falls between intervals. The **reporting period** starts at the first configured turn. After an issue prints, it starts on the following turn. For example, if turn 100 publishes and turn 105 skips, the check at turn 110 covers turns 101 through 110.

| Setting under **Recording > Advanced** | Effect |
| --- | --- |
| **Publication frequency** | Standard pace turns (stock default: five, which becomes eight recorded turns on Epic). |
| **Comparison duration** | Lookback for comparison snapshots. Choose recorded or Standard pace turns. History can reach before the first check, down to turn zero. Use zero to omit comparison snapshots. |
| **Speed multiplier override** | Used when the recording has no recognized pace. Without an override, replay assumes Standard and labels the assumption. |
| **Inspect evidence only** | Under **Replay purpose**, check evidence without creating a run or output database. Its separate check interval follows **Duration units**. The event window starts after the preceding check. |

### Stop, resume, or start fresh

| Action | What it does |
| --- | --- |
| **Stop after current check** / **Continue** | Finish the current check and pause, or continue from the saved cursor. |
| **Save preferences** | Apply frequency and LLM preferences to future checks. The next cutoff is scheduled from the last completed check, even after a skip. The current editor still uses authored rules and records when it falls back to them. |
| **Resume** | Reopen a saved run after a server restart. Under **Recording > Saved run**, use its run ID and output path with the original recording and player. Replay checks the recording's bytes and restores the saved catalogue, preferences, and schedule. Choose **Continue** to advance. |
| **New run** / **Branch run** | Start with fresh publication history. A branch records its parent. Use a new run after changing rules or templates; an existing run keeps its saved catalogue. |

Reloading the page can restore the active server session. New runs receive a run ID if one is omitted; an existing ID for that receiver conflicts. Replay uses the MCP newspaper store on a separate output file. By default, `resolveReplayOutput` in `vox-agents/src/newspaper/replay/store.ts` puts a versioned SQLite file in `.tmp/newspaper/` under the host working directory. The source recording stays read-only. Older output files stay untouched; use the default or another new output path to regenerate editions.

### Read Replay diagnostics

Open **Replay diagnostics** below the paper to find out why a template never prints.

**Template coverage** groups every authored template by desk (the catalogue file that defines it, such as `cities-conflict` or `war-fronts`). You can regroup by stage or tag, filter by tag or stage, and search by template or rule ID. Each template shows the furthest stage it failed to pass across the run's checks:

| Stage | Meaning | Where to look |
| --- | --- | --- |
| Printed | Printed at least once, on its own, as a roundup's merge template, or absorbed into a roundup. | |
| Passed over | Reached the editor but never printed. | The outcome counts (outranked, conflict, printed before, not positive, section dropped, check skipped) and the check where it came closest: its score there against that check's lowest printed score. Urgent stories and conflicts can override score order. |
| Weighted out | Its rules matched, but the template's `when` was false or its weight was zero. | The template's `when` and `weight`; the funnel counts each separately. |
| Unprintable | No variant could fill all its placeholders, or every variant was ineligible or weighed zero. | Variant placeholders, `when`, and weights. |
| Not together | Each of its rules fired, but never on the same subject in overlapping periods. | The partial match count and each rule's subjects. |
| Not fired | At least one of its rules never fired. | The rule funnel below. |

Expand a template to see its rules' funnels. Each rule lists, in the order it applies them, every step that stopped subjects over the run: how many subjects reached the step and how many it stopped, with the guard's expression. Guards are numbered from 1 in the order of the rule's `when` list. Early guards often just narrow the subject, so the template's one-line reason names the last step that stopped subjects. For example, `city-under-siege` might check 820 city subjects and fire none: guard 1 (`city.own`) stops 600 foreign cities, and all 220 remaining cities stop at guard 3 (`city.is.besieged`). A rule with no subjects never saw a visible entity of its subject kind; a disabled rule never runs. Other stops are repeat memory, a failed chance draw, a group below its minimum size, or evidence hidden from the receiver.

**Skipped checks in this batch** lists cutoffs and skip reasons. **Selected edition** lists each printed article with its template, rules, subject, importance, and editor score, followed by the strongest candidates that check did not print and the score they needed. **Inspect cutoff** appears only for **Inspect evidence only** replays. It queries the current window without advancing and shows the permitted values, dates, and row IDs behind each observation.

Coverage is saved with each check. Checks run before coverage existed have none, so the summary counts the editions they printed separately; start a new run to cover them.

## Generate examples from the command line

From the repository root, replace `recordings/game.db`, the player ID, and the turns with values from your recording. Use a new or empty output directory:

```sh
npm run newspaper -w vox-agents -- --database recordings/game.db --player 7 --from 24 --to 99 --output .tmp/newspaper-examples
```

Use `--help` for all options. Paths resolve from the directory where you invoked npm.

| Option | When to use it |
| --- | --- |
| `--from`, `--to` | Check an inclusive range. The first turn defaults to zero. Use the same turn for both to inspect one cutoff without earlier publication history. |
| `--every` | Change the frequency in Standard pace turns (default: five). |
| `--comparison` | Change the comparison history in recorded turns (default: ten; zero omits it). |
| `--config` | Add an editorial catalogue overlay. |
| `--baseline` | Compare the variant report with a previous output directory for the same recording, player, and schedule. |
| `--render-turns` | Request PNGs for comma-separated cutoffs in the range, for example `--render-turns 29` when the example recording uses Standard pace. Only published editions render. Stop the Vox Deorum server first: PNG mode rebuilds the shared reader and launches installed Edge or Chrome. If the build is interrupted, rebuild the reader before restarting the server. |

Open the output's `index.html` to read the issues and find the audit for each check. `audit-<turn>.json` records template `coverage` even when the check skips. For each printed article, `decision.selectedVariants` names the winner and `decision.variantDraws` lists the eligible variant IDs and their final draw weights after style adjustments. Both use the article ID as the key. Divide a variant's weight by the sum for that article to see its chance of printing. The audit's `articles` also show the [access level](visibility.md) and whether a generic rumor line opened the copy.

`issue-<turn>.json` holds a published issue, `run.json` indexes the results, and `replay.sqlite` holds the editions, article sources, and checkpoint. If the CLI stops partway through, resume in the browser with run ID `examples` and `replay.sqlite` as the output path. A CLI rerun needs a fresh directory.

After the checks finish, open **Event frequency and coverage** in `index.html` or use `event-frequency.csv`. The table counts distinct log rows per event type in the requested turn range. **Recorded** includes all players; **Evaluated**, **Fired**, and **Printed** follow direct newspaper rules for the selected player. **Cited** also includes rows used as background or in inferred stories. One roundup can cover several events. Great Person combat deaths have a separate row within combat kills, with direct counts for the dedicated obituary rule.

### Audit variant and style distributions

From the repository root, use the replay audit command with a recording and a fresh output directory:

```sh
npm run newspaper:audit-replay -- --database recordings/game.db --player 7 --from 0 --to 419 --output .tmp/newspaper-audit
```

Open `variant-audit.md` for voice and stance distributions, hotspots by pool, and articles with only one eligible variant. A hotspot can also be a draw where one variant has at least 75% of the weight. **Printed** counts the winners; **Expected** sums each tag's normalized draw weights across the recording. Ordinary and merge variants are separate pools. The same data are available in `variant-audit.json`. To compare after edits, rerun with a fresh `--output` and pass the previous output directory as `--baseline`.

For stock inventory, with no recording, run from the repository root:

```sh
npm run newspaper:audit-variants -- --min-variants 5 --json
```

This lists thin pools and counts authored tags, including conditional and unsettled variants.

### Find event fields the stock catalogue does not mention

Run from the repository root. No recording is needed:

```sh
npm run build -w mcp-server
node --import tsx vox-agents/src/newspaper/cli/unread-event-fields.ts
```

The JSON report gives one row per event type in MCP's newspaper projection. `unreadFields` lists top-level evidence keys, and `unreadFacts` lists their editorial names and derived event facts. The scan looks for whole camelCase names anywhere in the stock trigger and template JSON. A mention in prose or for another event can count as a read; indirect or computed reads and overlays are outside the scan. The report uses maintained lists and rules for extra projected fields, derived facts, and city and plot facts.

### Iterate on a rule or overlay

An **overlay** is a folder that mirrors the stock catalogue. To change settler coverage, for example, put a rule with the existing ID under `triggers/cities-settlement.json` in that folder. Follow the [catalogue merge rules](editorial.md#catalogue-and-eligibility) and pass the folder with `--config` or **Recording > Advanced > Editorial config directory**.

Compare fresh runs with the same recording, player, turn range, and frequency. For a missing story, start with its stage in **Template coverage** or in the audit's `coverage` field. Then trace its [trigger match](triggers/overview.md#how-a-check-evaluates-triggers) and check the candidate decision, `mergedInto`, and `choiceErrors`. For appearance changes, inspect `designSelection` for the previous design, reason, and candidate weights. The audit's `mastheadRuleId` identifies the rule that supplied the title when one won.

## Historical evidence-query verification

Use **Inspect evidence only** to verify dated visibility. Compare a city's row date with the cutoff, and check that each visible event has the expected participants. A visible city exposes its full record, and a visible major its policy names and military strength, so a field that is absent was not recorded. A recording can keep a final national summary after a civilization is eliminated. A city can disappear after a visible capture or raze, even when the event is outside the requested window. The diagnostics distinguish unresolved lifecycle coordinates from ambiguous same-turn ordering. See [evidence and visibility](triggers/facts.md#evidence-the-facts-rely-on).

### Replaying private espionage reports

Run the same turn range twice with separate outputs, once as the spy's owner and once as the defender. Use the [probe catalogue](triggers/examples.md#probe-catalogue-examples) or inspect the evidence directly. Compare the same operation in both audits. The owner can infer a technology from a matching gain; the defender's account uses its own evidence. See [event facts](triggers/facts.md#event) for the matching rules.

### Replaying front reports and ship launches

With the [probe catalogue](triggers/examples.md#probe-catalogue-examples), inspect a cutoff with a known tactical zone and one with a naval unit completion. Check that the front report cites a dated zone observation. A launch cites the training, earlier creation, and city observations; a purchase cannot qualify. See [tactical observations](triggers/facts.md#tactical-observations) and [inferred city facts](triggers/facts.md#inferred-city-facts).

## Source, storage, and API

| Source | Responsibility |
| --- | --- |
| `mcp-server/src/newspaper/evidence/queries.ts`, `projection.ts` | Read dated evidence with visibility and field filtering. Replay opens the recording read-only. The MCP tool uses the same query and requires a cutoff before the current game turn. |
| `replay/session.ts`, `replay/store.ts`, `mcp-server/src/newspaper/archive/replay-store.ts` | Replay serializes requests and validates its publication data. The MCP store saves each edition, its evidence, template coverage, and the latest checkpoint together. The archive keeps editions, coverage, and votes. Use CLI audits for full decisions. Failed reads or writes leave the cursor unchanged. Resume after a concurrent write conflict. |
| `editorial/coverage.ts`, `contracts/coverage.ts` | Summarize where each template stopped in one check (rule stops, template matching, editor outcomes) and combine the saved checks into one stage per template. Desks come from the catalogue file names. |
| `replay/http.ts`, `contracts/replay.ts`, `contracts/archive.ts` | Loopback API under `/api/newspaper/replay`. Use `POST /advance` to step the session and add `?view=summary` to omit the full evidence and decision. `POST /evidence` inspects the cutoff. `GET /issues` and `GET /issues/:issueId` read the archive. `GET /coverage` returns the run's template coverage, and `GET /coverage/:turn` returns one check's coverage with every candidate's outcome and score. Publication advances, vote writes, and preference writes carry a run ID and receiver, and archive and coverage reads accept the same scope; a stale scope returns 409. |

Relative source paths start in `vox-agents/src/newspaper/`. For tests, see [catalogue and projection checks](triggers/overview.md#verify-changes) and [reader and export tests](renderer.md#run-the-tests).
