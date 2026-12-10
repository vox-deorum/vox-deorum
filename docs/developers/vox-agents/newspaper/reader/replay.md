# Read a recorded newspaper

## Open a recording in the browser reader

Install the [workspace dependencies](../../../distribution/setup.md) and run from the repository root:

```sh
npm run newspaper:preview
```

The command builds MCP's queries and opens the source reader at [127.0.0.1:5600](http://127.0.0.1:5600/). Use **Mockups** to try designs, layouts, and tints. Press Ctrl+C in the terminal to stop the preview.

1. Switch to **Recorded** and open **Recording**. Choose a full MCP knowledge database, such as a game archive under `mcp-server/archive/`. The form can suggest the latest archive. A per-player telemetry database (`-player-<id>.db`) lacks the game evidence.
2. Enter the receiving **Player ID** (0 to 21) and the inclusive first and last turns. Click **Generate**.
3. Use **Edition** to read a saved issue. The batch opens the latest edition if you haven't changed or focused the selection. Appearance controls affect the current browser view; choose **As published** and **Design default** to restore the saved appearance.

On the normal Vox Deorum server, open `/newspaper/`. To run that server from source, build MCP and the reader before starting Vox Agents:

```sh
npm run build -w mcp-server
npm run build:newspaper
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

See [replay diagnostics](../editorial/replay.md#read-replay-diagnostics) to investigate missing stories or audit a catalogue change.
