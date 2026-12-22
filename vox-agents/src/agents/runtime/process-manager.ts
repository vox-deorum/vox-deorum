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
    if (process.stdin.isTTY && ['webui', 'start', 'strategist', 'headless'].includes(mode)) {
      logger.info('Q: exit Vox Deorum. K: also close the connected desktop game.');
      process.stdin.setRawMode(true);
      let pending: string | undefined;
      process.stdin.on('data', data => {
        const key = data.toString().toUpperCase();
        if (pending) {
          if (key === 'Y') void this.shutdown(pending);
          else logger.info('Exit cancelled.');
          pending = undefined;
        } else if (key === 'Q' || key === 'K') {
          pending = key;
          logger.info(key === 'K' ? 'Exit and close the game? [Y/N]' : 'Exit Vox Deorum? [Y/N]');
        } else if (key === '\x03' && ['webui', 'start'].includes(mode)) {
          void this.shutdown('SIGINT');
        }
      });
      this.register('dashboard-input', async () => { process.stdin.setRawMode(false); });
    }
  }

  /**
   * Execute all registered hooks in order, then exit.
   * A second signal skips the remaining hooks and exits at once.
   */
  async shutdown(signal: string): Promise<void> {
    if (this.shuttingDown) {
      // Registering a SIGINT listener suppresses Node's default terminate-on-Ctrl+C, so this
      // is the only way out while a slow or stuck hook is still running.
      logger.warn(`Received ${signal} during shutdown; exiting now.`);
      process.exit(130); // 128 + SIGINT
    }
    this.shuttingDown = true;

    logger.info(`Received ${signal}, shutting down gracefully... (press Ctrl+C again to force-quit)`);

    const closeFailed = (error: unknown) => {
      logger.error(`Could not close Civilization V. Check the game window. ${String(error)}`);
      process.exitCode = 1;
    };
    let closeDesktop;
    if (signal === 'K' && process.env.VD_LAUNCH_MODE && process.env.VD_LAUNCH_MODE !== 'headless') {
      const { desktopCloser } = await import('./services.js');
      const { voxCivilization } = await import('../../game/vox-civilization.js');
      closeDesktop = await desktopCloser(voxCivilization.getProcessId()).catch(closeFailed);
    }

    for (const [name, hook] of this.hooks) {
      try {
        logger.debug(`Running shutdown hook: ${name}`);
        await hook();
      } catch (error) {
        logger.error(`Error in shutdown hook '${name}':`, error);
      }
    }

    if (process.env.VD_LAUNCH_MODE) {
      const { stopServices } = await import('./services.js');
      if (closeDesktop) await closeDesktop().catch(closeFailed);
      await stopServices();
      const { finishStoppedInstance } = await import('../../game/instance.js');
      try { finishStoppedInstance(process.env.VD_INSTANCE_DIR!); }
      catch (error) { logger.warn('Could not clean launch files', error); }
      if (process.exitCode && process.stdin.isTTY && !process.env.CI &&
          ['webui', 'start', 'strategist'].includes(process.env.VD_LAUNCH_MODE)) {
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
