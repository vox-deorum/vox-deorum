import { defineConfig } from 'vitest/config'

// Three tiers, chosen by the npm scripts:
// - mock (default): tests/mock/** and tests/newspaper/** need no bridge or game. Tools run against in-memory
//   stores, and a few suites start the source server over real HTTP and stdio with external managers stubbed.
// - mock-bridge (TEST_TIER=mock-bridge): tests/mock-bridge/** boots the source MCP server against a separate
//   Bridge Service on a mock DLL (tests/mock-bridge/global-setup.ts) with a controlled database and knowledge.
// - real (USE_MOCK=false, through scripts/tests/real-tier.mjs): tests/real/** runs against a private headless
//   game that scripts/tests/real-tier-game.ts starts beside the Windows service owner's Bridge Service.
const tier = process.env.USE_MOCK === 'false' ? 'real' : process.env.TEST_TIER === 'mock-bridge' ? 'mock-bridge' : 'mock'
const tierSettings = {
  mock: {
    include: ['tests/mock/**/*.test.ts', 'tests/newspaper/**/*.test.ts'],
    setupFiles: ['./tests/mock.setup.ts'],
    globalSetup: [],
    testTimeout: 15000,
    hookTimeout: 30000,
  },
  'mock-bridge': {
    include: ['tests/mock-bridge/**/*.test.ts'],
    setupFiles: ['./tests/mock-bridge/setup.ts'],
    globalSetup: ['./tests/mock-bridge/global-setup.ts'],
    testTimeout: 15000,
    hookTimeout: 30000, // Bridge spawn can take a while
  },
  real: {
    include: ['tests/real/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
    globalSetup: ['../scripts/tests/real-tier-game.ts'],
    testTimeout: 60000, // Live game queries
    hookTimeout: 240000, // A stdio MCP Server binds the game for each file
  },
}[tier]

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    ...tierSettings,
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text', 'lcov', 'html']
    },
    retry: process.env.CI ? 1 : 0,
    // One worker runs test files sequentially; each file still gets fresh modules.
    pool: 'forks',
    maxWorkers: 1
  }
})
