/** Tests for finding, downloading and signing in to Claude Code, with fake processes and real files in a temporary folder. */

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeCodeRuntime, type ClaudeCodeRuntimeDependencies } from '../../../../../src/agents/models/providers/claude-code-runtime.js';
import { createFakeLogger } from '../../../../helpers/fake-logger.js';

const secretLink = 'https://claude.ai/oauth/authorize?code=SECRET';
const account = 'player@example.com';

/** One started fake process and what it was started with. */
interface FakeProcess {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv | undefined;
  kill: ReturnType<typeof vi.fn>;
  /** Prints the output and ends the process. */
  end(code: number | null, stdout?: string, stderr?: string): void;
}

const originalCwd = process.cwd();
let workDir: string;
let cache: string;
let processes: FakeProcess[];
let logger: ReturnType<typeof createFakeLogger>;
let shutdowns: (() => Promise<void>)[];
let exit: (() => void) | undefined;

/** Starts a fake process that runs until the test ends it or the runtime kills it. */
const spawnFake = vi.fn((command: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
  let ended = false;
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  /** Ends the process as the operating system does, with its output read first. */
  const end = (code: number | null, stdout = '', stderr = ''): void => {
    if (ended) return;
    ended = true;
    child.stdout.end(stdout);
    child.stderr.end(stderr);
    setImmediate(() => { child.emit('exit', code); child.emit('close', code); });
  };
  child.kill.mockImplementation(() => { end(null); return true; });
  processes.push({ command, args, env: options.env, kill: child.kill, end });
  return child;
});

/** Builds a runtime without the npm copy of the program, unless the test gives it one. */
function createRuntime(dependencies: ClaudeCodeRuntimeDependencies = {}): ClaudeCodeRuntime {
  return new ClaudeCodeRuntime({
    spawn: spawnFake as never,
    findPackaged: () => undefined,
    delay: async () => undefined,
    logger,
    registerShutdown: (_name, hook) => { shutdowns.push(hook); },
    registerExit: (handler) => { exit = handler; },
    ...dependencies,
  });
}

/** Waits for the runtime to start its next process, counted from one. */
async function nextProcess(count: number): Promise<FakeProcess> {
  await vi.waitFor(() => expect(processes).toHaveLength(count));
  return processes[count - 1]!;
}

/** Puts the program where npm would, in the folder and package the runtime asked for. */
function installProgram({ args }: FakeProcess): void {
  const spec = args.at(-1)!;
  const folder = path.join(args[args.indexOf('--prefix') + 1]!, 'node_modules', spec.slice(0, spec.lastIndexOf('@')));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, process.platform === 'win32' ? 'claude.exe' : 'claude'), 'program');
}

/** Answers a sign-in check. The real program ends with code 1 when it is signed out. */
function answerStatus(check: FakeProcess, loggedIn: boolean): void {
  // Without the player's settings files, where an API key would pass for a sign-in.
  expect(check.args.slice(0, 3)).toEqual(['--setting-sources=', 'auth', 'status']);
  check.end(loggedIn ? 0 : 1, JSON.stringify({ loggedIn, email: account }));
}

/** Everything the runtime logged, as text. */
const logged = (): string => JSON.stringify([logger.info, logger.warn, logger.error, logger.debug].map(({ mock }) => mock.calls));

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(tmpdir(), 'vox-claude-code-'));
  process.chdir(workDir);
  cache = path.join(process.cwd(), 'cache', 'claude-code');
  processes = [];
  logger = createFakeLogger();
  shutdowns = [];
  exit = undefined;
});

afterEach(async () => {
  vi.useRealTimers();
  // Nothing may still run in the folder that is deleted below.
  await Promise.all(shutdowns.map(stop => stop()));
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5 });
});

