# Telepathist

A telepathist lets you interrogate a finished game. Ask it why the AI built a settler on turn 45, or to show the full conversation behind a decision. It answers from the record every live game leaves behind: each agent's prompts, tool calls, decisions, and rationales are saved to a telemetry database (see [Observability](../../framework/observability.md)). The telepathist reads that record as if it had read the AI player's mind.

Telepathists are [envoys](envoys.md). They reuse the same chat-thread machinery, special messages, and streaming, but their context is a database on disk rather than a live game. The source lives in `src/telepathist/`.

## Two databases

`createTelepathistParameters()` (`src/telepathist/telepathist-parameters.ts`) opens two connections per analyzed game:

| Database | File | Access | Holds |
| --- | --- | --- | --- |
| Telemetry | `{gameID}-player-{playerID}.db` | read-only | The raw OpenTelemetry spans from the original run. Never modified. |
| Telepathist | `.telepathist.db` beside the recording or in private analysis storage | read-write | Everything the telepathist generates: per-turn summaries, phase summaries, and a content-hash cache of summarization calls so the same material is never summarized twice. |

When a private Windows launch opens an older recording, it keeps new analysis under `temp/instances/<id>/analysis/<source-folder-hash>/`. It copies the newest matching cache from beside the recording or from an inactive launch. For example, reopening the same seat after Q reuses the previous turn summaries without changing the original recording or its cache.

Setup also inspects the database to discover the available turns and the player's identity (civilization and leader), recovered from the recorded game-metadata tool output.

## Preparation: summarizing the game once

A conversation is only useful once the game has been digested. The first time a telepathist session opens, the UI sends the `{{{Initialize}}}` special message and the agent runs the preparation pipeline (`src/telepathist/preparation/`), streaming progress to the user as it goes.

The pipeline has two stages:

1. **Turn summaries.** For each turn without one, the pipeline reconstructs its situation and decisions through the query tools below, then asks the `Summarizer` for full and abstract summaries plus a short narrative. Turns run with bounded concurrency. Context overflow is recorded and can leave a turn unsummarized.
2. **Phase summaries.** Turn summaries are grouped into phases of roughly ten turns and summarized again, giving the bird's-eye arc of the game.

Phase summaries and the player's identity are injected into every conversation as standing context, so the agent always knows the shape of the game without a tool call. On later sessions against the same database, the pipeline finds its work already stored and skips straight to the greeting.

The console's `--prepare` flag runs only this pipeline and then exits. That is what the [archivist](../oracle-and-archivist/archivist.md) leans on for batch processing.

### The Summarizer

The **`Summarizer`** (`src/telepathist/summarizer.ts`) is a small, reusable, instruction-driven agent: text plus an instruction in, summary text out. It is shared by turn preparation, phase preparation, oversized tool results, and the archivist. Its caching wrapper checks the `summary_cache` table by content hash before spending tokens.

## The query tools

Three tools answer conversation-time questions. They are designed as zoom levels and built on a shared base class, `TelepathistTool` (`src/telepathist/telepathist-tool.ts`). The base class walks the recorded [span hierarchy](../../framework/observability.md#tracing) and copes with its awkward conventions: only the last root span of a repeated turn number counts, and fire-and-forget agents like the diplomatic analyst sit in detached traces, so they are found by turn and name rather than by trace. It also parses flexible turn input (`"30"`, `"10,20,30"`, `"30-50"`) and summarizes results too large to return verbatim.

| Tool | Zoom level | Returns |
| --- | --- | --- |
| `get-situation` | Wide | The world as the AI saw it (players, cities, military, resources), reconstructed from recorded knowledge-tool outputs when available. |
| `get-decision` | Medium | What the AI did and why: which agents ran, the options on the table, the reasoning, and each decision with its rationale. Calls the game rejected or that failed are left out, since they had no effect. For turn ranges it serves cached turn summaries first and digs into the detailed record only where needed. |
| `get-conversation-log` | Close | The full LLM conversation for a specified turn and agent, from system prompt through responses. Both inputs are required. |

For trimmed [decision report spans](../../framework/observability.md#tracing), Telepathist and the episode retriever read the matching game archive under `mcp-server/archive/` read-only. Detailed views, turn summaries and Archivist stories use the recorded player's exact turn end and events after the saved cursor through that checkpoint. The episode retriever recovers that turn's players, cities and victory progress reports from the same checkpoint. Without a matching archive and checkpoint, situation, option and episode source data are unavailable; the episode retriever reports that separately from a completed search with no matching episodes. Telemetry still supplies decisions and rationales, and older recordings with full reports remain readable on their own.

## The agents

Two agents run on top of these tools:

- **`talkative-telepathist`** (`src/telepathist/talkative-telepathist.ts`) is the conversational analyst, an in-character historian of the game who answers questions using the tools above.
- **`episode-retriever`** (`src/telepathist/episode-retriever.ts`) is a programmatic, no-LLM sibling. Give it a turn number and it fetches and formats similar historical cases from the [archivist's](../oracle-and-archivist/archivist.md) episode archive, a direct window into what the retrieval-augmented strategist would see.

## Running it

From `vox-agents/`, open a session against a telemetry database:

```bash
npm run telepathist -- -d <database>
```

Bare filenames resolve under `telemetry/`. Use `-a` to select a different agent, and `--prepare` to run summarization only.

The same experience is available in the dashboard. Create a chat with a database path instead of a live context, and the web backend builds the telepathist context, runs initialization with streamed progress, and chats over the same SSE channel. See [Web UI](../../ui.md).
