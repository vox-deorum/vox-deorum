/**
 * Service monitoring routes: health readiness, statistics and the discovery root.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { app } from '../../../src/index.js';
import bridgeService from '../../../src/service.js';
import { dllConnector } from '../../../src/services/dll-connector.js';
import { pauseManager } from '../../../src/services/pause-manager.js';

describe('Service monitoring routes', () => {
  let server: Server;
  let baseUrl: string;

  /** Fetch a route and parse its JSON body. */
  async function getJson(path: string): Promise<{ status: number; body: any }> {
    const response = await fetch(`${baseUrl}${path}`);
    return { status: response.status, body: await response.json() };
  }

  beforeAll(async () => {
    server = createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('should report readiness, statistics and unknown routes over HTTP', async () => {
    try {
      const offline = await getJson('/health');
      expect(offline.status).toBe(200);
      expect(offline.body).toMatchObject({
        success: true,
        result: { success: false, dll_connected: false }
      });

      await bridgeService.start();

      const online = await getJson('/health');
      expect(online.body.result).toMatchObject({ success: true, dll_connected: true });
      expect(typeof online.body.result.uptime).toBe('number');

      const discovery = await getJson('/');
      expect(discovery.body.result).toMatchObject({
        service: 'Vox Deorum Bridge Service',
        endpoints: { health: '/health', stats: '/stats', shutdown: 'POST /shutdown' }
      });

      const idle = await getJson('/stats');
      expect(idle.body.result).toMatchObject({
        dll: { connected: true, pendingRequests: 0, reconnectAttempts: 0 },
        eventPipe: { enabled: false, clients: 0 },
        sse: { activeClients: 0, eventPipeStats: { enabled: false, clients: 0 } }
      });
      expect(idle.body.result.memory.used).toBeGreaterThan(0);
      expect(typeof idle.body.result.uptime).toBe('number');

      const pending = dllConnector.send({ type: 'unanswered_request' }, 200);
      const busy = await getJson('/stats');
      expect(busy.body.result.dll.pendingRequests).toBe(1);

      expect(await pending).toMatchObject({ success: false, error: { code: 'CALL_TIMEOUT' } });
      const settled = await getJson('/stats');
      expect(settled.body.result.dll.pendingRequests).toBe(0);

      const missing = await getJson('/missing');
      expect(missing.status).toBe(404);
      expect(missing.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    } finally {
      await bridgeService.shutdown();
      pauseManager.finalize();
    }
  });
});
