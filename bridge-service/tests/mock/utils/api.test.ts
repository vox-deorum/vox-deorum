/**
 * Tests for the API error handler wrapper.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { handleAPIError } from '../../../src/utils/api.js';

describe('handleAPIError', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.get('/explode/:kind', async (req, res) => {
      await handleAPIError(res, '/explode', async () => {
        if (req.params.kind === 'error') throw new Error('boom');
        throw 'plain string failure';
      });
    });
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

  it('should return a coded 500 for an Error and a thrown value', async () => {
    for (const kind of ['error', 'value']) {
      const response = await fetch(`${baseUrl}/explode/${kind}`);
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code: 'INTERNAL_ERROR' }
      });
    }
  });
});
