/**
 * Start the source stdio MCP Server for one real-tier test file. It connects to the run's Bridge Service and
 * event pipe from the environment and exits once its client closes.
 */
import { exitWhenClientCloses } from './fixtures/server-process.js';
import { config } from '../src/utils/config.js';
import { startStdioServer } from '../src/stdio.js';

config.transport.type = 'stdio';
exitWhenClientCloses(await startStdioServer(false));
