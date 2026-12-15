/** Verify Chinese database input and output through both real MCP transports. */
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gameDatabase } from '../../../src/server.js';
import { configureGameDatabase } from '../../fixtures/game-database.js';
import { config } from '../../../src/utils/config.js';
import { isolateExternalManagers, readPublishedUrl } from '../../fixtures/server-process.js';

describe('Chinese source MCP transport contract', () => {
  it('should return matching Chinese database results through HTTP and stdio', async () => {
    const language = 'zh_CN';
    const previous = {
      type: config.transport.type,
      host: config.transport.host,
      port: config.transport.port,
      eventPipeEnabled: config.bridgeService.eventPipe.enabled,
      shutdownFile: process.env.MCP_SHUTDOWN_URL_FILE,
    };
    const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'mcp-source-transport-'));
    const shutdownFile = path.join(tempDirectory, 'shutdown-url.txt');
    let closeHttpServer: (() => Promise<void>) | undefined;
    let httpClient: Client | undefined;
    let stdioClient: Client | undefined;

    // Isolate external services while preserving the production MCP server,
    // transport implementations, and registration graph.
    const restoreManagers = await isolateExternalManagers();
    const closeDatabase = await configureGameDatabase(gameDatabase, language);

    try {
      config.transport.type = 'http';
      config.transport.host = '127.0.0.1';
      config.transport.port = 0;
      config.bridgeService.eventPipe.enabled = false;
      process.env.MCP_SHUTDOWN_URL_FILE = shutdownFile;

      // Import after setting the file path because the HTTP module snapshots it.
      const { startHttpServer } = await import('../../../src/http.js');
      closeHttpServer = await startHttpServer(false);
      const shutdownUrl = await readPublishedUrl(shutdownFile);
      httpClient = new Client({ name: 'http-contract-client', version: '1.0.0' });
      await httpClient.connect(new StreamableHTTPClientTransport(new URL(shutdownUrl.replace(/\/shutdown$/, '/mcp'))));

      const stdioBootstrap = fileURLToPath(new URL('../../fixtures/start-source-stdio.ts', import.meta.url));
      stdioClient = new Client({ name: 'stdio-contract-client', version: '1.0.0' });
      const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
      const stdioTransport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', stdioBootstrap],
        cwd: process.cwd(),
        env: { ...environment, FIXTURE_LANGUAGE: language, DB_LANGUAGE: language },
      });
      await stdioClient.connect(stdioTransport);

      const civilizationName = '\u7f57\u9a6c';
      const technologyName = '\u519c\u4e1a';
      for (const client of [httpClient, stdioClient]) {
        const civilizations = await query(client, 'get-civilization', {});
        expect(civilizations.Items).toContainEqual(expect.objectContaining({
          Type: 'CIVILIZATION_ROME', Name: civilizationName
        }));
        const technologies = await query(client, 'get-technology', {});
        expect(technologies.Items).toContainEqual(expect.objectContaining({
          Type: 'TECH_AGRICULTURE', Name: technologyName
        }));
        const search = await query(client, 'search-database', { Keywords: [civilizationName, technologyName] });
        expect(search[`Civilization: ${civilizationName}`]).toMatchObject({ Name: civilizationName });
        expect(search[`Technology: ${technologyName}`]).toMatchObject({ Name: technologyName });
      }
    } finally {
      await stdioClient?.close();
      await httpClient?.close();
      await closeHttpServer?.();
      await closeDatabase();
      restoreManagers();
      config.transport.type = previous.type;
      config.transport.host = previous.host;
      config.transport.port = previous.port;
      config.bridgeService.eventPipe.enabled = previous.eventPipeEnabled;
      if (previous.shutdownFile === undefined) delete process.env.MCP_SHUTDOWN_URL_FILE;
      else process.env.MCP_SHUTDOWN_URL_FILE = previous.shutdownFile;
      await rm(tempDirectory, { recursive: true, force: true });
    }
  }, 30000);
});

/** Read successful structured results from either transport. */
async function query(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toBeDefined();
  return result.structuredContent!;
}
