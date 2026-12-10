# Implementation map

This page lists what each module owns: its documentation, its tests and fixtures, and its code and configuration. Sloth's upkeep rules point here so the long path lists live in the repository and stay current as paths move.

A more specific path wins over a broader folder. For example, `vox-agents/src/agents/models/` belongs to model providers even though `vox-agents/src/agents/` belongs to the agent framework.

A test helper or fixture that two modules' tests import belongs in `vox-agents/tests/helpers/`, or for the MCP server in `mcp-server/tests/fixtures/` or beside `mcp-server/tests/mock/helpers.ts`, not in one module's folder.

No module owns the paths below. Leave them alone:

- Plans, versions and images: `docs/plans/`, `docs/versions/`, `docs/images/`.
- Root files: `LICENSE.md` and `AGENTS.md` files.
- Skills and tool settings: `.agents/` and `.claude/`.
- Generated pages: `bridge-service/docs/api/`, `mcp-server/docs/api/`, `vox-agents/docs/api/`, `mcp-server/docs/events/json/`, `mcp-server/docs/events/md/` and `mcp-server/docs/database/json/`.
- Prompts: `vox-agents/prompts/` and prompt text in code.
- Newspaper article copy: headlines, bylines and bodies in `vox-agents/newspaper/templates/`.
- Generated files: `package-lock.json` files, `vox-agents/cache/mcp-tools.json`, `mcp-server/docs/events/game-events-summary.json`, `mcp-server/docs/events/lua-events-summary.json` and the generated declarations in `mcp-server/src/database/`.
- Vendored code, fonts, artwork and packaged binaries: `vox-agents/vendor/`, font files, artwork and packaged binaries.
- The `civ5-dll/` source and build files. The civ5-dll module below owns its documentation pages.

## civ5-mod

- **Docs:** `docs/developers/civ5-mod/`, `civ5-mod/docs/`.
- **Tests and fixtures:** `civ5-mod/Lua/VoxDeorumTest.lua`, `civ5-mod/UI/Deals/VoxDeorumDealScreenMock.lua`, `civ5-mod/UI/Diplomacy/VoxDeorumDiploPanelMock.lua`.
- **Code and configuration:** `civ5-mod/` except `civ5-mod/UI/Newspaper/`, `civ5-mod/docs/` and the three test files above.

## bridge-service

- **Docs:** `docs/developers/bridge-service/`, `bridge-service/README.md`, and the pages directly in `bridge-service/docs/`: `api-reference.md`, `event-pipe.md`, `message-types.md`, `protocol.md`.
- **Tests and fixtures:** `bridge-service/tests/`, `bridge-service/vitest.config.ts`.
- **Code and configuration:** `bridge-service/src/`, `bridge-service/scripts/`, `bridge-service/examples/`, and `.eslintrc.json`, `config.json`, `package.json`, `tsconfig.json`, `typedoc.json` in `bridge-service/`.

## mcp tools

- **Docs:** `docs/developers/mcp-server/overview.md`, `docs/developers/mcp-server/tools.md`, `docs/developers/mcp-server/configuration.md`, `docs/developers/mcp-server/bridge.md`, `docs/developers/mcp-server/influence.md`, `mcp-server/README.md`, `mcp-server/docs/tactical-ai-influence.md`, `mcp-server/docs/diplomacy/`, `mcp-server/docs/flavors/`, `mcp-server/docs/influence/`.
- **Tests and fixtures:** `mcp-server/tests/mock/actions/`, `mcp-server/tests/mock/bridge/`, `mcp-server/tests/mock/diplomacy/`, `mcp-server/tests/mock/general/`, `mcp-server/tests/mock/http/`, `mcp-server/tests/mock/server/`, `mcp-server/tests/mock/utils/`, `mcp-server/tests/mock/helpers.ts`, `mcp-server/tests/mock/tool-client.ts`, `mcp-server/tests/real/client.test.ts`, `mcp-server/tests/real/tools/actions/`, `mcp-server/tests/real/tools/general/`, `mcp-server/tests/fixtures/server-process.ts`, `mcp-server/tests/fixtures/start-bridge.ts`, `mcp-server/tests/fixtures/start-source-stdio.ts`, `mcp-server/tests/setup.ts`, `mcp-server/tests/real.setup.ts`, `mcp-server/tests/real-source-bootstrap.ts`, `mcp-server/vitest.config.ts`.
- **Code and configuration:** `mcp-server/src/bridge/`, `mcp-server/src/diplomacy/`, `mcp-server/src/utils/`, the files directly in `mcp-server/src/`, `mcp-server/src/tools/actions/`, `mcp-server/src/tools/base.ts`, `mcp-server/src/tools/index.ts`, `mcp-server/src/tools/general/` except `search-database.ts`, `mcp-server/src/tools/abstract/` except `database-query.ts`, `mcp-server/src/tools/knowledge/inspect-deal.ts`, `mcp-server/src/tools/knowledge/read-transcript.ts`, `mcp-server/lua/inspect-deal.lua`, `mcp-server/lua/post-notification.lua`, and `.eslintrc.json`, `config.json`, `package.json`, `tsconfig.json`, `typedoc.json` in `mcp-server/`.

