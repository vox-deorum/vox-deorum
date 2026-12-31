/** Tests for the isolated lifecycle manager for codex-openai-proxy. */

import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCodexProxyCommand,
  CodexProxyError,
  CodexProxyProbeTimeoutError,
  CodexProxyManager,
  codexProxyPreparingTimeout,
  getCodexProxyConfig,
  splitCodexProxyCommand,
} from '../../../../../src/agents/models/providers/codex-proxy.js';
import { executionTimeoutDefault } from '../../../../../src/utils/retry.js';
import { createFakeLogger } from '../../../../helpers/fake-logger.js';

/** Creates an alive child process double with the manager's small required surface. */
function createChild(pid = 42): any {
  const child = new EventEmitter() as any;
  child.pid = pid;
  child.exitCode = null;
  child.killed = false;
  child.stderr = new EventEmitter();
  child.kill = vi.fn(() => true);
  return child;
}

/** Produces a JSON response with the status used by the audited proxy endpoints. */
function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Builds a manager without global process hooks, real networking, or real subprocesses. */
function createManager(fetch: typeof globalThis.fetch, spawn = vi.fn(() => createChild()), extra: Record<string, unknown> = {}): CodexProxyManager {
  return new CodexProxyManager({
    env: {},
    fetch,
    spawn: spawn as any,
    delay: async () => undefined,
    registerShutdown: () => undefined,
    registerExit: () => undefined,
    makeDirectory: async () => undefined,
    logger: createFakeLogger() as any,
    openLoginUrl: async () => undefined,
    ...extra,
  });
}

/** Creates a clock that only the manager's own delays and the test move forward. */
function createClock() {
  const clock = {
    time: 0,
    now: () => clock.time,
    delay: async (milliseconds: number) => { clock.time += milliseconds; },
  };
  return clock;
}

describe('codex proxy command configuration', () => {
  it('should use the shared model execution timeout as its request deadline', () => {
    expect(getCodexProxyConfig({}).requestTimeoutMs).toBe(executionTimeoutDefault);
  });

  it('should append exactly the serve options without shell quoting', () => {
    const root = resolve('Temp & Files', 'vox');
    const config = getCodexProxyConfig({
      CODEX_PROXY_COMMAND: '"C:\\Program Files\\node\\npx.cmd" --yes proxy',
      CODEX_PROXY_ROOT: root,
      CODEX_PROXY_PORT: '9123',
      CODEX_PROXY_REQUEST_TIMEOUT: '31s',
      CODEX_PROXY_STARTUP_TIMEOUT: '4m',
    });
    expect(splitCodexProxyCommand(config.command)).toEqual(['C:\\Program Files\\node\\npx.cmd', '--yes', 'proxy']);
    expect(buildCodexProxyCommand(config)).toEqual({
      command: 'C:\\Program Files\\node\\npx.cmd',
      args: [
        '--yes', 'proxy', 'serve', '--root', root, '--port', '9123',
        '--log-level', 'info',
        '--login', 'device-code',
        '--request-timeout', '31000ms', '--shutdown-timeout', '10000ms',
      ],
    });
  });

  it('should raise the proxy log level only when Winston would keep debug records', () => {
    expect(getCodexProxyConfig({}).logLevel).toBe('info');
    expect(getCodexProxyConfig({ LOG_LEVEL: 'verbose' }).logLevel).toBe('info');
    expect(getCodexProxyConfig({ LOG_LEVEL: 'debug' }).logLevel).toBe('debug');
    expect(getCodexProxyConfig({ LOG_LEVEL: 'silly' }).logLevel).toBe('debug');
    expect(buildCodexProxyCommand(getCodexProxyConfig({ LOG_LEVEL: 'debug' })).args).toEqual(
      expect.arrayContaining(['--log-level', 'debug']),
    );
  });
});

