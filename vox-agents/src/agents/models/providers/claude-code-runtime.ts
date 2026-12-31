/**
 * @module agents/models/providers/claude-code-runtime
 *
 * Finds the pinned `claude` program, downloads it when it is not installed, and signs the player in.
 * The Windows installer leaves the program out, because most players never need its 330 MB.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ClaudeCodeSetupState, ClaudeCodeStatusResponse, DiscoveryErrorKind } from '../../../types/api.js';
import { errorMessage } from '../../../utils/errors.js';
import { isRecord } from '../../../utils/guards.js';
import { createLogger } from '../../../utils/logger.js';
import { npmCommand } from '../../../utils/npm-command.js';
import { processManager } from '../../runtime/process-manager.js';

const sdkPackage = '@anthropic-ai/claude-agent-sdk';

/** A slow connection still gets the 330 MB in this time. */
const downloadTimeoutMs = 30 * 60_000;

/** How long the player has to finish the sign-in in the browser. */
const loginTimeoutMs = 5 * 60_000;

/** The first start can be slow while an antivirus program scans the file. */
const statusTimeoutMs = 60_000;

/** How often, and how far apart, a folder that Windows still holds is renamed. */
const renameAttempts = 10;
const renameDelayMs = 1_000;

/** Starts the name of a folder with an unfinished download. The process ID that fills it follows. */
const downloadPrefix = 'download-';

/** Error codes of the file system and npm that trying again does not fix. */
const lastingFailures = new Set([
  'ENOSPC', 'EACCES', 'EPERM', 'EBUSY', 'EROFS', 'ENOENT', 'E401', 'E403', 'E404', 'ETARGET', 'EBADPLATFORM',
]);

/** A failure with a message for the player. The kind is the one model discovery reports. */
export class ClaudeCodeError extends Error {
  /** Only a failed connection can pass without the player's help, so model requests repeat nothing else. */
  public readonly isRetryable: boolean;

  /** Creates a failure that can be shown as it is. */
  constructor(
    public readonly kind: Extract<DiscoveryErrorKind, 'network' | 'auth' | 'provider'>,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ClaudeCodeError';
    this.isRetryable = kind === 'network';
  }
}

/** The surroundings that tests replace. */
export interface ClaudeCodeRuntimeDependencies {
  spawn?: typeof spawn;
  platform?: NodeJS.Platform;
  findPackaged?: () => string | undefined;
  rename?: (from: string, to: string) => Promise<void>;
  delay?: (milliseconds: number) => Promise<unknown>;
  logger?: Pick<ReturnType<typeof createLogger>, 'info' | 'warn'>;
  registerShutdown?: (name: string, hook: () => Promise<void>) => void;
  registerExit?: (handler: () => void) => void;
}

/** What a finished child process left behind. */
interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Returns the environment for the program without the API key. With the key, the program would report the player as
 * signed in and bill the key instead of the subscription. Windows ignores the case of a variable's name.
 */
export function claudeCodeEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'ANTHROPIC_API_KEY'));
}

/** Returns the SDK's own entry file, the only one besides its other exports that Node resolves by name. */
function sdkEntry(): string {
  return createRequire(import.meta.url).resolve(sdkPackage);
}

/** Reads the version of the installed SDK, which its program must match. */
function sdkVersion(): string {
  const manifest = JSON.parse(readFileSync(path.join(path.dirname(sdkEntry()), 'package.json'), 'utf-8')) as { version: string };
  return manifest.version;
}

/** Lists the packages that can hold this computer's program, the best first, in the order the SDK tries them. */
function platformPackages(platform: NodeJS.Platform): string[] {
  const name = `${sdkPackage}-${platform}-${process.arch}`;
  if (platform !== 'linux') return [name];
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  const usesMusl = report !== undefined && report.header?.glibcVersionRuntime === undefined;
  return usesMusl ? [`${name}-musl`, name] : [name, `${name}-musl`];
}

/** Returns the program's file name. */
function programName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'claude.exe' : 'claude';
}

