# Vox Deorum Documentation

Vox Deorum lets you play Civilization V against opponents powered by large language models. This is the documentation index. Pick the door that fits you.

## I want to play

Start with **[Getting Started](players/getting-started.md)** for prerequisites, the installer, and your first launch. From there:

- **[Playing](players/playing.md)** covers what the AI does and how to use interactive diplomacy
- **[Newspaper](players/newspaper.md)** covers reading your paper, what makes the front page, and examples from a recorded game
- **[Configuration](players/configuration.md)** covers API keys, choosing LLM providers and models, and local models
- **[Replay](players/replay.md)** covers reviewing your finished games with the Vox Deorum Replayer
- **[Troubleshooting](players/troubleshooting.md)** covers common problems and fixes

## I want to develop

Start with **[Architecture](developers/architecture.md)**: the components, how data flows between them, and why each layer exists. From there:

- **[Setup](developers/distribution/setup.md)** covers building from source: toolchain, submodules, build and test commands
- **[Protocol](developers/protocol.md)** covers how messages flow end to end (DLL ↔ bridge ↔ MCP ↔ agents)
- **[Diplomacy](developers/diplomacy.md)** follows one interactive negotiation across every component
- **[Testing](developers/testing.md)** covers the test tiers, how to run and write tests, the headless game checks, and the pre-submit checklist
- **[Operations](developers/distribution/operations.md)** covers the maintenance scripts, log locations, and debugging a running stack
- **[Linux and WSL](developers/distribution/linux.md)** covers exporting one folder for headless self-play on Ubuntu or WSL2 under Wine
- **[Releasing](developers/distribution/releasing.md)** covers versioning, release notes, and the installer workflow
- **[Implementation map](developers/implementation-map.md)** lists each module's documentation, tests and code
- **[Documentation guide](agents.md)** covers how to write pages under `docs/` and regenerate the generated references

Each component has its own folder under [developers/](developers/): the [civ5-dll](developers/civ5-dll/), the [civ5-mod](developers/civ5-mod/), the [bridge-service](developers/bridge-service/), the [mcp-server](developers/mcp-server/), and [Vox Agents](developers/vox-agents/overview.md). Before pulling VP64 or VP32 changes into the DLL, read [who owns what in an upstream merge](developers/civ5-dll/merge-ownership.md).

The Vox Agents guides separate [editorial](developers/vox-agents/newspaper/editorial/overview.md) from [reading and delivery](developers/vox-agents/newspaper/reader/renderer.md), and the [Web API](developers/vox-agents/web-api.md) from the [dashboard](developers/vox-agents/ui.md).

## Release history

Changelogs for each release live in [versions/](versions/).
