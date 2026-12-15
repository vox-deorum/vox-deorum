/**
 * Tests for the HTTP error contract at the route wrapper and the global handler.
 *
 * An unexpected exception returns 500 with a generic envelope. The thrown text
 * appears as `details` only when NODE_ENV is development.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { handleAPIError } from '../../../src/utils/api.js';
import { globalErrorHandler } from '../../../src/index.js';

const diagnostic = 'fake-diagnostic-9f2c';

/** Set NODE_ENV, or remove it when the value is undefined. */
function setNodeEnv(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = value;
  }
}

/** Throw the fixture diagnostic as an Error or as a plain value. */
function throwDiagnostic(kind: string): never {
  if (kind === 'error') throw new Error(diagnostic);
  throw diagnostic;
}

describe('HTTP error contract', () => {
  let server: Server;
  let baseUrl: string;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeAll(async () => {
    const app = express();
    app.get('/wrapped/:kind', async (req, res) => {
      await handleAPIError(res, '/wrapped', async () => throwDiagnostic(req.params.kind));
    });
    app.get('/global/:kind', (req, _res) => {
      throwDiagnostic(req.params.kind);
    });
    app.use(globalErrorHandler);

    server = createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(() => {
    setNodeEnv(originalNodeEnv);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const paths = [
    { path: 'wrapped', pathName: 'the route wrapper' },
    { path: 'global', pathName: 'the global handler' }
  ];
  const kinds = [
    { kind: 'error', kindName: 'an Error' },
    { kind: 'value', kindName: 'a plain value' }
  ];
  const closedEnvironments = [
    { env: 'test', envName: 'test' },
    { env: 'production', envName: 'production' },
    { env: undefined, envName: 'unset' }
  ];

  const closedCases = paths.flatMap(({ path, pathName }) =>
    kinds.flatMap(({ kind, kindName }) =>
      closedEnvironments.map(({ env, envName }) => ({ path, kind, env, pathName, kindName, envName }))));

  it.each(closedCases)(
    '$pathName returns a generic 500 for $kindName with NODE_ENV $envName',
    async ({ path, kind, env }) => {
      setNodeEnv(env);
      const response = await fetch(`${baseUrl}/${path}/${kind}`);
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error' }
      });
      expect(JSON.stringify(body)).not.toContain(diagnostic);
    }
  );

  const developmentCases = paths.flatMap(({ path, pathName }) =>
    kinds.map(({ kind, kindName }) => ({ path, kind, pathName, kindName })));

  it.each(developmentCases)(
    '$pathName includes the thrown text for $kindName as details in development',
    async ({ path, kind }) => {
      setNodeEnv('development');
      const response = await fetch(`${baseUrl}/${path}/${kind}`);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal server error', details: diagnostic }
      });
    }
  );
});
