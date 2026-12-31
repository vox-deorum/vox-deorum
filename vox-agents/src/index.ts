/**
 * Main entry point for Vox Agents with the portal
 * This file starts the web server and makes agents available through the UI
 */

import { processManager } from './agents/runtime/process-manager.js';
import { startWebServer } from './web/server.js';
import { prepareModelLists } from './agents/models/catalog.js';
import { prepareGameOptions } from './game/game-options.js';
import { createLogger, logStartup } from './utils/logger.js';
import config from './agents/config/load.js';

// Create logger for main entry point
const voxLogger = createLogger('VoxAgents');

/**
 * Main function to start Vox Agents with the portal
 */
async function main() {
  try {
    // Check if the portal is enabled
    if (!config.webui.enabled) {
      voxLogger.warn('The portal is disabled in configuration');
      process.exit(0);
    }

    // Start live publication when the web server binds a port.
    const actualPort = await startWebServer({ publishNewspapers: true });

    if (actualPort !== null) {
      // Read what the setup editor offers while the player is still on the first pages.
      void prepareGameOptions();
      prepareModelLists();
      logStartup('Vox Agents', '1.0.0', actualPort);
      // Open browser after successful startup
      const url = `http://127.0.0.1:${actualPort}`;
      voxLogger.info(`Opening the portal at ${url}...`);

      // Dynamic import to handle ESM module
      const open = (await import('open')).default;
      await open(url).catch(() => voxLogger.warn('Open the portal in your browser: ' + url));
    }
  } catch (error) {
    voxLogger.error('Failed to start Vox Agents:', error);
    process.exitCode = 1;
    if (!processManager.isShuttingDown) await processManager.shutdown('startup-failed');
  }
}

// Start the application
// Note: Uncaught exception handlers are already set up in utils/logger.ts
main();
