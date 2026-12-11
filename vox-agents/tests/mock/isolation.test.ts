import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { startUnownedHttpFixture } from '../../../scripts/tests/unowned-http-fixture.mjs';
import { spawnMockArchivist } from '../helpers/mock-archivist.js';
import { launchMockFixture } from '../helpers/launch-mock-fixture.mjs';

it('rejects fetch, raw TCP and an Archivist child request to another process', async () => {
  const fixture = await startUnownedHttpFixture(launchMockFixture);
  try {
    await expect(fetch(fixture.url)).rejects.toMatchObject({
      cause: { code: 'ERR_TEST_UNOWNED_ENDPOINT' },
    });
    const socket = connect(fixture.port, '127.0.0.1');
    await expect(once(socket, 'connect')).rejects.toMatchObject({ code: 'ERR_TEST_UNOWNED_ENDPOINT' });

    const probe = fileURLToPath(new URL('../helpers/mock-archivist-network-probe.mjs', import.meta.url));
    const child = spawnMockArchivist(probe, [fixture.url], { stdio: 'ignore' });
    const [code] = await once(child, 'exit');
    expect(code).toBe(0);
    expect(await fixture.connections()).toBe(0);
  } finally {
    await fixture.close();
  }
});

it('allows fetch to an open worker-owned HTTP fixture and stops allowing it after close', async () => {
  const server = createServer((_request, response) => response.end('fixture'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  const url = `http://localhost:${address.port}`;
  try {
    expect(await (await fetch(url)).text()).toBe('fixture');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  await expect(once(connect(address.port, '127.0.0.1'), 'connect')).rejects.toMatchObject({
    code: 'ERR_TEST_UNOWNED_ENDPOINT',
  });
});

it('rejects unfaked asynchronous and synchronous executable launches', () => {
  expect(() => spawn(process.execPath, ['--version'])).toThrow(expect.objectContaining({
    code: 'ERR_TEST_UNFAKED_PROCESS',
  }));
  expect(() => spawnSync(process.execPath, ['--version'])).toThrow(expect.objectContaining({
    code: 'ERR_TEST_UNFAKED_PROCESS',
  }));
});
