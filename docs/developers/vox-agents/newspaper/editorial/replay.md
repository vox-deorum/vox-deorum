# Newspaper replay and evidence

Use replay to find a missing story or check the evidence behind a saved issue. A **cutoff** is the last game turn an editorial check can use. Choose the [browser reader](../reader/replay.md) to inspect one player's evidence at a cutoff or diagnose a saved run. Use the CLI to generate authored issues and compare audit files across catalogue changes. Both read an MCP knowledge database without a running game, bridge, or live MCP connection.

## Generate examples from the command line

From the repository root, substitute your recording, receiving player ID, and turns. Use a new or empty output directory. Paths resolve from the directory where you invoked npm.

```sh
npm run newspaper:audit-replay -- --database recordings/game.db --player 7 --from 24 --to 99 --output .tmp/newspaper-examples
```

`--from` defaults to 0; `--to` sets the inclusive final cutoff, even if the next interval would overshoot. Set both to the same turn for one authored publication check with no earlier publication history. `--every` sets the publication preference in Standard pace turns (default: 5), which replay converts to the recording's pace. `--comparison` stays in recorded turns (default: 10; 0 omits comparison snapshots). See `--help` for all options.

The CLI builds MCP automatically. `--render-turns` takes comma-separated cutoffs, such as `--render-turns 29` for the command above at Standard pace. **Stop the Vox Deorum server before requesting PNGs:** PNG mode rebuilds the shared reader. It tries installed Edge first, then Chrome; executable locations vary by platform. If the build is interrupted, rebuild the reader before restarting the server.

Open `index.html` for issues and check audits. Each `audit-<turn>.json` has `decision.coverage`, including on skips. Only published checks have the top-level `articles` key (article sources, [access levels](visibility.md), and whether a generic rumor line opened the article) and an `issue-<turn>.json` file. Requested PNGs (`issue-<turn>-page-<n>.png`) are also limited to published cutoffs.