## mcp knowledge

- **Docs:** `docs/developers/mcp-server/knowledge/`.
- **Tests and fixtures:** `mcp-server/tests/mock/knowledge/`, `mcp-server/tests/real/tools/knowledge/`, `mcp-server/tests/fixtures/knowledge.ts`.
- **Code and configuration:** `mcp-server/src/knowledge/` except `mcp-server/src/knowledge/schema/events/`, `mcp-server/src/tools/knowledge/` except `inspect-deal.ts`, `read-transcript.ts`, `get-newspaper-evidence.ts` and `newspaper-publication.ts`, and `mcp-server/lua/` except `inspect-deal.lua`, `post-notification.lua` and `get-table-checksums.lua`.

## mcp knowledge schemas

- **Docs:** `docs/developers/mcp-server/schemas/`, `mcp-server/docs/events/prompt.md`.
- **Tests and fixtures:** `mcp-server/tests/mock/schemas/`.
- **Code and configuration:** `mcp-server/src/knowledge/schema/events/`, `mcp-server/scripts/events/`, `mcp-server/docs/events/extract-cpp-callhooks.js`, `mcp-server/docs/events/extract-lua-callhooks.js`, `mcp-server/docs/strategies/event-categories.json`.

## mcp database

- **Docs:** `docs/developers/mcp-server/database/`.
- **Tests and fixtures:** `mcp-server/tests/mock/database/`, `mcp-server/tests/mock/databases/`, `mcp-server/tests/mock/tools/`, `mcp-server/tests/real/database/`, `mcp-server/tests/real/tools/databases/`, `mcp-server/tests/fixtures/game-database.ts`.
- **Code and configuration:** `mcp-server/src/database/`, `mcp-server/src/tools/databases/`, `mcp-server/src/tools/abstract/database-query.ts`, `mcp-server/src/tools/general/search-database.ts`, `mcp-server/docs/database/export-schemas.js`, `mcp-server/docs/enums/transform-enums.js`, `mcp-server/lua/get-table-checksums.lua`, `mcp-server/docs/strategies/` except `event-categories.json`.

## newspaper editorial