/** Finds the program that npm installed next to the SDK, if any. */
function findPackagedProgram(platform: NodeJS.Platform): string | undefined {
  const { resolve } = createRequire(sdkEntry());
  for (const name of platformPackages(platform)) {
    try {
      return resolve(`${name}/${programName(platform)}`);
    } catch {
      // This package is not installed, or lacks its program.
    }
  }
  return undefined;
}

/** Whether another running process may still fill this download folder. */
function isActiveDownload(name: string): boolean {
  if (!name.startsWith(downloadPrefix)) return false;
  const pid = Number.parseInt(name.slice(downloadPrefix.length), 10);
  if (!(pid > 0) || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Waits for a promise until the signal aborts. The work behind the promise goes on for its other callers. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    /** Ends only this caller's wait. */
    const abort = (): void => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Owns the program's download, its sign-in and every process started for them. */
export class ClaudeCodeRuntime {
  private readonly dependencies: Required<ClaudeCodeRuntimeDependencies>;
  private readonly children = new Set<ChildProcess>();
  private download: Promise<string> | undefined;
  /** The program found last. Looking it up again reads the SDK's files, which is too slow for every request. */
  private program: string | undefined;
  private setup: ClaudeCodeStatusResponse = { state: 'stopped', error: null };
  /** Opens the sign-in page again, while a sign-in waits for the player. */
  private reopenSignIn: (() => void) | undefined;
  private cleanupRegistered = false;
  private stopped = false;

  /** Creates a runtime for this computer, or with controlled test doubles. */
  constructor(dependencies: ClaudeCodeRuntimeDependencies = {}) {
    const platform = dependencies.platform ?? process.platform;
    this.dependencies = {
      spawn,
      platform,
      findPackaged: () => findPackagedProgram(platform),
      rename,
      delay,
      logger: createLogger('ClaudeCode'),
      registerShutdown: (name, hook) => processManager.register(name, hook),
      registerExit: (handler) => process.once('exit', handler),
      ...dependencies,
    };
  }

  /**
   * Returns the program's path, downloading it first when neither npm nor an earlier download left one. Callers share
   * one download, and a signal ends only its caller's wait.
   */
  async ensureProgram(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    if (this.program && existsSync(this.program)) return this.program;
    const downloaded = this.programIn(path.join(this.root, sdkVersion()));
    this.program = this.dependencies.findPackaged() ?? (existsSync(downloaded) ? downloaded : undefined);
    if (this.program) return this.program;
    this.download ??= this.downloadProgram().finally(() => { this.download = undefined; });
    return untilAborted(this.download, signal);
  }

  /** Asks the program whether it has a sign-in. Everything else it reports about the account is dropped. */
  async isSignedIn(): Promise<boolean> {
    const program = await this.ensureProgram();
    const { stdout } = await this.runProgram(program, ['auth', 'status', '--json'], statusTimeoutMs, true);
    let status: unknown;
    try {
      status = JSON.parse(stdout);
    } catch {
      // The parser's error quotes the text, which can name the account, so it goes no further.
    }
    if (!isRecord(status) || typeof status.loggedIn !== 'boolean') {
      throw new ClaudeCodeError('provider', 'Claude Code could not check your sign-in. Restart Vox Deorum, then try again.');
    }
    return status.loggedIn;
  }

  /** Reports how far the setup is. */
  get setupStatus(): ClaudeCodeStatusResponse {
    return { ...this.setup };
  }

  /**
   * Starts the setup in the background, or joins the one that runs: download, then a browser sign-in if there is
   * none. A finished setup starts over, since the player may have signed out. While the sign-in waits, the page opens
   * again, since the player may have closed it. Calls back once the player is signed in.
   */
  startSetup(onSignedIn: () => void): ClaudeCodeSetupState {
    if (this.setup.state === 'stopped' || this.setup.state === 'ready') {
      this.setup = { state: 'preparing', error: null };
      void this.runSetup(onSignedIn);
    } else {
      this.reopenSignIn?.();
    }
    return this.setup.state;
  }

  /** Carries out the setup and keeps its outcome for the status. */
  private async runSetup(onSignedIn: () => void): Promise<void> {
    try {
      if (!await this.isSignedIn()) {
        this.setup = { state: 'signing-in', error: null };
        await this.signIn();
      }
      onSignedIn();
      this.setup = { state: 'ready', error: null };
    } catch (error) {
      const message = error instanceof ClaudeCodeError ? error.message : 'Claude Code could not be set up. Try again.';
      this.dependencies.logger.warn(`Claude Code setup stopped: ${errorMessage(error)}`);
      this.setup = { state: 'stopped', error: message };
    }
  }

  /** Lets the program open its sign-in page, waits for the player, and confirms the sign-in. */
  private async signIn(): Promise<void> {
    const program = await this.ensureProgram();
    this.dependencies.logger.info('Waiting for the Claude sign-in in the browser.');
    let timedOut: boolean;
    let reopened: boolean;
    do {
      reopened = false;
      ({ timedOut } = await this.runProgram(program, ['auth', 'login', '--claudeai'], loginTimeoutMs, false, (child) => {
        this.reopenSignIn = () => {
          reopened = true;
          child.kill('SIGKILL');
        };
      }));
      this.reopenSignIn = undefined;
    } while (reopened);
    if (await this.isSignedIn()) return;
    throw new ClaudeCodeError('auth', timedOut
      ? 'The Claude sign-in was not finished in time. Try again and approve it in your browser.'
      : 'The Claude sign-in was not finished. Try again and approve it in your browser.');
  }

  /** The folder with the downloaded versions, beside the other cached files. */
  private get root(): string {
    return path.join(process.cwd(), 'cache', 'claude-code');
  }

  /** Returns where npm puts the program below an install folder. */
  private programIn(folder: string): string {
    const { platform } = this.dependencies;
    return path.join(folder, 'node_modules', platformPackages(platform)[0]!, programName(platform));
  }

  /** Installs the program in a folder of its own and moves it into place once complete, so no partial one is used. */
  private async downloadProgram(): Promise<string> {
    const { logger, platform } = this.dependencies;
    const version = sdkVersion();
    const folder = path.join(this.root, version);
    const program = this.programIn(folder);
    let temporary: string | undefined;
    try {
      await mkdir(this.root, { recursive: true });
      temporary = await mkdtemp(path.join(this.root, `${downloadPrefix}${process.pid}-`));
      logger.info(`Downloading Claude Code for Agent SDK ${version}, about 330 MB.`);
      const npm = npmCommand('npm');
      const { code, stderr } = await this.run(npm.command, [
        ...npm.args, 'install', '--prefix', temporary,
        '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error',
        `${platformPackages(platform)[0]}@${version}`,
      ], { cwd: temporary, timeoutMs: downloadTimeoutMs, keepOutput: true });
      if (code === 0 && !existsSync(this.programIn(temporary))) {
        throw new ClaudeCodeError('provider', 'Claude Code was downloaded, but its program is missing. Check whether your antivirus program removed it, then try again.');
      }
      if (code !== 0) {
        // Only npm's error code is kept, because the rest can quote a private registry address.
        const reason = /npm (?:error|ERR!) code (\w+)/.exec(stderr)?.[1];
        throw Object.assign(new Error(`npm ended with exit code ${code} and error code ${reason ?? 'unknown'}.`), { code: reason });
      }
      // Another Vox Deorum process may finish the same download first. Its program is as good.
      if (!existsSync(program)) await this.moveIntoPlace(temporary, folder);
      logger.info('Claude Code is downloaded.');
    } catch (error) {
      logger.warn(`Could not download Claude Code: ${errorMessage(error)}`);
      if (error instanceof ClaudeCodeError) throw error;
      const code = (error as NodeJS.ErrnoException).code ?? '';
      throw lastingFailures.has(code)
        ? new ClaudeCodeError('provider', `Could not install Claude Code (${code}). Check your free disk space and that your network allows npm downloads, then try again. If it still fails, reinstall Vox Deorum.`, { cause: error })
        : new ClaudeCodeError('network', 'Could not download Claude Code. Check your internet connection and try again.', { cause: error });
    } finally {
      if (temporary) await this.removeQuietly(temporary);
    }
    for (const name of await readdir(this.root).catch(() => [])) {
      if (name !== version && !isActiveDownload(name)) await this.removeQuietly(path.join(this.root, name));
    }
    return program;
  }

  /**
   * Renames a finished download to its version's folder. Tries again while an antivirus program on Windows holds a
   * file in it, and after removing a folder without a program that stands in the way.
   */
  private async moveIntoPlace(from: string, to: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dependencies.rename(from, to);
      } catch (error) {
        if (existsSync(this.programIn(to))) return;
        const held = ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
        const blocked = existsSync(to);
        if ((!held && !blocked) || attempt === renameAttempts) throw error;
        if (blocked) await this.removeQuietly(to);
        await this.dependencies.delay(renameDelayMs);
      }
    }
  }

  /** Deletes a folder that is no longer needed. One that is in use stays until the next download. */
  private async removeQuietly(folder: string): Promise<void> {
    await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }).catch(() => undefined);
  }

  /**
   * Runs the `claude` program without the API key, turning a failed start into a message for the player. It ignores
   * the player's settings files, as model requests do, because a key in them would pass for a sign-in.
   */
  private async runProgram(
    program: string,
    args: string[],
    timeoutMs: number,
    keepOutput: boolean,
    onStart?: (child: ChildProcess) => void,
  ): Promise<ProcessResult> {
    try {
      return await this.run(program, ['--setting-sources=', ...args], { env: claudeCodeEnvironment(), timeoutMs, keepOutput, onStart });
    } catch (error) {
      throw new ClaudeCodeError('provider', 'Claude Code could not start. Restart Vox Deorum, then try again.', { cause: error });
    }
  }

  /**
   * Runs one process to its end or its time limit. Output that is not kept is never read, because a sign-in prints a
   * private link, and a browser that the sign-in opened could hold the output open.
   */
  private async run(
    command: string,
    args: string[],
    { timeoutMs, keepOutput, onStart, ...options }: {
      timeoutMs: number;
      keepOutput: boolean;
      onStart?: (child: ChildProcess) => void;
      cwd?: string;
      env?: NodeJS.ProcessEnv;
    },
  ): Promise<ProcessResult> {
    if (this.stopped) throw new Error('Vox Deorum is closing.');
    this.registerCleanup();
    const output = keepOutput ? 'pipe' : 'ignore';
    const child = this.dependencies.spawn(command, args, { ...options, stdio: ['ignore', output, output], windowsHide: true });
    this.children.add(child);
    onStart?.(child);
    const result: ProcessResult = { code: null, stdout: '', stderr: '', timedOut: false };
    for (const name of ['stdout', 'stderr'] as const) {
      child[name]?.setEncoding('utf-8').on('data', (chunk: string) => { result[name] += chunk; });
    }
    const timer = setTimeout(() => {
      result.timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    try {
      result.code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      return result;
    } finally {
      clearTimeout(timer);
      this.children.delete(child);
    }
  }

  /** Makes sure that no download or sign-in outlives Vox Deorum. Registered with the first process. */
  private registerCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;
    this.dependencies.registerShutdown('claude-code', () => this.shutdown());
    this.dependencies.registerExit(() => this.killChildren());
  }

  /** Stops every process and waits until an unfinished download has removed its folder. */
  private async shutdown(): Promise<void> {
    this.stopped = true;
    this.killChildren();
    await this.download?.catch(() => undefined);
  }

  /** Ends the running processes at once. None of them has children of its own to end. */
  private killChildren(): void {
    for (const child of this.children) child.kill('SIGKILL');
  }
}

/** The runtime that the provider, model discovery and the portal share. */
export const claudeCodeRuntime = new ClaudeCodeRuntime();

/** Returns the path of the `claude` program, downloading it first when it is missing. */
export function ensureClaudeCode(signal?: AbortSignal): Promise<string> {
  return claudeCodeRuntime.ensureProgram(signal);
}
