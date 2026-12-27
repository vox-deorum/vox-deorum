# Architecture

Vox Deorum lets language-model agents play Civilization V. They make strategic decisions for AI civilizations and hold in-character conversations with the human player.

The game's rules engine and C++ AI keep running the civilizations. From the other side of a pipe, agents read the game and steer that AI.

This page is the map. It explains what each component is, how data flows between them, and why the stack is shaped this way. Each component also has its own folder under [developers/](.) with the full story.

## The stack at a glance

Five components connect the running game to a model. Each link speaks its own protocol, for the reasons under [Why the layers exist](#why-the-layers-exist).

```mermaid
flowchart TD
    G["Civ V client<br/>the game the player sees"] <-->|"VP64 proxy"| D["Community Patch DLL<br/>rules and built-in AI"]
    M["Civ 5 Mod<br/>turns the channel on"] -.-> D
    D <-->|"named pipe"| B["Bridge Service<br/>game as HTTP"]
    B <-->|"REST and events"| S["MCP Server<br/>game as tools"]
    S <-->|"MCP"| A["Vox Agents<br/>runs the agents"]
    A <-->|"provider API"| L["LLM<br/>decides and talks"]
```

## The five components

### Community Patch DLL: the game layer

The [civ5-dll](civ5-dll/overview.md) is a modified VP64 build of the **Community Patch + Vox Populi** gamecore, the open-source C++ that replaces Civ V's rules engine and built-in AI.

Vox Deorum adds a **connection service** (`CvConnectionService`) to the gamecore. It exposes game state and events, accepts Lua calls and lets external decisions stand in for the built-in AI. In live play the bridge connects to this service in `VP64Server.exe`. The standalone server loads the same gamecore without the Civ V client or proxy.

The gamecore is strict about _when_ its state may change, so the service does all its pipe I/O on a background thread and only acts on messages at safe points. See [civ5-dll/connection.md](civ5-dll/connection.md).

### Civ 5 Mod: the switch that arms it

The modified DLL ships with its outside channel **dormant**. The [civ5-mod](civ5-mod/overview.md), a small Lua/SQL/XML package published as "(5) Vox Deorum", turns it on. Activating it enables the gamecore options for the named-pipe channel and the game-event stream. Without the mod loaded, the connection service has nothing to do.

The mod also registers a reproducible research map script and ships the in-game surfaces for human control, diplomacy, deals and the newspaper, and an observer addin that forwards render-time UI events back out. See [civ5-mod/lua-hooks.md](civ5-mod/lua-hooks.md).

### Bridge Service: the translator

The [bridge-service](bridge-service/overview.md) is a small Node.js/TypeScript service. It connects to the DLL as the **sole client** of its pipe and re-exposes everything as a REST API plus a real-time event stream.

It carries three kinds of traffic:

- **Calls into the game:** run Lua, invoke a registered function.
- **Calls out of the game:** game Lua invoking a registered external HTTP endpoint.
- **Events out of the game:** the live turn-by-turn feed, fanned out over Server-Sent Events or a second named pipe.

On top of message passing, the bridge also **paces** the game. It pauses specific players so an agent can take their turn, and throttles AI turns for media capture. See [bridge-service/connection.md](bridge-service/connection.md) and [bridge-service/lua.md](bridge-service/lua.md).

### MCP Server: the game as tools

The [mcp-server](mcp-server/overview.md) is the bridge's primary consumer and the point where the AI side meets the game. It exposes Civ V's state and controls as [Model Context Protocol](https://modelcontextprotocol.io) tools registered in `mcp-server/src/tools/index.ts`, covering questions like "what can this player research?" and actions like "set this civ's grand strategy to conquest".

The tools draw on three sources:

- **Knowledge store:** a per-game SQLite database, filled from the event stream and state snapshots taken at turn ends, filtered by what each player can see.
- **Game database:** Civ V's own rules data.
- **Bridge integration:** a queue that batches Lua calls into the live game and consumes its events.

Action tools also _steer_ the built-in AI through flavors, strategies, personas, relationships, and research and policy picks. Persona and relationship changes can affect civilizations the caller does not control. See [mcp-server/tools.md](mcp-server/tools.md), [influence](mcp-server/influence.md), [MCP knowledge](mcp-server/knowledge/overview.md), and [mcp-server/bridge.md](mcp-server/bridge.md).

### Vox Agents: where the LLMs live

The [vox-agents](vox-agents/overview.md) framework is the top of the stack: TypeScript in which language-model agents actually play. Every agent extends a common `VoxAgent` base class, a bundle of lifecycle hooks. An execution context (`VoxContext`) holds the tool registry, reaches the game through the MCP client and runs each agent's step loop.

Concrete families build on that core:

- [strategists](vox-agents/agents/strategists/overview.md) make per-turn decisions for LLM-controlled civilizations.
- [envoys](vox-agents/agents/diplomacy/envoys.md) hold in-character conversations with the player.
- [support agents](vox-agents/agents/strategists/support-agents.md) do delegated work.
- The [telepathist](vox-agents/agents/diplomacy/telepathist.md), [oracle](vox-agents/agents/oracle-and-archivist/oracle.md), and [archivist](vox-agents/agents/oracle-and-archivist/archivist.md) handle post-game analysis, counterfactual replay, and episode extraction.

The framework is provider-agnostic (OpenAI, Anthropic, Google, AWS Bedrock, OpenRouter, Claude Code, Codex and OpenAI-compatible endpoints, among others) with per-agent model assignment. A [Vue web UI](vox-agents/ui.md) ships alongside it for driving and watching sessions.

## How data flows

The [protocol](protocol.md) page traces these step by step.

**Down: an agent reads or acts.** An agent calls an MCP tool. Static rules data comes from the MCP server's game database and recorded observations from its knowledge store. Only a live read or an action goes further: it becomes a Lua call through the bridge and down the pipe, the DLL runs it at a safe point, and the result returns the same way.

**Up: the game reports what happened.** The DLL emits a continuous event stream and the bridge fans it out. The MCP server validates and stores the events, then notifies connected agents of the ones they act on, such as a finished turn. Agents react as turns happen instead of polling.

**Pacing ties the two together.** When an LLM-controlled player's turn ends, the agent framework has the bridge pause that player and checks whether a decision is due. If the pause is still active when that player's next turn comes, the game holds there. The MCP server also pauses the whole game when its Lua queue backs up, so the game [waits for the AI side](protocol.md#pacing-pausing-the-game-for-a-decision).

## Why the layers exist

Each boundary earns its keep.

| Boundary | Protocol | Why it exists |
| --- | --- | --- |
| Game ↔ DLL | VP64 proxy | The 32-bit Civ V client loads the proxy, which forwards gamecore calls to the x64 DLL in `VP64Server.exe`. |
| DLL ↔ Bridge | named pipe | The gamecore owns one private channel and the bridge is its sole client, so nothing above needs to know the pipe exists. [Loopback TCP](bridge-service/connection.md#loopback-tcp) lets a native Linux bridge drive a game under Wine. It assumes trusted local processes: the [instance-name check](bridge-service/connection.md#pairing-check) prevents accidental mismatches but does not authenticate the client. |
| Bridge ↔ MCP | REST, and SSE or an event pipe | Ordinary HTTP and an event stream decouple the AI side from the DLL's channel and the game's lifecycle. The bridge reconnects to the game on its own and replays lost registrations, so the MCP server sees a stable service even as the game restarts. |
| MCP ↔ Agents | MCP over HTTP or stdio | LLM agents already speak Model Context Protocol, so any MCP-capable agent and any provider's model can drive the game. The knowledge store gives them a queryable memory the game itself does not keep. |
| Agents → LLM | provider API | Strategy, conversation and analysis are prompt-and-model concerns with their own lifecycle: sessions, tracing, batching, replay. A separate agent layer lets one tool surface serve many different agents. |

The boundaries also let each component run and restart on its own: the bridge reconnects to a restarted game, the MCP server to a restarted bridge, and Vox Agents to a restarted MCP server. [Every link reconnects](protocol.md#resilience-every-link-reconnects) has the details and what a restart loses.

## Where to go next

- [Setup](distribution/setup.md) builds the stack from source and runs it end to end.
- [Protocol](protocol.md) walks the full message path, layer by layer.
- [Diplomacy](diplomacy.md) follows one interactive round trip across every component, from the game's diplomacy screen to the model and back.
- The [documentation index](../README.md) lists every guide.
