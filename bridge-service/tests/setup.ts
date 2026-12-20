/**
 * Vitest setup file
 * Global test setup for Bridge Service tests
 */

import { beforeAll, afterAll } from 'vitest';
import { createTestMockDLL, MockDLLServer } from './test-utils/mock-dll-server.js';
import { configureMockBindings } from './test-utils/mock-bindings.js';

// Environment variable to switch between mock and real server
const USE_MOCK = process.env.USE_MOCK !== 'false';

// Set process environment for consistent test behavior before the app is imported.
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';

if (USE_MOCK) {
  configureMockBindings();
} else {
  delete process.env.TEST_PAUSE_MUTEX_NAME;
}

// Global mock server instance
let globalMockDLL: MockDLLServer | null = null;
type BridgeTestGlobalState = {
  activeSetupFiles: number;
  mockDLL: MockDLLServer | null;
  mockDLLStart: Promise<MockDLLServer> | null;
};

const globalState = (globalThis as typeof globalThis & {
  __bridgeServiceTestState?: BridgeTestGlobalState;
}).__bridgeServiceTestState ?? {
  activeSetupFiles: 0,
  mockDLL: null,
  mockDLLStart: null
};

(globalThis as typeof globalThis & {
  __bridgeServiceTestState: BridgeTestGlobalState;
}).__bridgeServiceTestState = globalState;

globalState.activeSetupFiles += 1;

// Set longer timeouts for integration tests involving IPC
beforeAll(async () => {
  console.log('🧪 Bridge Service Test Suite Starting');
  console.log(`📊 Using ${USE_MOCK ? 'MOCK' : 'REAL'} server mode`);
  
  if (USE_MOCK) {
    if (!globalState.mockDLL) {
      if (!globalState.mockDLLStart) {
        console.log(`🧪 Starting global mock DLL server on pipe ${process.env.gamepipe_ID}`);
        globalState.mockDLLStart = createTestMockDLL();
      }
      globalState.mockDLL = await globalState.mockDLLStart;
      globalState.mockDLLStart = null;
      console.log('✅ Global mock DLL server started');
    }
    globalMockDLL = globalState.mockDLL;
  } else {
    console.log('🎮 Using the real-tier run\'s private Bridge Service and headless game');
  }
}, 10000); // 10 second timeout for setup

afterAll(async () => {
  globalState.activeSetupFiles -= 1;
  if (globalState.activeSetupFiles <= 0 && globalState.mockDLL) {
    console.log('🛑 Stopping global mock DLL server');
    await globalState.mockDLL.stop();
    globalState.mockDLL = null;
    console.log('✅ Global mock DLL server stopped');
  }
  globalMockDLL = globalState.mockDLL;
  console.log('🏁 Bridge Service Test Suite Complete');
}, 10000); // 10 second timeout for cleanup

// Override process exit handlers for tests to prevent test runner crashes
process.removeAllListeners('uncaughtException');
process.removeAllListeners('unhandledRejection');

process.on('uncaughtException', (error) => {
  console.error('Test uncaught exception:', error);
  // Don't exit in tests
});

process.on('unhandledRejection', (reason) => {
  console.error('Test unhandled rejection:', reason);
  // Don't exit in tests
});

// Export global mock server instance for use in tests
export { globalMockDLL, USE_MOCK };
