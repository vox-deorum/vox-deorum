# Vox Agents: Overview

Vox Agents is the part of Vox Deorum where language models play Civilization V. It is a TypeScript framework that runs LLM agents, gives them the game as tools, and turns their answers into in-game decisions and conversations. Each player occupies a **seat**: a player slot in one game.

```
Vox Agents  ──(MCP tools)──►  MCP Server  ──►  Bridge  ──►  DLL  ──►  Civilization V
    │
    └──►  LLM providers (OpenAI, Anthropic, Codex, Claude Code, ...)
```

Vox Agents never talks to the game directly. It is an MCP client of the [MCP server](../mcp-server/overview.md): it calls tools to read the game and act on it, and it listens for notifications such as "a player finished a turn". The full message path is in [protocol.md](../protocol.md) and the component map is in [architecture.md](../architecture.md). Paths in these pages are relative to `vox-agents/` unless they say otherwise.

## What it does

| Job | Who does it | Read more |
| --- | --- | --- |
| Play a civilization, turn by turn | Strategists | [Strategists](agents/strategists/overview.md) |
| Chat with the player in character, and negotiate deals | Envoys (spokesperson, diplomat, negotiator) | [Envoys](agents/diplomacy/envoys.md) |
| Summarize the game, assess reports, look up rules | Support agents (briefers, analysts, librarians) | [Support agents](agents/strategists/support-agents.md) |
| Explain a finished game | Telepathist | [Telepathist](agents/diplomacy/telepathist.md) |
| Replay past turns with a changed prompt or model | Oracle | [Oracle](agents/oracle-and-archivist/oracle.md) |
| Turn finished games into searchable experience | Archivist | [Archivist](agents/oracle-and-archivist/archivist.md) |

## How the docs are organized

| Folder | What it covers |
| --- | --- |
| [framework/](framework/) | The core every agent runs on: agent base class, runs, sessions, request building, compaction, and observability. |
| [models/](models/) | Model registry, tiers and triage, provider middleware, evaluators, and the Codex proxy. |
| [workspace/](workspace/) | The optional per-seat file workspace: the `bash` tool, its folders, and the record and note store. |
| [agents/](agents/) | Each agent family. Strategists have their own subfolder. |
| [Web API](web-api.md) | Express routes and live updates. |
| [Portal](ui.md) | The pages players and developers use in the browser. |
| [Game capture](agents/strategists/recording.md) and [narration](agents/oracle-and-archivist/narration.md) | Recording games and assembling episodes. |
| [Newspaper editorial](newspaper/editorial/overview.md) | Authored stories, evidence, and publication. |
| [Newspaper reader](newspaper/reader/renderer.md) | Issue design, browser reading, rendering, and delivery to Civilization V. |

Suggested reading order:

1. [Agents](framework/agent-framework.md) and [Runs](framework/runs.md): how one agent call works.
2. [Strategists](agents/strategists/overview.md), the agents that play the game.
3. [Model configuration](models/configuration.md), to run with your own models.
4. [Observability](framework/observability.md), to see what an agent did.

## Source layout

| Folder | Holds |
| --- | --- |
| `src/agents/runtime/` | Shared agent execution: base class, context, runs, sessions, and registries. |
| `src/agents/` | Model providers and evaluation, MCP connections, tools, workspace, telemetry, configuration, and prompt assembly. |
| `src/game/` | Civilization V launch, settings, seating, and recording. |
| `src/strategist/` | Strategist agents, with session orchestration in `session/`, player seats in `seats/`, evaluators in `evaluator/`, and turn pacing in `pacing/`. |
| `src/diplomacy/` | Conversation transcripts, turn state, deals, and the in-game chat bridge. |
| `src/envoy/`, `src/briefer/`, `src/analyst/`, `src/librarian/` | The other live agent families. |
| `src/telepathist/`, `src/oracle/`, `src/archivist/`, `src/narrators/` | Post-game tools. |
| `src/knowledge/` | Game-state sections, records, reference data, knowledge database access, event and report filters, and episode retrieval. |
| `src/utils/` | Small shared helpers such as logging, guards, errors, and random values. |
| `src/web/` and `ui/` | The portal backend and the Vue app. |
| `src/newspaper/` and `newspaper/` | Newspaper publication and reader contracts, browser-safe renderer, Node export/cache delivery, local host, and DOM reader. |
| `prompts/` | System prompt templates. |
| `configs/` | Session configurations. |

Other references:

- `vox-agents/docs/api/` holds the generated TypeDoc reference.
- `vox-agents/AGENTS.md` holds contributor conventions (imports, logging, tests).
- [build and setup guide](../distribution/setup.md) and [testing.md](../testing.md) cover building and testing.