describe('CodexProxyManager startup', () => {
  it('should register shutdown hooks only when the manager is first used', async () => {
    const registerShutdown = vi.fn();
    const registerExit = vi.fn();
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValue(response(200, { status: 'ready' }));
    const manager = createManager(fetch as any, vi.fn(() => createChild()), { registerShutdown, registerExit });

    expect(registerShutdown).not.toHaveBeenCalled();
    expect(registerExit).not.toHaveBeenCalled();
    await manager.ensureCodexProxy();
    expect(registerShutdown).toHaveBeenCalledTimes(1);
    expect(registerExit).toHaveBeenCalledTimes(1);
    await manager.ensureCodexProxy();
    expect(registerShutdown).toHaveBeenCalledTimes(1);
    expect(registerExit).toHaveBeenCalledTimes(1);
  });

  it('should share one owned startup across concurrent callers', async () => {
    const child = createChild();
    const spawn = vi.fn(() => child);
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValue(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn);

    await Promise.all([manager.ensureCodexProxy(), manager.ensureCodexProxy()]);

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(manager.state).toBe('ready');
  });

  it('should move past a responsive pre-existing listener onto the next free port', async () => {
    const spawn = vi.fn(() => createChild());
    const logger = createFakeLogger();
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(200, { status: 'ok', proxy_version: '0.2.0' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValue(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn, { logger });

    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][1]).toEqual(expect.arrayContaining(['--port', '8788']));
    expect(manager.activePort).toBe(8788);
    expect(manager.state).toBe('ready');
    expect(String(fetch.mock.calls[0][0])).toBe('http://127.0.0.1:8787/health');
    expect(fetch.mock.calls.slice(1).every(([url]) => String(url).startsWith('http://127.0.0.1:8788/'))).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith('Port 8787 is occupied by an existing listener. Trying port 8788.');
  });

  it('should never adopt an existing listener it did not start', async () => {
    const spawn = vi.fn(() => createChild());
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(200, { status: 'ready', proxy_version: '0.1.0-rc.15' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValue(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn);

    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(manager.activePort).toBe(8788);
  });

  it('should report the configured port as active before any startup', () => {
    expect(createManager(vi.fn()).activePort).toBe(8787);
  });

  it('should re-scan from the configured port when a later generation restarts', async () => {
    const first = createChild(81);
    const second = createChild(82);
    const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(200, { status: 'other-service' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValue(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn);

    await manager.ensureCodexProxy();
    expect(manager.activePort).toBe(8788);
    first.exitCode = 1;
    first.emit('exit', 1);
    await manager.ensureCodexProxy();

    expect(spawn.mock.calls[1][1]).toEqual(expect.arrayContaining(['--port', '8787']));
    expect(manager.activePort).toBe(8787);
    expect(manager.state).toBe('ready');
  });

  it('should resolve injected configuration once across readiness probes', async () => {
    let portReads = 0;
    const env: NodeJS.ProcessEnv = {};
    Object.defineProperty(env, 'CODEX_PROXY_PORT', {
      enumerable: true,
      get: () => {
        portReads += 1;
        return '8787';
      },
    });
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(503, { status: 'not_ready' }))
      .mockResolvedValueOnce(response(200, { status: 'ready' }));
    const manager = createManager(fetch, vi.fn(() => createChild()), { env });

    await manager.ensureCodexProxy();

    expect(portReads).toBe(1);
    expect(fetch.mock.calls.every(([url]) => String(url).startsWith('http://127.0.0.1:8787/'))).toBe(true);
  });

  it('should reject an exhausted port scan without retrying', async () => {
    const fetch = vi.fn(async () => response(200, { status: 'different-service' }));
    const spawn = vi.fn(() => createChild());
    const manager = createManager(fetch, spawn);

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({
      retryable: false,
      message: 'Ports 8787 through 8796 are all occupied by existing listeners. Stop a listener or change CODEX_PROXY_PORT.',
    });
    expect(fetch).toHaveBeenCalledTimes(10);
    expect(spawn).not.toHaveBeenCalled();
    expect(manager.state).toBe('stopped');
  });

  it('should scan a single candidate when the configured port ends the range', async () => {
    const manager = createManager(
      vi.fn(async () => response(200, { status: 'different-service' })),
      vi.fn(() => createChild()),
      { env: { CODEX_PROXY_PORT: '65535' } },
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({
      retryable: false,
      message: 'Port 65535 is occupied by an existing listener. Stop a listener or change CODEX_PROXY_PORT.',
    });
  });

  it('should classify a synchronous missing command as terminal and leave no stale startup state', async () => {
    const missing = Object.assign(new Error('spawn npx ENOENT'), { code: 'ENOENT' });
    const manager = createManager(
      vi.fn().mockRejectedValue(new TypeError('connection refused')),
      vi.fn(() => { throw missing; }),
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({ isRetryable: false });
    expect(manager.state).toBe('stopped');
  });

  it('should give sign-in its full time after a download longer than the startup timeout', async () => {
    const clock = createClock();
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockImplementationOnce(async () => {
          clock.time += 20 * 60_000;
          throw new TypeError('connection refused');
        })
        .mockResolvedValueOnce(response(503, { status: 'not_ready' }))
        .mockImplementationOnce(async () => {
          clock.time += 4 * 60_000;
          return response(503, { status: 'not_ready' });
        })
        .mockResolvedValue(response(200, { status: 'ready' })),
      undefined,
      { env: { CODEX_PROXY_STARTUP_TIMEOUT: '5m' }, now: clock.now, delay: clock.delay },
    );

    await manager.ensureCodexProxy();

    expect(manager.state).toBe('ready');
  });

  it('should blame preparation and stop the child when the proxy never answers', async () => {
    const clock = createClock();
    const child = createChild(87);
    const terminate = vi.fn(async () => { child.exitCode = 1; });
    const manager = createManager(
      vi.fn(async () => {
        clock.time += 60_000;
        throw new TypeError('connection refused');
      }),
      vi.fn(() => child),
      { now: clock.now, delay: clock.delay, terminateTree: terminate },
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({
      isRetryable: false,
      message: expect.stringContaining('internet connection'),
    });
    expect(clock.time).toBeGreaterThanOrEqual(codexProxyPreparingTimeout);
    expect(terminate).toHaveBeenCalledWith(87, false, process.platform);
    expect(manager.state).toBe('stopped');
  });

  it('should blame sign-in and stop the child when the player does not sign in', async () => {
    const clock = createClock();
    const child = createChild(88);
    const terminate = vi.fn(async () => { child.exitCode = 1; });
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockImplementation(async () => response(503, { status: 'not_ready' })),
      vi.fn(() => child),
      {
        env: { CODEX_PROXY_STARTUP_TIMEOUT: '10s' },
        now: clock.now,
        delay: clock.delay,
        terminateTree: terminate,
      },
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({
      isRetryable: false,
      message: expect.stringContaining('CODEX_PROXY_STARTUP_TIMEOUT'),
    });
    expect(clock.time).toBe(10_000);
    expect(terminate).toHaveBeenCalledWith(88, false, process.platform);
    expect(manager.state).toBe('stopped');
  });

  it.each([
    { phase: 'preparing', firstAnswer: () => new Promise<Response>(() => undefined), message: 'internet connection' },
    { phase: 'signing-in', firstAnswer: async () => response(503, { status: 'not_ready' }), message: 'CODEX_PROXY_STARTUP_TIMEOUT' },
  ])('should report the $phase error when the socket goes silent until the deadline', async ({ phase, firstAnswer, message }) => {
    const clock = createClock();
    const phases = new Set<string | undefined>();
    // The first two probes, the port scan and the first readiness answer, settle on their own.
    let probes = 0;
    const probeTimeout = async (operation: Promise<unknown>, timeoutMs: number) => {
      probes += 1;
      if (probes === 1 || (probes === 2 && phase === 'signing-in')) return operation;
      phases.add(manager.phase);
      // A timer can fire just before the clock reaches the deadline.
      clock.time += Math.max(1, timeoutMs - 1);
      throw new CodexProxyProbeTimeoutError();
    };
    const manager: CodexProxyManager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockImplementationOnce(firstAnswer)
        .mockImplementation(() => new Promise<Response>(() => undefined)),
      undefined,
      { now: clock.now, delay: clock.delay, probeTimeout, terminateTree: async () => undefined },
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({
      isRetryable: false,
      message: expect.stringContaining(message),
    });
    expect([...phases]).toEqual([phase]);
  });

  it('should report the phase only while starting and begin each start with preparation', async () => {
    const children = [createChild(89), createChild(90)];
    const phases: (string | undefined)[] = [];
    // Each start sees a free port, no answer, a sign-in wait, and then readiness.
    const answers = [undefined, undefined, 503, 200, undefined, undefined, 503, 200];
    const fetch = vi.fn(async () => {
      phases.push(manager.phase);
      const status = answers[phases.length - 1];
      if (!status) throw new TypeError('connection refused');
      return response(status, { status: status === 200 ? 'ready' : 'not_ready' });
    });
    const manager: CodexProxyManager = createManager(
      fetch,
      vi.fn().mockReturnValueOnce(children[0]).mockReturnValueOnce(children[1]),
    );
    const startPhases = ['preparing', 'preparing', 'preparing', 'signing-in'];

    expect(manager.phase).toBeUndefined();
    await manager.ensureCodexProxy();
    expect(manager.phase).toBeUndefined();
    children[0].exitCode = 1;
    children[0].emit('exit', 1);
    expect(manager.phase).toBeUndefined();
    await manager.ensureCodexProxy();

    expect(phases).toEqual([...startPhases, ...startPhases]);
  });

  it('should clear the phase when a startup is shut down during sign-in', async () => {
    let reachSignIn: (() => void) | undefined;
    const signingIn = new Promise<void>((resolve) => { reachSignIn = resolve; });
    let releaseDelay: (() => void) | undefined;
    const delayed = new Promise<void>((resolve) => { releaseDelay = resolve; });
    const child = createChild(95);
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(503, { status: 'not_ready' })),
      vi.fn(() => child),
      {
        delay: () => { reachSignIn?.(); return delayed; },
        terminateTree: async () => { child.exitCode = 0; },
      },
    );

    const startup = manager.ensureCodexProxy();
    await signingIn;
    expect(manager.phase).toBe('signing-in');
    await manager.shutdown();
    expect(manager.phase).toBeUndefined();
    releaseDelay?.();
    await expect(startup).rejects.toBeInstanceOf(CodexProxyError);
  });

  it('should restart after an intentional child exit during owned invalidation', async () => {
    const first = createChild(91);
    const second = createChild(92);
    const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const terminate = vi.fn(async () => {
      first.exitCode = 0;
      first.emit('exit', 0);
    });
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn, { terminateTree: terminate });

    await manager.ensureCodexProxy();
    (manager as any).childFailure = new CodexProxyError('stale failure', true);
    for (let attempt = 0; attempt < 5; attempt += 1) manager.invalidateConnection();
    expect((manager as any).childFailure).toBeUndefined();
    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledTimes(2);
    expect(manager.state).toBe('ready');
  });

  it('should preserve the ready proxy for four failures and restart on the fifth', async () => {
    const first = createChild(101);
    const second = createChild(102);
    const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const logger = createFakeLogger();
    const terminate = vi.fn(async () => {
      first.exitCode = 0;
      first.emit('exit', 0);
    });
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn, { terminateTree: terminate, logger });

    await manager.ensureCodexProxy();
    manager.invalidateConnection('loopback connection failure');
    manager.invalidateConnection('HTTP 500');
    manager.invalidateConnection('HTTP 502');
    manager.invalidateConnection('HTTP 503');
    expect(spawn).toHaveBeenCalledTimes(1);
    manager.invalidateConnection('HTTP 504');
    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledTimes(2);
    expect(manager.state).toBe('ready');
    expect(logger.warn).toHaveBeenCalledWith(
      'Restarting the owned Codex proxy after 5 consecutive request failures (last failure: HTTP 504).',
    );
  });

  it('should reset the failure streak after a successful connection', async () => {
    const first = createChild(103);
    const second = createChild(104);
    const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const terminate = vi.fn(async () => {
      first.exitCode = 0;
      first.emit('exit', 0);
    });
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn, { terminateTree: terminate });

    await manager.ensureCodexProxy();
    for (let attempt = 0; attempt < 4; attempt += 1) manager.invalidateConnection();
    manager.recordConnectionSuccess();
    for (let attempt = 0; attempt < 4; attempt += 1) manager.invalidateConnection();
    expect(spawn).toHaveBeenCalledTimes(1);
    manager.invalidateConnection();
    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('should reset the failure streak when a restart starts a new generation', async () => {
    const first = createChild(105);
    const second = createChild(106);
    const third = createChild(107);
    const children = [first, second, third];
    const spawn = vi.fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second)
      .mockReturnValueOnce(third);
    const terminate = vi.fn(async (pid: number) => {
      const child = children.find((candidate) => candidate.pid === pid);
      if (child) {
        child.exitCode = 0;
        child.emit('exit', 0);
      }
    });
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn, { terminateTree: terminate });

    await manager.ensureCodexProxy();
    for (let attempt = 0; attempt < 5; attempt += 1) manager.invalidateConnection();
    await manager.ensureCodexProxy();
    for (let attempt = 0; attempt < 4; attempt += 1) manager.invalidateConnection();
    expect(spawn).toHaveBeenCalledTimes(2);
    manager.invalidateConnection();
    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it('should recover from a retryable owned proxy crash', async () => {
    const first = createChild(93);
    const second = createChild(94);
    const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' }));
    const manager = createManager(fetch, spawn);

    await manager.ensureCodexProxy();
    first.exitCode = 1;
    first.emit('exit', 1);
    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledTimes(2);
    expect(manager.state).toBe('ready');
  });

  it('should use Node and npm\'s npx CLI for the default Windows command', async () => {
    const spawn = vi.fn(() => createChild());
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      spawn,
      { platform: 'win32', execPath: 'C:\\Program Files\\nodejs\\node.exe', fileExists: () => true },
    );

    await manager.ensureCodexProxy();

    const [command, args] = spawn.mock.calls[0];
    expect(command).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(args.slice(0, 4)).toEqual([
      'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js',
      '--yes', `codex-openai-proxy@0.1.0-rc.38`, 'serve',
    ]);
  });

  it('should retain a custom command and log it without claiming the pinned proxy', async () => {
    const child = createChild();
    const spawn = vi.fn(() => child);
    const logger = createFakeLogger();
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      spawn,
      { env: { CODEX_PROXY_COMMAND: 'custom-proxy --diagnostic' }, logger },
    );

    await manager.ensureCodexProxy();

    expect(spawn).toHaveBeenCalledWith('custom-proxy', expect.arrayContaining([
      '--diagnostic', 'serve', '--root', expect.any(String), '--port', '8787',
    ]), expect.any(Object));
    expect(logger.info).toHaveBeenCalledWith('Starting the configured CODEX_PROXY_COMMAND on port 8787.');
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('codex-openai-proxy@'));
  });

  it('should reject a missing Windows npm CLI before spawning', async () => {
    const spawn = vi.fn(() => createChild());
    const manager = createManager(
      vi.fn().mockRejectedValue(new TypeError('connection refused')),
      spawn,
      { platform: 'win32', execPath: 'C:\\node\\node.exe', fileExists: () => false },
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({ isRetryable: false });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('should reject a scan of silent startup health probes as occupied ports', async () => {
    const spawn = vi.fn();
    const manager = createManager(
      vi.fn(() => new Promise<Response>(() => undefined)) as any,
      spawn,
      { probeTimeout: async () => { throw new CodexProxyProbeTimeoutError(); } },
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({
      isRetryable: false,
      message: expect.stringContaining('Ports 8787 through 8796 are all occupied'),
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(manager.state).toBe('stopped');
  });

  it('should skip a silent listener and start on the next free port', async () => {
    const spawn = vi.fn(() => createChild());
    const probeTimeout = vi.fn(async (operation: Promise<unknown>) => operation)
      .mockImplementationOnce(async () => { throw new CodexProxyProbeTimeoutError(); });
    const fetch = vi.fn()
      .mockReturnValueOnce(new Promise<Response>(() => undefined))
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValue(response(200, { status: 'ready' }));
    const manager = createManager(fetch as any, spawn, { probeTimeout });

    await manager.ensureCodexProxy();
    // The silent request must not stay open while startup goes on.
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);

    expect(spawn.mock.calls[0][1]).toEqual(expect.arrayContaining(['--port', '8788']));
    expect(manager.state).toBe('ready');
  });

  it('should redact buffered plain stderr secrets while preserving the device-login instruction', async () => {
    const child = createChild();
    const logger = createFakeLogger();
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      vi.fn(() => child),
      { logger },
    );

    await manager.ensureCodexProxy();
    child.stderr.emit('data', 'Open https://login.example/?device_code=DEVI');
    child.stderr.emit('data', 'CESECRET with Bearer abc.def.ghi\n');
    child.stderr.emit('data', 'Open https://auth.openai.com/codex/device and enter code ABCD-1234.\n');
    child.stderr.emit('data', 'WXYZ-4321\n');
    const output = logger.info.mock.calls.flat().join(' ');

    expect(output).not.toContain('WXYZ-4321');
    expect(output).toContain('Open https://login.example/');
    expect(output).toContain('device_code=[redacted]');
    expect(output).toContain('Bearer [redacted]');
    expect(output).toContain('enter code [redacted]');
    expect(output).not.toContain('ABCD-1234');
    expect(output).not.toContain('DEVICESECRET');
    expect(output).not.toContain('abc.def.ghi');
  });

  it('should redact credentials embedded in structured proxy log strings', async () => {
    const child = createChild();
    const logger = createFakeLogger();
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      vi.fn(() => child),
      { logger },
    );

    await manager.ensureCodexProxy();
    child.stderr.emit('data', `${JSON.stringify({
      level: 'info',
      message: 'Bearer abc.def.ghi',
      instruction: 'device code: DEVICESECRET',
      loginUrl: 'https://login.example/?device_code=DEVICESECRET',
      authorization: 'secret-value',
    })}\n`);
    const output = JSON.stringify(logger.info.mock.calls);

    expect(output).toContain('Bearer [redacted]');
    expect(output).toContain('device code: [redacted]');
    expect(output).toContain('https://login.example/?device_code=[redacted]');
    expect(output).not.toContain('abc.def.ghi');
    expect(output).not.toContain('DEVICESECRET');
    expect(output).not.toContain('secret-value');
  });

  it('should not forward empty proxy logs', async () => {
    const child = createChild();
    const logger = createFakeLogger();
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      vi.fn(() => child),
      { logger },
    );

    await manager.ensureCodexProxy();
    child.stderr.emit('data', '\u001B[0m\n');
    child.stderr.emit('data', '{}\n');
    child.stderr.emit('data', 'Proxy notice\n');
    child.stderr.emit('data', `${JSON.stringify({ event: 'server_listening' })}\n`);

    const forwarded = logger.info.mock.calls.filter((call) => call[0] === 'Codex proxy:');
    expect(forwarded).toEqual([['Codex proxy:', { event: 'server_listening' }]]);
    expect(logger.info).toHaveBeenCalledWith('Codex proxy: Proxy notice');
  });

  it('should demote readiness and health request records to debug regardless of their own level', async () => {
    const child = createChild();
    const logger = createFakeLogger();
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      vi.fn(() => child),
      { logger },
    );

    await manager.ensureCodexProxy();
    const record = (path: string) => `${JSON.stringify({ level: 'info', event: 'http_request', method: 'GET', path, status: 503 })}\n`;
    child.stderr.emit('data', record('/ready'));
    child.stderr.emit('data', record('/health'));
    child.stderr.emit('data', record('/v1/chat/completions'));

    const debugPaths = logger.debug.mock.calls.map((call) => call[1]?.path);
    expect(debugPaths).toEqual(['/ready', '/health']);
    const infoPaths = logger.info.mock.calls.filter((call) => call[0] === 'Codex proxy:').map((call) => call[1]?.path);
    expect(infoPaths).toEqual(['/v1/chat/completions']);
  });

  it('should open and announce each new device-login prompt while keeping the structured record redacted', async () => {
    const child = createChild();
    const openLoginUrl = vi.fn(async () => undefined);
    const logger = createFakeLogger();
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      vi.fn(() => child),
      { logger, openLoginUrl },
    );

    await manager.ensureCodexProxy();
    const prompt = `${JSON.stringify({
      level: 'info',
      event: 'device_code_login_started',
      verification_url: 'https://auth.openai.com/codex/device',
      user_code: 'ABCD-1234',
    })}\n`;
    child.stderr.emit('data', prompt);
    child.stderr.emit('data', prompt);
    expect(manager.loginPrompt).toEqual({
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-1234',
    });
    child.exitCode = 1;
    child.emit('exit', 1);
    expect(manager.loginPrompt).toBeUndefined();
    child.stderr.emit('data', prompt.replace('ABCD-1234', 'WXYZ-5678'));

    expect(openLoginUrl).toHaveBeenCalledOnce();
    expect(openLoginUrl).toHaveBeenCalledWith('https://auth.openai.com/codex/device', process.platform);
    const announcements = logger.info.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].includes('Codex sign-in required'));
    expect(announcements).toHaveLength(1);
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('ABCD-1234');
    const forwarded = logger.info.mock.calls.filter((call) => call[0] === 'Codex proxy:');
    expect(JSON.stringify(forwarded)).toContain('[redacted]');
    expect(JSON.stringify(forwarded)).not.toContain('ABCD-1234');
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('WXYZ-5678');
  });

  it('should clear the login prompt when readiness completes', async () => {
    const child = createChild();
    const prompt = `${JSON.stringify({
      event: 'device_code_login_started',
      verification_url: 'https://auth.openai.com/codex/device',
      user_code: 'ABCD-1234',
    })}\n`;
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockImplementationOnce(async () => {
        child.stderr.emit('data', prompt);
        return response(200, { status: 'ready' });
      });
    const manager = createManager(fetch, vi.fn(() => child));

    await manager.ensureCodexProxy();

    expect(manager.state).toBe('ready');
    expect(manager.loginPrompt).toBeUndefined();
  });

  it('should treat proxy-root creation failure as terminal', async () => {
    const manager = createManager(
      vi.fn().mockRejectedValue(new TypeError('connection refused')),
      vi.fn(),
      { makeDirectory: async () => { throw new Error('access denied'); } },
    );

    await expect(manager.ensureCodexProxy()).rejects.toMatchObject<CodexProxyError>({ isRetryable: false });
    expect(manager.state).toBe('stopped');
  });

  it('should let an aborted caller leave shared startup running for another caller', async () => {
    let resolveReady: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(503, { status: 'not_ready' }))
      .mockResolvedValue(response(200, { status: 'ready' }));
    const manager = createManager(fetch, vi.fn(() => createChild()), { delay: () => ready });
    const controller = new AbortController();
    const aborted = manager.ensureCodexProxy(controller.signal);
    const shared = manager.ensureCodexProxy();

    controller.abort(new Error('caller cancelled'));
    await expect(aborted).rejects.toThrow('caller cancelled');
    resolveReady?.();
    await shared;
    expect(manager.state).toBe('ready');
  });
});

