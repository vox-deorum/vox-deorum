import { defineConfig } from 'vitest/config'

// Unified convention: tests/mock/** is the default (in-process mock DLL). npm run test:real runs
// tests/real/** through scripts/tests/real-tier.mjs, which sets USE_MOCK=false and starts the
// Windows service owner's private Bridge Service; scripts/tests/real-tier-game.ts then starts the headless game.
const useMock = process.env.USE_MOCK !== 'false'

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    include: [`tests/${useMock ? 'mock' : 'real'}/**/*.test.ts`],
    setupFiles: ['./tests/setup.ts'],
    globalSetup: useMock ? [] : ['../scripts/tests/real-tier-game.ts'],
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text', 'lcov', 'html']
    },
    testTimeout: useMock ? 15000 : 60000, // Extended timeout for IPC operations and live game calls
    hookTimeout: useMock ? 15000 : 60000, // Extended timeout for setup/teardown
    retry: process.env.CI ? 1 : 0, // Retry once in CI for flaky IPC tests
    // Run tests sequentially when using mock DLLs to avoid parallel execution issues
    // Mock DLL server uses a single IPC connection that can't handle concurrent tests
    // One worker runs test files sequentially; each file still gets fresh modules.
    pool: 'forks',
    maxWorkers: 1
  }
})