- **Docs:** `docs/developers/vox-agents/newspaper/editorial/`, `docs/developers/vox-agents/newspaper/writing.md`.
- **Tests and fixtures:** `mcp-server/tests/newspaper/`, `vox-agents/tests/mock/newspaper/editorial/`, `vox-agents/tests/mock/newspaper/desk/`, `vox-agents/tests/mock/newspaper/live/`, `vox-agents/tests/mock/newspaper/replay/`, `vox-agents/tests/mock/newspaper/cli/`.
- **Code and configuration:** `mcp-server/src/newspaper/`, `mcp-server/src/tools/knowledge/get-newspaper-evidence.ts`, `mcp-server/src/tools/knowledge/newspaper-publication.ts`, `vox-agents/src/newspaper/editorial/`, `vox-agents/src/newspaper/desk/`, `vox-agents/src/newspaper/replay/`, `vox-agents/src/newspaper/console.ts`, `vox-agents/src/newspaper/live/` except `requests.ts`, `vox-agents/src/newspaper/cli/`: `event-frequency.ts`, `options.ts`, `replay.ts`, `unread-event-fields.ts`, `variant-audit.ts`; `vox-agents/src/newspaper/contracts/`: `archive.ts`, `coverage.ts`, `diplomacy.ts`, `publication.ts`, `replay.ts`, `style.ts`, `triggers.ts`; the JSON files directly in `vox-agents/newspaper/` (`civic-terms.json`, `constants.json`, `defaults.json`, `pages.json`, `root-templates.json`), `vox-agents/newspaper/mastheads/`, `vox-agents/newspaper/styles/`, `vox-agents/newspaper/triggers/`, `vox-agents/newspaper/probes/`, every field in `vox-agents/newspaper/templates/` except headlines, bylines and bodies, `vox-agents/trigger-names.txt`, and in `scripts/utilities/`: `audit-newspaper-designs.ts`, `audit-newspaper-variants.ts`, `export-newspaper-drafts.ts`, `export-newspaper-variant-briefs.ts`, `list-newspaper-triggers.mjs`, `sort-newspaper-triggers.mjs`.

## newspaper reader

- **Docs:** `docs/developers/vox-agents/newspaper/reader/`, `docs/players/newspaper.md`, `vox-agents/newspaper/public/assets/ASSETS.md`.
- **Tests and fixtures:** `vox-agents/tests/browser/newspaper/`, `vox-agents/tests/mock/newspaper/app/`, `vox-agents/tests/mock/newspaper/contracts/`, `vox-agents/tests/mock/newspaper/export/`, `vox-agents/tests/mock/newspaper/renderer/`, `scripts/tests/newspaper-reader.lua`.
- **Code and configuration:** `vox-agents/src/newspaper/renderer/`, `vox-agents/src/newspaper/export/`, `vox-agents/src/newspaper/application.ts`, `vox-agents/src/newspaper/design-assets-source.ts`, `vox-agents/src/newspaper/game-delivery.ts`, `vox-agents/src/newspaper/preview-console.ts`, `vox-agents/src/newspaper/live/requests.ts`, `vox-agents/src/newspaper/cli/`: `build.ts`, `preview.ts`, `render.ts`; `vox-agents/src/newspaper/contracts/`: `design.ts`, `issue-text.ts`, `issue.ts`, `reader.ts`, `render.ts`; `vox-agents/newspaper/src/`, `vox-agents/newspaper/designs/`, `vox-agents/newspaper/fixtures/`, `vox-agents/newspaper/index.html`, `vox-agents/newspaper/export.html`, `vox-agents/newspaper/vite.config.ts`, `vox-agents/tsconfig.newspaper.json`, `vox-agents/newspaper/public/assets/fonts.css`, `scripts/utilities/package-newspaper-sample.mjs`, `civ5-mod/UI/Newspaper/`.

## agent framework

- **Docs:** `docs/developers/vox-agents/overview.md`, `docs/developers/vox-agents/framework/`, `docs/developers/vox-agents/workspace/`.
- **Tests and fixtures:** `vox-agents/tests/helpers/`, `vox-agents/tests/setup.ts`, `vox-agents/tests/global-setup.ts`, `vox-agents/vitest.config.ts`, `vox-agents/tests/mock/agents/` except `vox-agents/tests/mock/agents/models/`, `vox-agents/tests/mock/context/`, `vox-agents/tests/mock/knowledge/`, `vox-agents/tests/mock/sections/`, `vox-agents/tests/mock/utils/`.
- **Code and configuration:** `vox-agents/src/agents/` except `vox-agents/src/agents/models/`, `vox-agents/src/knowledge/` except `database.ts`, `vox-agents/src/utils/` except `vox-agents/src/utils/debug/`, `vox-agents/src/types/` except `api.ts`, `chat.ts` and `web-chat.ts`, the files directly in `vox-agents/src/`, and directly in `vox-agents/`: `.env.default`, `.eslintrc.json`, `package.json`, `tsconfig.json`, `typedoc.json`.

## model providers

