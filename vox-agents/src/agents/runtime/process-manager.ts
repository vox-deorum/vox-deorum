/**
 * @module agents/runtime/process-manager
 *
 * Global process lifecycle manager.
 * Consolidates signal handling and shutdown hooks across all console entry points.
 * Lazily registers signal handlers on first hook registration.
 */

import { createLogger } from '../../utils/logger.js';

const logger = createLogger('ProcessManager');

type ShutdownHook = () => Promise<void>;

/**
 * Manages process shutdown lifecycle with named hooks.
 * Signal handlers are lazily registered on the first `register()` call.
 * Hooks execute in insertion order during shutdown.
 *
 * @example
 * ```typescript
 * import { processManager } from './agents/runtime/process-manager.js';
 *
 * processManager.register('session', async () => {
 *   await session.shutdown();
 * });
 * processManager.register('telemetry', async () => {
 *   await sqliteExporter.forceFlush();
 * });
 * ```
 */
class ProcessManager {
  private hooks = new Map<string, ShutdownHook>();
  private signalsRegistered = false;
  private shuttingDown = false;

  /**
   * Register a named shutdown hook. Lazily sets up signal handlers on first call.
   */
  register(name: string, hook: ShutdownHook): void {
    this.hooks.set(name, hook);

    if (!this.signalsRegistered) {
      this.signalsRegistered = true;
      const handler = (signal: string) => this.shutdown(signal);
      process.on('SIGINT', () => handler('SIGINT'));
      process.on('SIGTERM', () => handler('SIGTERM'));
      process.on('SIGBREAK', () => handler('SIGBREAK'));
      process.on('SIGHUP', () => handler('SIGHUP'));
      logger.debug('Signal handlers registered');
    }
  }

  /** Keep launcher exit keys alongside the strategist's own raw keyboard controls. */
  listenForExit(mode: string) {
    if (process.stdin.isTTY && !process.env.CI && !process.env.VD_ISOLATED_RUN_DIR) {
      const headless = mode === 'headless';
      const desktop = ['webui', 'start', 'strategist'].includes(mode);
      logger.info(headless ? 'Q: exit Vox Deorum and close this headless game.'
        : desktop ? 'Q: exit Vox Deorum and leave Civilization V running. K: also close the controlled game.'
        : 'Q: exit Vox Deorum.');
      if (headless || mode === 'strategist') logger.info('Ctrl+P: pause/resume. Ctrl+A: stop after this session or cancel that stop.');
      if (mode === 'archivist') logger.info('Ctrl+A: stop after current games or cancel that stop.');
      if (mode === 'oracle') logger.info('Ctrl+A: stop after current work or cancel that stop.');
      process.stdin.setRawMode(true);
      let pending: string | undefined;
      process.stdin.on('data', data => {
        const key = data.toString().toUpperCase();
        if (pending) {
          if (key === 'Y') void this.shutdown(pending);
          else logger.info('Exit cancelled.');
          pending = undefined;
        } else if (key === 'R') {
          void import('./services.js').then(runtime => runtime.retryService());
        } else if (key === 'Q' || (key === 'K' && desktop)) {
          pending = key;
          logger.info(headless ? 'Exit and close this headless game? [Y/N]'
            : key === 'K' ? 'Exit and request that Civilization V close? [Y/N]'
            : desktop ? 'Exit and leave Civilization V running? [Y/N]' : 'Exit Vox Deorum? [Y/N]');
        } else if (key === '\x03' && ['webui', 'start', 'telepathist'].includes(mode)) {
          void this.shutdown('SIGINT');
        }
      });
      this.register('dashboard-input', async () => { process.stdin.setRawMode(false); });
    }
  }

  /** Give a command failure the same cleanup and terminal diagnostics as a runtime failure. */
  async fail() {
    process.exitCode = 1;
    await this.shutdown('command-failed');
  }

  /**
   * Execute all registered hooks in order, then exit.
   * SIGINT or SIGBREAK during shutdown skips the remaining hooks and exits at once.
   */
  async shutdown(signal: string, closeDesktop?: () => Promise<void>): Promise<void> {
    if (this.shuttingDown) {
      if (signal !== 'SIGINT' && signal !== 'SIGBREAK') return;
      // Registering a SIGINT listener suppresses Node's default terminate-on-Ctrl+C, so this
      // is the only way out while a slow or stuck hook is still running.
      logger.warn(`Received ${signal} during shutdown; exiting now.`);
      process.exit(130); // 128 + SIGINT
    }
    this.shuttingDown = true;
    if (process.env.VD_LAUNCH_MODE) {
      const runtime = await import('./services.js');
      runtime.cancelRestarts();
    }

    logger.info(`Received ${signal}, shutting down gracefully... (press Ctrl+C again to force-quit)`);

    const closeFailed = (error: unknown) => {
      logger.error(`Could not close Civilization V. Check the game window. ${String(error)}`);
      process.exitCode = 1;
      return undefined;
    };
    if (!closeDesktop && signal === 'K' && process.env.VD_LAUNCH_MODE && process.env.VD_LAUNCH_MODE !== 'headless') {
      const { desktopCloser } = await import('./services.js');
      const { voxCivilization } = await import('../../game/vox-civilization.js');
      closeDesktop = await desktopCloser(voxCivilization.getProcessId()).catch(closeFailed);
    }

    for (const [name, hook] of this.hooks) {
      try {
        logger.debug(`Running shutdown hook: ${name}`);
        if (!process.env.VD_LAUNCH_MODE) await hook();
        else await Promise.race([hook(), new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Shutdown timed out: ' + name)), 60_000).unref();
        })]);
      } catch (error) {
        process.exitCode = 1;
        logger.error(`Error in shutdown hook '${name}':`, error);
      }
    }

    if (process.env.VD_LAUNCH_MODE) {
      const { stopServices, reportFailure } = await import('./services.js');
      if (closeDesktop) await closeDesktop().catch(closeFailed);
      if (process.exitCode) reportFailure();
      await stopServices();
      const { finishStoppedInstance } = await import('../../game/instance.js');
      try { finishStoppedInstance(process.env.VD_INSTANCE_DIR!); }
      catch (error) { logger.warn('Could not clean launch files', error); }
      if (process.exitCode && process.stdin.isTTY && !process.env.CI && !process.env.VD_ISOLATED_RUN_DIR &&
          process.env.VD_LAUNCH_MODE !== 'headless') {
        const { createInterface } = await import('node:readline/promises');
        const terminal = createInterface({ input: process.stdin, output: process.stderr });
        await terminal.question('Press Enter to close.');
        terminal.close();
      }
    }
    process.exit(process.exitCode ?? 0);
  }

  /**
   * Whether the process is currently shutting down.
   */
  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }
}

/**
 * Singleton ProcessManager instance.
 *
 * @example
 * ```typescript
 * import { processManager } from './agents/runtime/process-manager.js';
 * processManager.register('my-service', async () => { ... });
 * ```
 */
export const processManager = new ProcessManager();
