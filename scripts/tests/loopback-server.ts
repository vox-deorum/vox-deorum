/**
 * HTTP servers for Supertest that only this process can answer. `request(app)` listens on all addresses but calls
 * 127.0.0.1, where macOS sends the request to another program that already holds that port there.
 */

import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import { afterAll, beforeAll, onTestFinished } from 'vitest';

/** Listen on a free port of 127.0.0.1. */
async function open(server: Server): Promise<void> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}

/** Stop listening and drop the connections that are still open, such as those of an aborted request. */
async function close(server: Server): Promise<void> {
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/** Serve an app to all tests of a file. Call it at the top of the file and pass the result to Supertest. */
export function testServer(app: RequestListener): Server {
  const server = createServer(app);
  beforeAll(() => open(server));
  afterAll(() => close(server));
  return server;
}

/** Serve an app that one test makes for itself, until that test ends. */
export async function listenForTest(app: RequestListener): Promise<Server> {
  const server = createServer(app);
  await open(server);
  onTestFinished(() => close(server));
  return server;
}
