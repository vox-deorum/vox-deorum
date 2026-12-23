# Read a recorded newspaper

Use the browser reader to open a recorded campaign and compare its published editions. **Mockups** shows sample issues while you try designs, layouts, and tints. **Recorded** runs editorial checks against a game knowledge database and keeps the resulting editions in a separate output file. For a missing story or a catalogue audit, continue with the [CLI and diagnostics](../editorial/replay.md).

## Open a recording in the browser reader

Install the [workspace dependencies](../../../distribution/setup.md) and run from the repository root:

```sh
npm run newspaper:preview
```

The command builds the MCP server and opens the source reader at [127.0.0.1:5600](http://127.0.0.1:5600/). It does not build the compiled reader. Press Ctrl+C in the terminal to stop the preview.

1. Switch to **Recorded** and open **Recording**. In **Recording database**, choose a full game knowledge database, such as a game archive under `mcp-server/archive/`. A blank path on an unconfigured first load can suggest the latest archive. A per-player telemetry database (`-player-<id>.db`) lacks the game evidence.
2. Enter the receiving **Player ID** (0 to 21) and the inclusive **First turn** and **Last turn**. Click **Generate**.
3. Use **Edition** to read a saved issue. At the end of a batch, the reader opens the latest edition if you have not changed the edition or reading position and focus is not in the paper or **Edition** picker. Article votes are saved for the run, and the next check can use them. **Design**, **Front page layout**, and **Tint** change only the current view: choose **As published** in the first two and **Design default** in **Tint** to restore the saved appearance.

On the normal Vox Deorum server, open `/newspaper/`. Both readers accept loopback requests only. To run the server from source, build the compiled reader before starting Vox Agents:

```sh
npm run build:newspaper
npm run dev -w vox-agents
```

Relative paths resolve from the host's working directory; the source preview uses the directory where you invoked npm.

## Stop, resume, or start fresh

| Action | What it does |
| --- | --- |
| **Stop after current check** / **Continue** | Finish the current check and pause, or continue the open run from its cursor. |
| **Save preferences** | Apply frequency and LLM preferences to future checks. Set a frequency and choose Yes or No for **Allow LLM when available**. The next cutoff follows the last check, even after a skip. The current editor still uses authored rules when LLM editing is requested and records that fallback. |
| **Resume** | Reopen a saved run after a server restart. Under **Recording > Saved run**, enter its run ID and output path with the original recording and player. Replay checks the recording's bytes and restores the saved catalogue, preferences, and schedule; the recording may be at a new path if its bytes match. If replay reports a different source, choose the matching recording. Choose **Continue** to advance. |
| **New run** / **Branch run** | Choose either in **Mode** to start with fresh publication history. **Branch from run ID** names the parent, which must belong to the same store, receiver, and recording bytes, and records the parent. A branch starts with the current catalogue. Use a new run after changing rules or templates; a resumed run keeps its saved catalogue. |

The browser generates the run ID for a new or branch run and shows it in **Run ID**. Use that field only to resume. Reloading the page and switching back to **Recorded** restores the active server session. After a restart, saved browser settings can prefill **Resume**, but do not resume by themselves.

## Set the reporting window

Each check reads up to a **cutoff**, the last game turn it can use. Replay starts at the first configured turn, advances by the publication frequency, and uses the inclusive final turn for the last check even if it falls between intervals. The **reporting period** starts at the first configured turn. After an issue prints, it starts on the following turn. For example, if turn 100 publishes and turn 105 skips, the check at turn 110 covers turns 101 through 110.

| Setting under **Recording > Advanced** | Effect |
| --- | --- |
| **Publication frequency (standard turns)** (default: catalogue, stock 5) | Interval between checks in standard pace turns; replay converts it to recorded turns. On Epic, the stock five becomes eight recorded turns. |
| **Comparison duration** (default: 10 recorded turns) | Lookback for comparison snapshots, in **Duration units**. History can reach before the first check, down to turn zero. Use zero to omit comparison snapshots. |
| **Duration units** (default: Recorded turns) | Unit for **Comparison duration** and **Evidence check interval**. Standard pace turns use the recording's pace. |
| **Speed multiplier override** | Used when the recording has no recognized pace. Without an override, replay assumes Standard and labels the assumption. |
| **Replay purpose** (default: Generate editions) | Choose **Inspect evidence only** to check evidence without a run ID or output file; **Inspect cutoff** reads it without advancing. Its event window starts after the preceding check. |
| **Evidence check interval** (default: 5 in the selected units) | Shown for **Inspect evidence only**. Follows **Duration units**. |

Replay writes editions to a separate output file and keeps the source recording read-only. By default it uses `temp/newspaper/replays-v<schema version>.sqlite` under the host's working directory. The versioned default leaves older output files alone. Opening an explicit file from an incompatible older version is refused, so use the default or a new path to regenerate. See [replay diagnostics](../editorial/replay.md#read-replay-diagnostics) to investigate missing stories or audit a catalogue change.