describe('ensureProgram', () => {
  it('uses the copy that npm installed without starting anything', async () => {
    await expect(createRuntime({ findPackaged: () => '/packaged/claude' }).ensureProgram()).resolves.toBe('/packaged/claude');
    expect(processes).toHaveLength(0);
  });

  it('shares one download between callers and finds it again after a restart', async () => {
    const runtime = createRuntime();
    const both = Promise.all([runtime.ensureProgram(), runtime.ensureProgram()]);
    const npm = await nextProcess(1);
    installProgram(npm);
    npm.end(0);

    const [first, second] = await both;
    expect(second).toBe(first);
    expect(fs.existsSync(first)).toBe(true);
    await expect(createRuntime().ensureProgram()).resolves.toBe(first);
    expect(processes).toHaveLength(1);
  });

  it.each([
    ['npm fails after writing the program', 1, true, { kind: 'network', isRetryable: true }],
    ['npm is interrupted', null, true, { kind: 'network', isRetryable: true }],
    ['an antivirus program removes the program', 0, false, { kind: 'provider', isRetryable: false }],
  ])('leaves nothing usable when %s, and can try again', async (_case, code, writesProgram, failure) => {
    const runtime = createRuntime();
    const failed = expect(runtime.ensureProgram()).rejects.toMatchObject(failure);
    const npm = await nextProcess(1);
    if (writesProgram) installProgram(npm);
    npm.end(code);
    await failed;
    expect(fs.readdirSync(cache)).toEqual([]);

    const retried = runtime.ensureProgram();
    const second = await nextProcess(2);
    installProgram(second);
    second.end(0);
    expect(fs.existsSync(await retried)).toBe(true);
  });

  it('tells a problem on this computer from a failed connection, and keeps npm\'s text out of the log', async () => {
    const runtime = createRuntime();
    const full = expect(runtime.ensureProgram()).rejects.toMatchObject({ kind: 'provider', isRetryable: false });
    (await nextProcess(1)).end(1, '', 'npm error code ENOSPC\nnpm error https://registry.example/?key=SECRET');
    await full;

    const offline = expect(runtime.ensureProgram()).rejects.toMatchObject({ kind: 'network', isRetryable: true });
    (await nextProcess(2)).end(1, '', 'npm error code ENOTFOUND\nnpm error https://registry.example/?key=SECRET');
    await offline;
    expect(logged()).toContain('ENOSPC');
    expect(logged()).not.toContain('SECRET');
  });

  it('uses the program of another Vox Deorum that finished the same download first', async () => {
    const rename = vi.fn(async (from: string, to: string) => {
      fs.cpSync(from, to, { recursive: true });
      throw Object.assign(new Error('exists'), { code: 'ENOTEMPTY' });
    });
    const program = createRuntime({ rename }).ensureProgram();
    const npm = await nextProcess(1);
    installProgram(npm);
    npm.end(0);
    expect(fs.existsSync(await program)).toBe(true);
  });

  it('replaces a folder of this version that lost its program', async () => {
    const first = createRuntime().ensureProgram();
    const npm = await nextProcess(1);
    installProgram(npm);
    npm.end(0);
    const program = await first;
    fs.renameSync(program, `${program}.old`);

    const again = createRuntime().ensureProgram();
    const second = await nextProcess(2);
    installProgram(second);
    second.end(0);
    await expect(again).resolves.toBe(program);
    expect(fs.existsSync(program)).toBe(true);
  });

  it('replaces older versions and abandoned downloads, but not one that still runs', async () => {
    const running = `download-${process.ppid}-abc`;
    for (const name of ['0.0.1', 'download-999999999-abc', running]) fs.mkdirSync(path.join(cache, name, 'node_modules'), { recursive: true });
    const program = createRuntime().ensureProgram();
    const npm = await nextProcess(1);
    installProgram(npm);
    npm.end(0);

    const version = path.relative(cache, await program).split(path.sep)[0];
    expect(fs.readdirSync(cache).sort()).toEqual([version, running].sort());
  });

  it('tries again while the finished folder is held by another program', async () => {
    const rename = vi.fn(async (from: string, to: string) => fs.renameSync(from, to))
      .mockRejectedValueOnce(Object.assign(new Error('held'), { code: 'EPERM' }))
      .mockRejectedValueOnce(Object.assign(new Error('held'), { code: 'EBUSY' }));
    const program = createRuntime({ rename }).ensureProgram();
    const npm = await nextProcess(1);
    installProgram(npm);
    npm.end(0);
    expect(fs.existsSync(await program)).toBe(true);
  });

  it('lets one caller stop waiting while the download goes on for the others', async () => {
    const runtime = createRuntime();
    const controller = new AbortController();
    const cancelled = expect(runtime.ensureProgram(controller.signal)).rejects.toThrow('cancelled');
    const waiting = runtime.ensureProgram();
    const npm = await nextProcess(1);
    controller.abort(new Error('cancelled'));
    await cancelled;
    expect(npm.kill).not.toHaveBeenCalled();
    installProgram(npm);
    npm.end(0);
    expect(fs.existsSync(await waiting)).toBe(true);
  });

  it('stops the download and removes its files when Vox Deorum closes', async () => {
    const runtime = createRuntime();
    const failed = expect(runtime.ensureProgram()).rejects.toThrow();
    const npm = await nextProcess(1);
    installProgram(npm);
    await shutdowns[0]!();
    await failed;
    expect(npm.kill).toHaveBeenCalled();
    expect(fs.readdirSync(cache)).toEqual([]);

    await expect(runtime.ensureProgram()).rejects.toThrow();
    expect(processes).toHaveLength(1);
  });
});

describe('isSignedIn', () => {
  it.each([true, false])('reads the answer without passing the API key on: %s', async (loggedIn) => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'api-key');
    vi.stubEnv('Anthropic_Api_Key', 'api-key');
    vi.stubEnv('VD_TEST_KEPT', 'kept');
    const signedIn = createRuntime({ findPackaged: () => '/packaged/claude' }).isSignedIn();
    const check = await nextProcess(1);
    expect(check.command).toBe('/packaged/claude');
    expect(check.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(Object.values(check.env!)).not.toContain('api-key');
    expect(check.env).toHaveProperty('VD_TEST_KEPT', 'kept');
    answerStatus(check, loggedIn);
    await expect(signedIn).resolves.toBe(loggedIn);
  });

  it('does not take an unreadable answer for a missing sign-in, or repeat it', async () => {
    const signedIn = createRuntime({ findPackaged: () => '/packaged/claude' }).isSignedIn();
    (await nextProcess(1)).end(1, `${account} is broken`);
    const error = await signedIn.catch((caught: unknown) => caught as Error & { kind: string });
    expect(error).toMatchObject({ kind: 'provider' });
    expect(`${(error as Error).message} ${String((error as Error).cause)}`).not.toContain(account);
  });
});

