# Seat files

The `files` setting gives a seat's agents a place to read records and keep notes. When it is on, every agent of that seat that uses tools also gets a `bash` tool. The shell is simulated (just-bash): it has common text tools, `jq`, `sqlite3`, and `js-exec` for JavaScript, but no network or Python. It works the same on every provider.

With files on, a strategist can look back at earlier turns, keep its own notes between turns, and share notes across games.

```
/workspace/records     read-only    what the seat saw each turn
/workspace/game        notes        the seat's own notes for this game
/workspace/reference   read-only    game rules: techs, policies, buildings, projects, units, one file pair per era or policy branch
/workspace/shared/<n>  configurable notes kept across games and seats
/tmp                   scratch      shared by one player's agents for the game
```

## Turning it on

`FilesConfig` in `src/types/config.ts` defines the setting:

| Value | Meaning |
| --- | --- |
| `"read"` or `"write"` | Shorthand for game-folder access. |
| An object | `game` (access to the game folder, or `false` to leave it out), `shared` (named shared folders, each with its access), and `quota` (the step budget, default 20). |
| `false` | Off. |

Set it on the seat, the session config, or the root `vox-agents/config.json`, checked in that order. The first value wins and replaces lower levels completely, with no merging. Off is the default. `resolveSeatFiles` in `src/strategist/seats/seat-config.ts` resolves it the same way as `triage`.

An invalid value fails session preflight before the game launches, and the error names the config path.

The workspace needs Node 22.17.0 or newer (the repo requires 22.23.3). On older Node, a session with any files-enabled seat fails at start.

## The folders

`src/agents/workspace/player-workspace.ts` mounts the folders. Records, game notes, and the reference live in the seat's telemetry database. Shared folders and scratch files live under `<telemetryDir>/workspaces`.

| Folder | Access | Stored in | Lifetime |
| --- | --- | --- | --- |
| `/workspace/records` | Read-only | The seat's [workspace store](store.md) | The game |
| `/workspace/game` | The seat's `game` access | The seat's workspace store | The game |
| `/workspace/reference` | Read-only | The seat's workspace store, written before the first turn | The game |
| `/workspace/shared/<name>` | Per the `shared` setting | `shared/<name>/` | Across games and seats |
| `/tmp` | Read and write | `scratch/<gameID>-player-<playerID>/` | The game, shared by that player's agents, including concurrent ones |

Rules:

- Shared folder names use lowercase letters, digits, `-`, or `_`, and start with a letter or digit.
- Shared folders and `/tmp` are plain folders on disk. Nothing cleans them up.
- Anything written outside these folders is thrown away after each command.
- Read-only folders reject changes.
- Two seats in one game writing the same shared folder can pass information to each other. Use different names per seat, or read access, to avoid it.

### Guide files

Writable game and shared folders get an **`AGENTS.md` guide** for keeping useful notes. `workspaceGuide` in `src/agents/workspace/player-workspace.ts` supplies the default text.

| Lifecycle | Game guide | Shared guide |
| --- | --- | --- |
| Storage | Seat's workspace store | Shared folder on disk |
| Creation | A bash command opening a writable game folder seeds the default when missing and commits it with the command, unless cancelled. | First use of the workspace's disk mounts seeds the default when missing. |
| Editing | Agents edit it through bash. Players can export the store to read it. | Agents and players can edit it. |
| Existing content | Preserved | Preserved; an existing path is never overwritten. |
| Deletion | The next command restores the default if the folder is writable. | Seeding runs when disk mounts initialize, so deletion does not trigger restoration on every command. |
| Reload rewind | Follows store history; if missing afterward, the next command restores it. | Lives outside the store and is unaffected. |

Existing guides keep their text. Rules that may change, such as the journal and which notes load at run start, live in the [capability reminder](../models/middleware.md#capability-reminder).

### Game journal

`/workspace/game/journal.md` is an ordinary note file with two host behaviors, both in `src/agents/workspace/journal.ts`. Agents may use it or organize notes another way; the capability reminder suggests it as the simplest option.

- **Turn headings.** When a command appends to the journal and its turn is known, `PlayerWorkspace` adds a `### Turn N` heading unless the journal's last entry is already for that turn, and demotes headings of level 1 to 3 in the appended text to level 4. Turn headings inside fenced code blocks do not count. Rewrites, deletions, and appends without a turn are committed as written.
- **Journal window.** The notes message at the start of each run shows the newest whole entries that fit in 20,000 characters (`journalWindow`), always at least the newest one, followed by the number of older entries. A newest entry that alone is over 20,000 characters is shown alone with its heading and its newest text, marked as cut, so one long entry gets no more room than several short ones. Agents read older entries with `grep` or `sed`.

Players read the game notes, including the guide, by exporting the store (see [Reading the store from outside](store.md#reading-the-store-from-outside)).

## The bash tool

`src/agents/tools/bash-tool.ts` wraps the shell as a tool. `VoxAgent.getRunTools` adds `bash` to any agent whose `getActiveTools()` list is not empty. Runs that restrict their tools leave it out; for example, a telepathist answering a special message has no tools.

The tool description covers only shell mechanics: where each call starts, which commands exist, how files are written, how to calculate, and what a result contains.

While a command runs, just-bash wraps `process.env` for the whole process. The Claude Agent SDK overwrites its version on every query, so another seat could fail to start Claude Code during that command. We pin just-bash to 3.6.5 and apply [the upstream fix](https://github.com/vercel-labs/just-bash/pull/598) through `patches/just-bash+3.6.5.patch` at install time. Host writes work while sandbox writes stay blocked. When upgrading, remove the patch once `tests/mock/agents/workspace/bash-env.test.ts` passes against the unpatched release.

**JavaScript** runs through `js-exec` in just-bash's QuickJS sandbox, with a 64 MB memory limit and a 30-second timeout. Agents use it for calculations because `$(( ))` handles only whole numbers. Scripts see the same mounts through the `fs` module, so read-only folders still reject writes and note changes are committed like any other command. They cannot reach the real disk or the network. The tool description is the same for every seat; the records directions message lists mounted folders and permissions.

Each output stream is capped at 60,000 characters (`workspaceOutputLimit`), and a cut stream ends with a note on how to read the rest. The model receives the result as plain text: stdout first, then stderr and the exit code only when they are present. Telemetry keeps the full result object.

## Step budget

With files on, workspace work and the final decision share one budget of steps:

- `VoxAgent.stepLimit` raises the agent's `maxSteps` to `quota` (default 20), unless `maxSteps` is already higher.
- Every stop check ends the run through `reachedStepLimit` when the budget runs out.
- The closing reminder counts down the steps left for the final decision.

Each step is a full model call, while commands are cheap, so the prompts ask agents to run bash calls in parallel or as one combined script.

## What else changes with files on

| Feature | Page |
| --- | --- |
| The model gets a short reminder on keeping notes, the step budget, and reading large files. | [Capability reminder](../models/middleware.md#capability-reminder) |
| The records directions list the folders and explain the turn folders. A separate notes message shows the newest journal entries and the names of other recent notes. | [File mode](../framework/prompts.md#file-mode) |
| The records directions and the run's last initial message become cache anchors while the request has room for them. | [Caching](../framework/caching.md) |
| Old bash output is dropped when the request gets large, per the model's `continuityThreshold`. | [Compaction](../framework/compaction.md) |

File access never comes from CLI host tools. `hostTools` accepts only `Web` (see [Model configuration](../models/configuration.md#host-tools-for-cli-models)).
