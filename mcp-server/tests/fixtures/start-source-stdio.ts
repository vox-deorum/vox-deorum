/** Start the production stdio transport with external game managers isolated. */
import '../../../scripts/tests/owned-loopback.mjs';
import { configureGameDatabase } from './game-database.js';
import { serveRecordedReports } from './report-store.js';
import { gameDatabase, knowledgeManager } from '../../src/server.js';
import { config } from '../../src/utils/config.js';
import { startStdioServer } from '../../src/stdio.js';
import { exitWhenClientCloses, isolateExternalManagers } from './server-process.js';

config.transport.type = 'stdio';
config.bridgeService.eventPipe.enabled = false;
await isolateExternalManagers();
if (process.env.FIXTURE_LANGUAGE) await configureGameDatabase(gameDatabase, process.env.FIXTURE_LANGUAGE);
// Serve the recorded reports a test prepared in this folder, as the verified game's
const closeReports = process.env.FIXTURE_REPORT_STORE
  ? await serveRecordedReports(knowledgeManager, process.env.FIXTURE_REPORT_STORE)
  : undefined;

const stopServer = await startStdioServer(false);
exitWhenClientCloses(async () => {
  try {
    await stopServer();
  } finally {
    await closeReports?.();
  }
});