`run.json` indexes the output. To resume a stopped CLI run in the [browser](../reader/replay.md#stop-resume-or-start-fresh), use `replay.sqlite` as the output path and `examples` as the run ID. The archive must already contain that run for the original recording and player. To rerun the CLI, use a fresh directory.

**Event frequency and coverage** in `index.html` and `event-frequency.csv` count distinct log rows per event type in the turn range. **Recorded** covers all players; **Evaluated**, **Fired**, and **Printed** trace direct rules for the receiver. **Cited** also includes background evidence and inferred stories. A roundup can cover several events. The Great Person combat deaths row is a subset of combat kills; its direct counts track the dedicated obituary rule.

### Iterate on a rule or overlay

Load an **overlay**, a folder of [catalogue overrides](editorial.md#catalogue-and-eligibility), with `--config` or **Recording > Advanced > Editorial config directory**. Compare fresh runs with the same recording, receiver, turn range, and frequency.

For a missing story, start with **Template coverage** or `decision.coverage`, then trace the [trigger match](triggers/overview.md#how-a-check-evaluates-triggers), candidate outcome, `mergedInto`, and `decision.choiceErrors`. For appearance, use `decision.designSelection` to see the previous design, reason, and candidate weights. `decision.mastheadRuleId` names the title rule if one won.

### Audit variant and style distributions

For a printed article, `decision.selectedVariants` names the winner and `decision.variantDraws` lists eligible variants with their final weights after style adjustments. Both are keyed by article ID. Divide a variant's weight by the sum of weights for that article to get its draw probability.

Compare `variant-audit.md` or `variant-audit.json` across runs by passing the previous output directory as `--baseline` with a fresh `--output`. Keep the recording, player, and schedule the same. The report separates ordinary and merge pools and shows voice and stance distributions and draw hotspots, including one eligible variant or a favorite with at least 75% of the draw weight. **Printed** counts winners; **Expected** sums each tag's draw probabilities across articles.

To list thin stock pools (default minimum: 3) and count authored tags, including conditional and unsettled variants, run this from the repository root without a recording. Replay shows which variants were eligible for actual articles.

```sh
npm run newspaper:audit-variants -- --min-variants 5 --json
```

### Find event fields the stock catalogue does not mention

```sh
npm run build -w mcp-server
npm run --silent newspaper:unread-event-fields
```

Run from the repository root; no recording is needed. The JSON gives one row per projected event type: `unreadFields` lists top-level evidence keys and `unreadFacts` lists editorial field names and derived facts. The scan uses maintained lists and rules for extra fields, derived facts, and city and plot facts. It matches whole camelCase names in stock trigger and template JSON, so prose or another event can count as a read. Indirect or computed reads and overlays are outside the scan.

## Read Replay diagnostics

Open **Replay diagnostics** below the paper. **Template coverage** groups authored templates by **desk**, the catalogue file that defines them. Group by stage or tag, filter by tag or stage, or search by template or rule ID. The stage shows how far a template ever got across saved checks. Evidence-only replays have no template coverage.

Older editions without coverage count separately. To get coverage for those turns, [start a new run](../reader/replay.md#stop-resume-or-start-fresh) with the original recording and player and rerun the checks.

| Stage | What happened and where to look |
| --- | --- |
| Printed | Printed on its own, wrote a roundup as its merge template, or contributed to a printed roundup. |
| Passed over | Reached the editor without printing. Check outcome counts (such as outranked, already printed, or no page slot) and compare the closest candidate score with that check's lowest printed score, if any. Urgency and conflicts can override score order. |
| Blocked by when or weight | The template's rules matched but its `when` was false or its weight was zero. The funnel counts these separately. |
| Unprintable | No variant filled its placeholders, or every variant was ineligible or had zero weight. Check placeholders, variant conditions, and weights. |
| Rules not together | Each rule fired, but never together on the same subject in overlapping periods. Check partial matches and each rule's subjects. |
| Rule never fired | At least one rule never fired. Expand the rule funnel. |

The **rule funnel** lists recorded stops in evaluation order and shows how many subjects reached and stopped at each step. For a **guard**, a condition in the rule's `when` list, the funnel shows its number (starting at 1) and its expression. After checking for a disabled rule or no visible subjects, the one-line reason reports the last step that stopped subjects. For example, of 820 city subjects checked by `city-under-siege`, guard 1 (`city.own`) might stop 600 foreign cities and guard 3 (`city.is.besieged`) all 220 remaining. Other stops include hidden evidence, errors, repeat limits, chance, and a group below its size threshold.

**Skipped checks in this batch** gives cutoffs and reasons. **Selected edition** lists printed articles with their templates, rules, subjects, and importance, plus scores when available. If coverage exists, it also shows the strongest candidates that missed the issue and the lowest printed score.

## Historical evidence-query verification

In browser mode **Inspect evidence only**, click **Inspect cutoff** under **Evidence at the current cutoff** to see permitted values, source turns, and row IDs without advancing. Compare the source date to the cutoff and check that each event has the expected participants. Projection can leave out fields the receiver cannot use. A field may also be absent if the query cannot match it to another row or if visible history has a gap. A civilization's last national summary can remain after elimination. A capture or raze by the cutoff can retire an older city observation even if the event falls outside the reporting window. Check the reported lifecycle limitations for unresolved coordinates or uncertain ordering within a turn. See [evidence and visibility](triggers/facts.md#evidence-the-facts-rely-on).

### Replaying private espionage reports

Replay the same turns separately as the spy's owner and the defender. Use the [probe catalogue](triggers/examples.md#probe-catalogue-examples) and compare the same operation in both audits, or inspect the evidence directly. The owner can infer a technology from a matching gain. The defender uses its own evidence and can name the source only if the spy was identified or killed. See the [event facts](triggers/facts.md#event) for the matching rules.

### Replaying front reports and ship launches

With the [probe catalogue](triggers/examples.md#probe-catalogue-examples), check cutoffs with a known tactical zone and a naval unit completion. A front report cites a dated zone observation. A launch cites the training, earlier creation on the same turn, and city observations. A purchase cannot qualify. See [tactical observations](triggers/facts.md#tactical-observations) and [inferred city facts](triggers/facts.md#inferred-city-facts).

## Source, storage, and API

[Evidence queries](../../../../../mcp-server/src/newspaper/evidence/queries.ts) read dated rows and [projection](../../../../../mcp-server/src/newspaper/evidence/projection.ts) filters access and fields. Replay opens the source read-only; the [MCP tool](../../../../../mcp-server/src/tools/knowledge/get-newspaper-evidence.ts) uses the same query and requires a cutoff before the current game turn. [Editorial coverage](../../../../../vox-agents/src/newspaper/editorial/coverage.ts) records rule stops, template matches, and candidate outcomes, then summarizes the saved checks.

The [replay session](../../../../../vox-agents/src/newspaper/replay/session.ts) serializes requests; the [replay store adapter](../../../../../vox-agents/src/newspaper/replay/store.ts) validates checkpoints. The separate [MCP replay store](../../../../../mcp-server/src/newspaper/archive/replay-store.ts) commits each checkpoint, coverage, and any issue and its evidence in one transaction. Votes and preferences update the checkpoint without advancing it. Failed reads or writes leave the cursor unchanged. Resume after a concurrent write conflict. Use CLI audits for full decisions. See [catalogue and projection checks](triggers/overview.md#verify-changes) and [reader and export tests](../reader/renderer.md#run-the-tests).

The [loopback routes](../../../../../vox-agents/src/newspaper/replay/http.ts) are under `/api/newspaper/replay`. **Scope** is the run ID (`runId`) and receiving player (`receiverPlayerID`). A scope that names a different run or receiver returns HTTP 409.

| Endpoint | Purpose and scope |
| --- | --- |
| `GET /`, `PUT /`, `GET /latest-recording` | Read session state, configure replay, or find the latest recording. |
| `POST /evidence` | Read the current cutoff without advancing. May include scope in the body. |
| `POST /advance` | Advance one check. A publication run requires scope in the body. Use `?view=summary` to omit full evidence and decisions. |
| `GET /issues`, `GET /issues/:issueId`, `GET /coverage`, `GET /coverage/:turn` | List or read saved issues, or read coverage for the run or a single check. Single check coverage includes candidate outcomes and scores. Scope fields are optional query parameters. |
| `PUT /votes`, `PUT /preferences` | Save an article vote or publication preferences. Both require scope in the body. |