describe('setup', () => {
  /** Builds a runtime that has its program, so that the setup starts with the sign-in check. */
  const installed = (): ClaudeCodeRuntime => createRuntime({ findPackaged: () => '/packaged/claude' });

  it('downloads, signs in once for every caller, and keeps the link and the account to itself', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'api-key');
    const runtime = createRuntime();
    const onSignedIn = vi.fn();
    expect(runtime.setupStatus).toEqual({ state: 'stopped', error: null });
    expect(runtime.startSetup(onSignedIn)).toBe('preparing');
    const npm = await nextProcess(1);
    expect(runtime.startSetup(onSignedIn)).toBe('preparing');
    installProgram(npm);
    npm.end(0);
    answerStatus(await nextProcess(2), false);

    const login = await nextProcess(3);
    expect(login.args.slice(1, 3)).toEqual(['auth', 'login']);
    expect(login.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(runtime.setupStatus.state).toBe('signing-in');
    expect(onSignedIn).not.toHaveBeenCalled();
    login.end(0, `Opening ${secretLink} for ${account}`);
    answerStatus(await nextProcess(4), true);

    await vi.waitFor(() => expect(runtime.setupStatus).toEqual({ state: 'ready', error: null }));
    expect(onSignedIn).toHaveBeenCalledOnce();
    expect(processes).toHaveLength(4);
    expect(logged()).not.toContain('SECRET');
    expect(logged()).not.toContain(account);
  });

  it('opens the sign-in page again when asked while it waits', async () => {
    const runtime = installed();
    const onSignedIn = vi.fn();
    runtime.startSetup(onSignedIn);
    answerStatus(await nextProcess(1), false);
    const closed = await nextProcess(2);
    expect(runtime.startSetup(onSignedIn)).toBe('signing-in');
    expect(closed.kill).toHaveBeenCalled();

    const login = await nextProcess(3);
    expect(login.args.slice(1, 3)).toEqual(['auth', 'login']);
    login.end(0);
    answerStatus(await nextProcess(4), true);
    await vi.waitFor(() => expect(runtime.setupStatus).toEqual({ state: 'ready', error: null }));
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it('is ready without a login when there is a sign-in, and checks again the next time', async () => {
    const runtime = installed();
    const onSignedIn = vi.fn();
    runtime.startSetup(onSignedIn);
    answerStatus(await nextProcess(1), true);
    await vi.waitFor(() => expect(runtime.setupStatus.state).toBe('ready'));
    expect(onSignedIn).toHaveBeenCalledOnce();

    expect(runtime.startSetup(onSignedIn)).toBe('preparing');
    answerStatus(await nextProcess(2), false);
    await vi.waitFor(() => expect(runtime.setupStatus.state).toBe('signing-in'));
  });

  it('says that the download failed, and clears that with the next try', async () => {
    const runtime = createRuntime();
    runtime.startSetup(vi.fn());
    (await nextProcess(1)).end(1);
    await vi.waitFor(() => expect(runtime.setupStatus).toEqual({ state: 'stopped', error: expect.any(String) }));
    runtime.startSetup(vi.fn());
    expect(runtime.setupStatus).toEqual({ state: 'preparing', error: null });
  });

  it('stops when the player closes the sign-in', async () => {
    const runtime = installed();
    const onSignedIn = vi.fn();
    runtime.startSetup(onSignedIn);
    answerStatus(await nextProcess(1), false);
    (await nextProcess(2)).end(1, secretLink);
    answerStatus(await nextProcess(3), false);
    await vi.waitFor(() => expect(runtime.setupStatus).toEqual({ state: 'stopped', error: expect.any(String) }));
    expect(runtime.setupStatus.error).not.toContain('SECRET');
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('ends a sign-in that nobody finishes', async () => {
    const runtime = installed();
    // Only the time limits of the processes are controlled.
    const limits: (() => void)[] = [];
    const setTimer = globalThis.setTimeout;
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, time?: number) => {
      if (time === 5 * 60_000) limits.push(run);
      return setTimer(run, time);
    }) as typeof setTimeout);
    try {
      runtime.startSetup(vi.fn());
      answerStatus(await nextProcess(1), false);
      const login = await nextProcess(2);
      limits[0]!();
      expect(login.kill).toHaveBeenCalled();
      answerStatus(await nextProcess(3), false);
      await vi.waitFor(() => expect(runtime.setupStatus).toEqual({ state: 'stopped', error: expect.any(String) }));
    } finally {
      timers.mockRestore();
    }
  });

  it('ends a waiting sign-in when the process exits', async () => {
    const runtime = installed();
    runtime.startSetup(vi.fn());
    answerStatus(await nextProcess(1), false);
    const login = await nextProcess(2);
    exit!();
    expect(login.kill).toHaveBeenCalled();
  });
});