- **Docs:** `docs/developers/vox-agents/models/`.
- **Tests and fixtures:** `vox-agents/tests/mock/agents/models/`, `vox-agents/tests/live/claude-code/`.
- **Code and configuration:** `vox-agents/src/agents/models/`.

## strategists

- **Docs:** `docs/developers/vox-agents/agents/strategists/`.
- **Tests and fixtures:** `vox-agents/tests/mock/strategist/`, `vox-agents/tests/mock/game/`, `vox-agents/tests/mock/briefer/`, `vox-agents/tests/mock/analyst/`, `vox-agents/tests/mock/librarian/`, `vox-agents/tests/live/game/`, `vox-agents/tests/live/obs/`.
- **Code and configuration:** `vox-agents/src/strategist/`, `vox-agents/src/game/`, `vox-agents/src/briefer/`, `vox-agents/src/analyst/`, `vox-agents/src/librarian/`, `vox-agents/scripts/`.

## diplomacy agents

- **Docs:** `docs/developers/vox-agents/agents/diplomacy/`, `docs/developers/diplomacy.md`.
- **Tests and fixtures:** `vox-agents/tests/mock/diplomacy/`, `vox-agents/tests/mock/envoy/`, `vox-agents/tests/mock/telepathist/`.
- **Code and configuration:** `vox-agents/src/envoy/`, `vox-agents/src/diplomacy/`, `vox-agents/src/telepathist/`, `vox-agents/src/types/chat.ts`.

## oracle and archivist

- **Docs:** `docs/developers/vox-agents/agents/oracle-and-archivist/`.
- **Tests and fixtures:** `vox-agents/tests/mock/oracle/`, `vox-agents/tests/mock/archivist/`, `vox-agents/tests/mock/narrators/`.
- **Code and configuration:** `vox-agents/src/oracle/`, `vox-agents/src/archivist/`, `vox-agents/src/narrators/`, `vox-agents/src/knowledge/database.ts`.

## web api

- **Docs:** `docs/developers/vox-agents/web-api.md`.
- **Tests and fixtures:** `vox-agents/tests/mock/web/`.
- **Code and configuration:** `vox-agents/src/web/`, `vox-agents/src/types/api.ts`, `vox-agents/src/types/web-chat.ts`, `vox-agents/src/utils/debug/`.

## agents ui

- **Docs:** `docs/developers/vox-agents/ui.md`, `vox-agents/ui/README.md`.
- **Tests and fixtures:** `vox-agents/ui/tests/`, `vox-agents/ui/vitest.config.ts`, `vox-agents/ui/tsconfig.vitest.json`.
- **Code and configuration:** `vox-agents/ui/src/`, `vox-agents/ui/public/`, and directly in `vox-agents/ui/`: `env.d.ts`, `index.html`, `package.json`, `purgecss.config.cjs`, `purgecss.run.mjs`, `tsconfig.json`, `tsconfig.app.json`, `tsconfig.node.json`, `vite.config.ts`.

## distribution and release

- **Docs:** `docs/developers/distribution/`.
- **Tests and fixtures:** `scripts/upstream/update-dll-pin.test.mjs`, `mcp-server/tests/mock/maintenance/`.
- **Code and configuration:** `scripts/` except `scripts/tests/`, `scripts/upstream/update-dll-pin.test.mjs` and the newspaper scripts in `scripts/utilities/`; `.github/workflows/`, `.vscode/`, `patches/`, `package.json`, `version.json`, `release.txt`, `.gitattributes`, `.gitignore`, `.gitmodules`.

## civ5-dll unit ai

- **Docs:** `docs/developers/civ5-dll/unit-ai/`.
- **Tests and code:** none of its own.

## civ5-dll

- **Docs:** the pages directly in `docs/developers/civ5-dll/`: `building.md`, `connection.md`, `overview.md`, `upstream-contributions.md`, `vp-differences.md`.
- **Tests and code:** none of its own.

## guides

- **Docs:** `README.md`, `docs/README.md`, `docs/agents.md`, `docs/developers/architecture.md`, `docs/developers/protocol.md`, `docs/developers/testing.md`, `.github/ISSUE_TEMPLATE/`, and `docs/players/` except `docs/players/newspaper.md`.
- **Tests and code:** none of its own.
