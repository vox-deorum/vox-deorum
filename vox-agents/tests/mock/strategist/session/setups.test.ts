/** Saved setups on disk: finding, renaming, deleting and dating them, and the routes that do it. */
import fs, { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const folder = vi.hoisted(() => ({ dir: '' }));

vi.mock('../../../../src/strategist/session/loop.js', () => ({ runStrategistLoop: vi.fn(async () => {}) }));
vi.mock('../../../../src/agents/config/load.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/agents/config/load.js')>(),
  getConfigsDir: () => folder.dir,
}));
vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

import sessionRoutes from '../../../../src/web/routes/session.js';
import { savedSetups } from '../../../../src/strategist/session/setups.js';

const app = express();
app.use(express.json());
app.use('/api/session', sessionRoutes);

/** Write a setup file with one seat led by the named strategist. */
const write = (name: string, strategist: string, extra = {}) => writeFile(
  join(folder.dir, `${name}.json`), JSON.stringify({ type: 'strategist', autoPlay: false, llmPlayers: { 1: { strategist } }, ...extra }));
/** Save through the API. */
const save = (filename: string, strategist = 'new', previousName?: string, extra: object = {}) => request(app).post('/api/session/save')
  .send({ filename, previousName, config: { type: 'strategist', autoPlay: false, llmPlayers: { 1: { strategist } }, ...extra } });
/** The strategist of the setup a game name finds. */
const leaderOf = async (name: string) => (await savedSetups.find(name))?.llmPlayers[1].strategist;
/** The setups the dashboard lists, by name. */
const listed = async () => Object.fromEntries((await request(app).get('/api/session/configs')).body.configs
  .map((config: { name: string }) => [config.name, config]));

