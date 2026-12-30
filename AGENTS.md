# AGENTS.md

Stage, commit, or create branches only when the owner asks or your Sloth role's instructions say to. Changes someone else staged are the human reviewer's work. Ask a question with a clear description and an example. Do not use asynchronous question tools.

## Project Overview

Vox Deorum (VD, do not use Vox alone) is LLM-enhanced AI for Civilization V, built on the Community Patch framework.

```
Civ 5 ↔ DLL ↔ Bridge Service ↔ MCP Server ↔ Vox Agents → LLM
     (Named Pipe) (REST/SSE)    (MCP/HTTP)     (LLMs)
```

The system is made up of five components:

| Component | Directory | What it does |
| --- | --- | --- |
| Community Patch DLL | `civ5-dll/` | C++ DLL with named pipe IPC. |
| Bridge Service | `bridge-service/` | REST/SSE bridge between Civ V and the AI. |
| MCP Server | `mcp-server/` | MCP tools plus SQLite game data access (Kysely). |
| Vox Agents | `vox-agents/` | LLM-powered strategic AI framework. |
| Civ 5 Mod | `civ5-mod/` | Lua hooks and UI for game integration. |

Read a component's `AGENTS.md` when working in that directory, and the [documentation guide](docs/agents.md) when writing docs.

## Build and Release Commands

- npm workspaces: run `npm install` and `npm install <pkg>` from the repository root. Root commands for full validation are `npm run build:all` and `npm run test:all`.
- For one mock test, use the workspace script from the repo root: `npm run test:mock -w vox-agents -- tests/mock/newspaper/editorial/rules/diplomacy.test.ts`. In Sloth use `sloth run vox-agents-mock-file --slot "file=<absolute path in this copy>"` (also `mcp-mock-file` and `bridge-mock-file`). See [Running the tests](docs/developers/testing.md#running-the-tests).
- From `civ5-dll/`, run `.\build_vd.cmd` for the Debug x64 gamecore and standalone server. For targeted checks use `--dll` for gamecore changes or `--server` for server changes with matching DLL outputs. Add `--release` for PGO. Deploy only when requested: `--deploy` replaces live code, `--deploy --assets` also copies gameplay and UI. See [building](docs/developers/civ5-dll/building.md).
- In Sloth, use `sloth run vd-build` or `sloth run vd-build-release` for both targets. For the DLL alone use `sloth run vd-build-dll` or `sloth run vd-build-dll-release`. Builds can run in parallel across copies. Within one copy, wait for a build of the same configuration to finish before starting another, including DLL-only builds.
- For live gameplay checks, default to the [isolated Windows headless launcher](docs/developers/testing.md#isolated-windows-headless-checks) in a separate checkout. In Sloth, use `sloth run vd-isolated-launcher` for fake services or `sloth run vd-build-release` then `sloth run vd-isolated-headless` for a real built-in AI game. Run checks in parallel only across separate copies. Finish builds before launching in the same copy. Never fall back to a running desktop game or deploy for these checks.
- Release notes: read `release.txt` for the last version tag, then run `git log <tag>..HEAD --oneline --no-merges` and `git diff --stat <tag>..HEAD`. Write short grouped bullets, without a top-level title, to `out/release-notes.md` (gitignored) and don't commit anything. Then tell the human to edit that file and run `npm run release -- <patch|minor|major|none>` (add `--dry-run` to test). Don't run the release yourself unless asked.

## Rules

- Keep local experiment results and hand-edited inputs in `out/`. Use `temp/` for disposable builds, exports, test runs, scratch files and their logs. Preserve the existing game archives and telemetry locations. See [local cleanup](docs/developers/civ5-dll/building.md#local-cleanup).
- Prefer simple implementations with only the abstractions and guardrails the task needs.
- ESM everywhere: all TS modules use `"type": "module"` with `.js` import extensions.
- Keep workspace `package.json` files minimal.
- Vitest for all TypeScript testing. Test behavior and contracts, not exact prompt, documentation or message wording.
- Winston logger only: never use `console.log/error/warn` in production code (it is fine in tests).
- camelCase for exported constants (for example, `export const apiKeyFields`).
- Comment every function with its purpose.
- Use the `// Vox Deorum:` prefix for Vox Populi/Community Patch modifications outside CvConnectionService, except for backported code.
- Update docs alongside a change to behavior, configuration or setup, and create documentation only when the task requires it. Component `docs/` folders hold only component-specific reference material; add no other markdown inside components.

## Writing

Write plainly in docs, comments, commit messages, release notes and reports. Give a concrete example when it helps, and use a list, table or diagram where it is clearer than prose. A report to the owner also needs context, since he does not remember every project detail. Use established terms instead of invented shorthand. Do not use em dashes or defensive framing such as "this is X, not Y." Shorten or restructure a page that revisions have bloated.
