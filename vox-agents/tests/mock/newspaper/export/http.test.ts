/** Verify fixture availability, asset boundaries, and export routes through the renderer test host. */
import { afterAll, afterEach, beforeAll, describe, it, expect } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { startNewspaperHost } from '../../../../src/newspaper/export/http.js';
import { NewspaperBrowserUnavailableError } from '../../../../src/newspaper/export/browser.js';
import { mountReplayRoutes } from '../../../../src/newspaper/replay/http.js';
import { ReplaySession } from '../../../../src/newspaper/replay/session.js';
import { createNewspaperBundle, createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

const defaultSample = '/newspaper/fixtures/steam-press-broadsheet-ordinary.json';
const extraSample = '/newspaper/fixtures/endless-scroll-ordinary.json';
const exportPath = '/api/newspaper/export';
let root: string;
let directory: string;
let fixtureDirectory: string;
const hosts: Awaited<ReturnType<typeof startNewspaperHost>>[] = [];

/** Send requests to the listening server and close all hosts after each test. */
async function connect(options: Parameters<typeof startNewspaperHost>[0]) {
  const host = await startNewspaperHost(options);
  hosts.push(host);
  return request(host.url);
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.close()));
});

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'vd-newspaper-host-'));
  directory = path.join(root, 'reader');
  fixtureDirectory = path.join(root, 'fixtures');
  await Promise.all([mkdir(directory), mkdir(fixtureDirectory)]);
  await Promise.all([
    writeFile(path.join(directory, 'sample.json'), JSON.stringify({ issueId: 'packaged-sample' })),
    writeFile(path.join(fixtureDirectory, path.basename(defaultSample)), JSON.stringify({ issueId: 'source-sample' })),
    writeFile(path.join(fixtureDirectory, path.basename(extraSample)), JSON.stringify({ issueId: 'source-wire' })),
    writeFile(path.join(root, 'private.json'), 'outside-static-roots'),
  ]);
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe('newspaper loopback host', () => {
  it('should parse replay settings and serve injected routes before the fallbacks', async () => {
    const session = Object.assign(new ReplaySession(), {
      /** Echo parsed settings without opening a recording. */
      async configure(settings: unknown) { return { settings }; },
      /** Return an identifiable replay state for the GET route. */
      async getState() { return { turn: 12 }; },
    });
    const client = await connect({
      /** Mount injected routes under both the API and reader prefixes. */
      mountApplicationRoutes(app) {
        mountReplayRoutes(app, () => session);
        app.get('/newspaper/session', (_req, res) => res.send('session'));
      },
    });
    const settings = { databasePath: 'recording.db', receiverPlayerID: 0, fromTurn: 5, toTurn: 10, publicationInterval: 2 };
    await client.put('/api/newspaper/replay').send(settings).expect(200, { settings });
    await client.get('/api/newspaper/replay').expect(200, { turn: 12 });
    await client.get('/newspaper/session').expect(200, 'session');
    await client.get('/api/newspaper/missing').expect(404);
  });

  it('should prefer source fixtures and fall back to the single packaged sample', async () => {
    const source = await connect({ directory, fixtureDirectory });
    await source.get(defaultSample).expect(200, { issueId: 'source-sample' });
    await source.get(extraSample).expect(200, { issueId: 'source-wire' });

    const packaged = await connect({ directory, fixtureDirectory: path.join(root, 'missing-source') });
    await packaged.get(defaultSample).expect(200, { issueId: 'packaged-sample' });
    await packaged.get(extraSample).expect(404);
  });

  it('should keep fixture and reader files contained inside their configured directories', async () => {
    const client = await connect({ directory, fixtureDirectory });
    for (const prefix of ['/newspaper/fixtures', '/newspaper']) {
      const response = await client.get(prefix + '/%2e%2e%2fprivate.json').expect(404);
      expect(response.text).not.toContain('outside-static-roots');
    }
  });

  it('should protect injected routes outside the newspaper prefixes', async () => {
    const client = await connect({
      /** Exercise an application route with its own URL namespace. */
      mountApplicationRoutes(app) {
        app.post('/api/replay', (_req, res) => res.json({ turn: 12 }));
      },
    });
    await client.post('/api/replay').set('Host', 'attacker.test').expect(403);
    await client.post('/api/replay').set('Origin', 'https://attacker.test').expect(403);
    await client.options('/api/replay').set('Host', 'attacker.test')
      .set('Origin', 'http://localhost').set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Private-Network', 'true').expect(403);
    await client.post('/api/replay').expect(200, { turn: 12 });
  });

  it('should distinguish browser unavailability from invalid export input', async () => {
    const client = await connect({
      /** Simulate validation followed by an unavailable browser for a valid issue. */
      async exportIssue(body) {
        if (!(body as { issueId?: string }).issueId) throw new Error('Invalid issue');
        throw new NewspaperBrowserUnavailableError('Browser unavailable');
      },
    });
    await client.post(exportPath).send({}).expect(400);
    await client.post(exportPath).send(createNewspaperIssue()).expect(503);
  });

  it('should block external exports and reader requests while serving local clients', async () => {
    const issue = createNewspaperIssue();
    const key = 'a'.repeat(64);
    const bundle = createNewspaperBundle();
    let published: string | undefined;
    const client = await connect({
      directory, fixtureDirectory,
      /** Make publication observable and only return a bundle for the submitted issue. */
      async exportIssue(body) {
        expect(body).toEqual(issue);
        published = key;
        return { key, bundle };
      },
    });
    for (const [header, value] of [['Host', 'attacker.test'], ['Origin', 'https://attacker.test']]) {
      await client.post(exportPath).set(header, value).send(issue).expect(403);
      await client.get(defaultSample).set(header, value).expect(403);
    }
    expect(published).toBeUndefined();
    await client.post(exportPath).send(issue).expect(200, { key, bundle });
    expect(published).toBe(key);
    await client.get(defaultSample).expect(200, { issueId: 'source-sample' });
  });
});