describe('CodexProxyManager shutdown', () => {
  it('should not spawn after shutdown while root creation is pending', async () => {
    let releaseDirectory: (() => void) | undefined;
    const directoryReady = new Promise<void>((resolve) => { releaseDirectory = resolve; });
    let enteredDirectory: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => { enteredDirectory = resolve; });
    const spawn = vi.fn(() => createChild());
    const manager = createManager(
      vi.fn().mockRejectedValue(new TypeError('connection refused')),
      spawn,
      { makeDirectory: async () => { enteredDirectory?.(); await directoryReady; } },
    );

    const startup = manager.ensureCodexProxy();
    await entered;
    await manager.shutdown();
    releaseDirectory?.();

    await expect(startup).rejects.toMatchObject<CodexProxyError>({ isRetryable: true });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('should terminate a detached invalidation child during shutdown without restarting it', async () => {
    const child = createChild(96);
    const spawn = vi.fn(() => child);
    let terminationCalls = 0;
    let releaseFirstTermination: (() => void) | undefined;
    const firstTermination = new Promise<void>((resolve) => { releaseFirstTermination = resolve; });
    const terminate = vi.fn(async () => {
      terminationCalls += 1;
      if (terminationCalls === 1) await firstTermination;
      child.exitCode = 0;
      child.emit('exit', 0);
      releaseFirstTermination?.();
    });
    const manager = createManager(
      vi.fn()
        .mockRejectedValueOnce(new TypeError('connection refused'))
        .mockResolvedValue(response(200, { status: 'ready' })),
      spawn,
      { terminateTree: terminate },
    );

    await manager.ensureCodexProxy();
    for (let attempt = 0; attempt < 5; attempt += 1) manager.invalidateConnection();
    await manager.shutdown();
    await Promise.resolve();

    expect(terminate).toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(manager.state).toBe('stopped');
  });

  it('should stop an owned process tree during shutdown', async () => {
    const ownedChild = createChild(77);
    const terminate = vi.fn(async () => { ownedChild.exitCode = 0; });
    const owned = createManager(vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(response(200, { status: 'ready' })), vi.fn(() => ownedChild), { terminateTree: terminate });
    await owned.ensureCodexProxy();
    await owned.shutdown();
    expect(terminate).toHaveBeenCalledWith(77, false, process.platform);
  });
});
