/**
 * Start the real Bridge Service with deterministic raw Lua response behavior.
 * tests/mock-bridge/global-setup.ts spawns this with the port, host, pipe ID, and event pipe settings.
 */

import { createRequire } from 'node:module';

const mutexName = process.env.TEST_PAUSE_MUTEX_NAME;
if (process.env.NODE_ENV !== 'test' || !mutexName?.startsWith('vox-deorum-pause-test-')) {
  throw new Error('Mock-DLL bridge requires NODE_ENV=test and a separate test pause mutex');
}

if (process.platform === 'win32') {
  const native: typeof import('windows-mutex-prebuilt') = createRequire(import.meta.url)('windows-mutex-prebuilt');
  native.Mutex = new Proxy(native.Mutex, {
    /** Never let a regression in PauseManager open the live game's mutex. */
    construct(Target, [name]) {
      if (name !== mutexName) throw new Error('Mock-DLL bridge attempted to open a non-fixture mutex');
      return new Target(name);
    },
  });
}

/** Boot a mock DLL beneath the production bridge and serve hand-authored script results. */
async function main(): Promise<void> {
  const { createMockDLLServer } = await import('../../../bridge-service/tests/test-utils/mock-dll-server.js');
  const mockDLL = await createMockDLLServer({
    id: process.env.gamepipe_ID!,
    simulateDelay: false,
    autoEvents: false,
  });
  const scriptResults: Record<string, number> = {
    'return 2 + 3': 5,
    'return 10 * 5': 50,
    'return math.sqrt(16)': 4,
    'return 2^8': 256,
    'return (10 + 5) * 2': 30,
  };
  mockDLL.addLuaFunction('ExecuteScript', (script: string, target?: string) => {
    // Both real targets still share one Lua state, so the fixture echoes the
    // requested target to prove the bridge passed it through.
    if (script === 'return __target') return target ?? 'gameplay';
    if (script in scriptResults) return scriptResults[script];
    throw new Error('script is not included in the deterministic test fixture');
  });

  const { startServer } = await import('../../../bridge-service/src/index.js');
  await startServer();

  const shutdown = async () => {
    await mockDLL.stop();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.once('SIGBREAK', shutdown);
}

main().catch((error) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
});