beforeEach(async () => { folder.dir = await mkdtemp(join(tmpdir(), 'vd-setups-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder.dir, { recursive: true, force: true });
});

describe('saved setups', () => {
  it('finds nothing for an unknown name or without a folder', async () => {
    expect(await savedSetups.find('Friday')).toBeUndefined();
    await rm(folder.dir, { recursive: true });
    expect(await savedSetups.find('Friday')).toBeUndefined();
  });

  it('keeps a renamed setup, its former names, its date and its seating record', async () => {
    await write('Friday', 'old', { formerNames: ['Thursday'] });
    await writeFile(join(folder.dir, 'Friday.seating.json'), '{}');
    await savedSetups.recordPlayed('Friday');
    const { lastPlayed } = (await listed()).Friday;

    expect((await save('Saturday', 'new', 'Friday')).status).toBe(200);

    expect(await listed()).toEqual({ Saturday: expect.objectContaining({ lastPlayed, formerNames: ['Thursday', 'Friday'] }) });
    for (const name of ['Thursday', 'Friday', 'Saturday']) expect(await leaderOf(name)).toBe('new');
    expect(await readdir(folder.dir)).toContain('Saturday.seating.json');
  });

  it('refuses to replace a setup with a new one, whatever way its name is written', async () => {
    await write('Friday', 'old');
    for (const name of ['Friday', 'friday', 'Friday.json']) expect((await save(name)).status).toBe(409);
    expect(await leaderOf('Friday')).toBe('old');
    expect((await save('Friday', 'edited', 'Friday')).status).toBe(200);
    expect(await leaderOf('Friday')).toBe('edited');
  });

  it.each([
    ['renamed', () => save('Saturday', 'renamed', 'Friday')],
    ['deleted', () => request(app).delete('/api/session/config/Friday.json')],
  ])('does not bring back a setup that another tab %s meanwhile', async (_case, change) => {
    await write('Friday', 'old');
    await change();
    const before = await readdir(folder.dir);
    for (const name of ['Friday', 'Sunday']) {
      const res = await save(name, 'stale', 'Friday');
      expect(res.status).toBe(404);
      expect(res.body.error).toContain('Friday');
    }
    expect(await readdir(folder.dir)).toEqual(before);
    expect((await save('Friday', 'fresh')).status).toBe(200);
  });

  it.each([['the same name', 'Friday'], ['a new name', 'Saturday']])('keeps the setup as it was when saving under %s fails', async (_case, name) => {
    await write('Friday', 'old');
    await writeFile(join(folder.dir, 'Friday.seating.json'), '{}');
    const before = await readdir(folder.dir);
    vi.spyOn(fs, 'writeFile').mockImplementationOnce(async file => {
      await writeFile(String(file), '{ "half');
      throw new Error('disk full');
    });
    expect((await save(name, 'new', 'Friday')).status).toBe(500);
    expect(await readdir(folder.dir)).toEqual(before);
    expect(await leaderOf('Friday')).toBe('old');
  });

  it('gives a setup its old name back when the new version cannot take its place', async () => {
    await write('Friday', 'old');
    await writeFile(join(folder.dir, 'Friday.seating.json'), '{}');
    const before = await readdir(folder.dir);
    const { rename } = fs;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith('.tmp')) throw new Error('file is locked');
      return rename(from, to);
    });
    expect((await save('Saturday', 'new', 'Friday')).status).toBe(500);
    expect(await readdir(folder.dir)).toEqual(before);
    expect(await leaderOf('Friday')).toBe('old');
  });

  it('keeps one of two new setups saved under a name at the same time', async () => {
    const results = await Promise.all([save('Friday', 'first'), save('Friday', 'second')]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect(await leaderOf('Friday')).toBe(results[0].status === 200 ? 'first' : 'second');
  });

  it.each([
    ['a seat that is not a number', { llmPlayers: { one: { strategist: 'x' } } }],
    ['a seat without a player', { llmPlayers: { 1: null } }],
    ['game settings of another kind', { game: null }],
    ['a map that is not a path', { game: { mapScript: 5 } }],
    ['a difficulty that is not a name', { game: { difficulty: 5 } }],
    ['a civilization that is not a name', { game: { civilizations: { 1: 7 } } }],
    ['civilizations without seats', { game: { civilizations: ['CIVILIZATION_ROME'] } }],
    ['victories that are not a list', { game: { victories: 'Science' } }],
  ])('leaves out a file with %s and lists the others', async (_case, extra) => {
    await write('Broken', 'x', extra);
    await write('Friday', 'old');
    expect(Object.keys(await listed())).toEqual(['Friday']);
    await expect(savedSetups.find('Broken')).rejects.toThrow('Broken');
  });

  it('does not replace a setup with one the list would leave out', async () => {
    await write('Friday', 'old');
    expect((await save('Friday', 'new', 'Friday', { game: { civilizations: { 1: 7 } } })).status).toBe(400);
    expect(await leaderOf('Friday')).toBe('old');
  });

  it('does not take a damaged setup for a deleted one', async () => {
    await writeFile(join(folder.dir, 'Friday.json'), '{ broken');
    await expect(savedSetups.find('Friday')).rejects.toThrow('Friday');
  });

  it('prefers the setup that has a name now over one that used to', async () => {
    await write('Friday', 'old');
    await save('Saturday', 'renamed', 'Friday');
    await save('Friday', 'second');
    expect(await leaderOf('Friday')).toBe('second');
    expect(await leaderOf('Saturday')).toBe('renamed');
  });

  it('drops a former name that the setup takes back', async () => {
    await write('Friday', 'a');
    await save('Saturday', 'b', 'Friday');
    await save('Friday', 'c', 'Saturday');
    expect((await listed()).Friday.formerNames).toEqual(['Saturday']);
  });

  it('changes only the case of a name', async () => {
    await write('friday', 'old');
    expect((await save('Friday', 'new', 'friday')).status).toBe(200);
    expect((await readdir(folder.dir)).filter(file => !file.startsWith('.'))).toEqual(['Friday.json']);
    expect(await leaderOf('Friday')).toBe('new');
  });

  it.each([
    ['a missing setup', 'Saturday', 'Missing', 404],
    ['a name another setup has', 'taken', 'Friday', 409],
    ['a reserved name', 'None', 'Friday', 400],
    ['the last-played record', '.last-played', undefined, 400],
    ['moving the last-played record', 'Saturday', '.last-played', 404],
  ])('refuses %s without changing a file', async (_case, filename, previousName, status) => {
    await write('Friday', 'old');
    await write('Taken', 'other');
    await savedSetups.recordPlayed('Friday');
    const before = await readdir(folder.dir);

    expect((await save(filename, 'new', previousName)).status).toBe(status);

    expect(await readdir(folder.dir)).toEqual(before);
    expect(await leaderOf('Friday')).toBe('old');
    expect(await leaderOf('Taken')).toBe('other');
  });

  it('forgets when a deleted setup was played, and its seating record', async () => {
    await write('Friday', 'old');
    await writeFile(join(folder.dir, 'Friday.seating.json'), '{}');
    await savedSetups.recordPlayed('Friday');
    expect((await request(app).delete('/api/session/config/Friday.json')).status).toBe(200);
    expect(await savedSetups.find('Friday')).toBeUndefined();
    expect(await readdir(folder.dir)).not.toContain('Friday.seating.json');
    await write('Friday', 'again');
    expect((await listed()).Friday).not.toHaveProperty('lastPlayed');
  });

  it('survives a damaged last-played record', async () => {
    await write('Friday', 'old');
    await writeFile(join(folder.dir, '.last-played.json'), '{ broken');
    expect((await listed()).Friday).not.toHaveProperty('lastPlayed');
    await savedSetups.recordPlayed('Friday');
    expect((await listed()).Friday.lastPlayed).toEqual(expect.any(String));
  });

  it('does not save fields that only the list has', async () => {
    await request(app).post('/api/session/save').send({ filename: 'Friday', config: { type: 'strategist', llmPlayers: {}, lastPlayed: 'x', updatedAt: 'x', filename: 'x' } });
    const file = JSON.parse(await readFile(join(folder.dir, 'Friday.json'), 'utf8'));
    for (const field of ['lastPlayed', 'updatedAt', 'filename']) expect(file).not.toHaveProperty(field);
  });
});
