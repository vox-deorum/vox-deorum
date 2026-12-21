import { defineConfig } from 'vitest/config'
import { createTestTelemetryPath } from './tests/helpers/telemetry-test-dir.js'

// Unified convention. The tier selects which tests/<tier>/** directory runs:
//   mock (default) — MCP client replaced in-process via vi.mock of the mcp-client
//                    seam; no server, bridge, or game.
//   real           — reserved for a future out-of-process tier (real MCP client ->
//                    real mcp-server -> mock-DLL bridge). It is not wired yet, so
//                    `test:real` is a clean no-op (--passWithNoTests). In-process
//                    web server coverage lives in tests/mock/web/server.test.ts.
//   live/game      — real Civilization V via VoxCivilization (run by test:game).
//   live/obs       — real OBS Studio (run by test:obs).
//   live/claude-code — the real Claude Code CLI (run by test:claude-code).
//   browser/newspaper: reader and export in an installed browser (run by test:newspaper:browser).
// The live tiers are gated inside their own spec files on TEST_TIER, so their specs run
// only when TEST_TIER names the tier, from a dedicated script or an inherited value.
// Each test script sets TEST_TIER for the tier it targets. Bare Vitest reads an
// explicit TEST_TIER and otherwise defaults to mock, so the mock tier and its socket
// guard load unless a script or an explicit run selects another tier.
const tier = process.env.TEST_TIER || 'mock'

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    include: [`tests/${tier}/**/*.test.ts`],
    setupFiles: tier === 'mock' ? ['./tests/mock-isolation.mjs', './tests/setup.ts'] : ['./tests/setup.ts'],
    sequence: { setupFiles: 'list' },
    // Redirect all test telemetry to an isolated temp dir so test-created
    // VoxContext databases never pollute the real `telemetry/` directory (the
    // "Past Games" UI). Applied before any source module loads, so config.ts
    // picks it up as `config.telemetryDir`. The dir is wiped by global-setup.ts.
    // An explicit game data mod list from the developer's shell would change every fixture
    // build, so tests start in desktop mode and set VD_GAMEDATA_MODS where they need it.
    env: { TELEMETRY_DIR: createTestTelemetryPath(), VD_SKIP_ENV_FILE: '1', VD_GAMEDATA_MODS: '' },
    globalSetup: ['./tests/global-setup.ts'],
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text', 'lcov', 'html']
    },
    testTimeout: 15000, // Extended timeout for IPC operations
    hookTimeout: 15000, // Extended timeout for setup/teardown
    retry: process.env.CI ? 1 : 0, // Retry once in CI for flaky IPC tests
    // Run tests sequentially when using mock DLLs to avoid parallel execution issues
    // Mock DLL server uses a single IPC connection that can't handle concurrent tests
    // One worker runs test files sequentially; each file still gets fresh modules.
    pool: 'forks',
    maxWorkers: 1
  }
})
