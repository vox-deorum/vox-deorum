/** Saved setups on disk: finding, auto-saving, renaming, deleting and dating them, and the routes that do it. */
import fs, { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { testServer } from '../../../../../scripts/tests/loopback-server.js';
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
import { openSetup, savedSetups } from '../../../../src/strategist/session/setups.js';

const app = express();
app.use(express.json());
app.use('/api/session', sessionRoutes);
const server = testServer(app);

/** Write a setup file with one seat led by the named strategist. Its ID is its first name. */
const write = (name: string, strategist: string, extra = {}) => writeFile(
  join(folder.dir, `${name}.json`), JSON.stringify({ id: name, type: 'strategist', autoPlay: false, llmPlayers: { 1: { strategist } }, ...extra }));
/** Save through the API. */
const save = (filename: string, strategist = 'new', previousName?: string, extra: object = {}) => request(server).post('/api/session/save')
  .send({ filename, previousName, config: { type: 'strategist', autoPlay: false, llmPlayers: { 1: { strategist } }, ...extra } });
/** Save the player's choices, which need no name of their own. */
const saveChoices = (filename: string, strategist: string, extra: object = {}) => request(server).post('/api/session/save')
  .send({ filename, automatic: true, config: { name: filename, type: 'strategist', autoPlay: false, llmPlayers: { 1: { strategist } }, ...extra } });
/** The setups the portal lists, by name. */
const listed = async () => Object.fromEntries((await request(server).get('/api/session/configs')).body.configs
  .map((config: { name: string }) => [config.name, config]));
/** The strategist of the setup with a name. */
const leaderOf = async (name: string) => (await listed())[name]?.llmPlayers[1].strategist;

beforeEach(async () => { folder.dir = await mkdtemp(join(tmpdir(), 'vd-setups-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder.dir, { recursive: true, force: true });
});

describe('saved setups', () => {
  it('finds nothing for an unknown ID or without a folder', async () => {
    expect(await savedSetups.find('Friday')).toBeUndefined();
    await rm(folder.dir, { recursive: true });
    expect(await savedSetups.find('Friday')).toBeUndefined();
  });

  it('keeps a renamed setup, its ID, its date and its seating record', async () => {
    await write('Friday', 'old');
    await writeFile(join(folder.dir, 'Friday.seating.json'), '{}');
    await savedSetups.recordPlayed('Friday');
    const { lastPlayed } = (await listed()).Friday;

    expect((await save('Saturday', 'new', 'Friday')).status).toBe(200);

    expect(await listed()).toEqual({ Saturday: expect.objectContaining({ lastPlayed, id: 'Friday' }) });
    expect(await savedSetups.find('Friday')).toMatchObject({ name: 'Saturday', llmPlayers: { 1: { strategist: 'new' } } });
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
    ['deleted', () => request(server).delete('/api/session/config/Friday.json')],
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
    await writeFile(join(folder.dir, 'Friday.json'), '{ "id": "friday-id", broken');
    await expect(savedSetups.find('friday-id')).rejects.toThrow('Friday');
  });

  it('still knows whose a file is after it was cut short', async () => {
    await save('Friday');
    const file = join(folder.dir, 'Friday.json');
    const { id } = (await listed()).Friday;
    const content = await readFile(file, 'utf-8');
    await writeFile(file, content.slice(0, content.length / 2));
    await expect(savedSetups.find(id)).rejects.toThrow('Friday');
  });

  it('refuses a file copied by hand with its ID, since either could be the game\'s', async () => {
    await write('Friday', 'old');
    await write('Copy', 'other', { id: 'Friday' });
    await expect(savedSetups.find('Friday')).rejects.toThrow(/Friday\.json.*Copy\.json|Copy\.json.*Friday\.json/);
    await expect(openSetup('Copy')).rejects.toMatchObject({ status: 400 });
  });

  it('replaces an ID a game cannot record', async () => {
    await write('Friday', 'old', { id: 42 });
    expect((await openSetup('Friday')).id).toEqual(expect.any(String));
  });

  it('never overwrites a file whose name stands for another setup', async () => {
    await write('Friday', 'first');
    await write('Friday.json', 'second', { id: undefined });
    await expect(openSetup('Friday.json')).rejects.toMatchObject({ status: 400 });
    expect(await leaderOf('Friday')).toBe('first');
  });

  it('gives every setup its own ID, also a copy, and keeps it through an edit', async () => {
    await write('Friday', 'old');
    await save('Copy', 'old', undefined, { id: 'Friday' });
    const { id } = (await listed()).Copy;
    expect(id).toEqual(expect.any(String));
    expect(id).not.toBe('Friday');
    await save('Copy', 'edited', 'Copy', { id: 'Friday' });
    expect((await listed()).Copy.id).toBe(id);
    expect((await savedSetups.find(id))?.llmPlayers[1].strategist).toBe('edited');
  });

  it('gives a setup from before IDs one when it is played, and keeps it', async () => {
    await write('Friday', 'old', { id: undefined });
    const { id, updatedAt } = await openSetup('Friday');
    expect(id).toEqual(expect.any(String));
    expect(await openSetup('Friday')).toMatchObject({ id, updatedAt });
    expect((await savedSetups.find(id))?.name).toBe('Friday');
    // The page compares this to notice later changes.
    expect((await listed()).Friday.updatedAt).toBe(updatedAt);
  });

  it('plays only a setup that exists and can be read', async () => {
    await write('Broken', 'x', { game: null });
    await expect(openSetup('Missing')).rejects.toMatchObject({ status: 404 });
    await expect(openSetup('Broken')).rejects.toMatchObject({ status: 400 });
  });

  describe('saving what the player chose', () => {
    it('uses the setup that already does the same, whatever its name', async () => {
      expect((await saveChoices('3 LLM leaders', 'a')).body.name).toBe('3 LLM leaders');
      await save('Weekend', 'a', '3 LLM leaders');
      expect((await saveChoices('3 LLM leaders', 'a')).body.name).toBe('Weekend');
      expect(Object.keys(await listed())).toEqual(['Weekend']);
    });

    it('never replaces another setup with the name', async () => {
      await write('3 llm leaders', 'edited');
      const names = [];
      for (const strategist of ['a', 'b', 'a']) names.push((await saveChoices('3 LLM leaders', strategist)).body.name);
      expect(names).toEqual(['3 LLM leaders 2', '3 LLM leaders 3', '3 LLM leaders 2']);
      expect(await leaderOf('3 llm leaders')).toBe('edited');
    });

    it('saves one setup when two pages choose the same at once', async () => {
      const results = await Promise.all([saveChoices('Same', 'a'), saveChoices('Same', 'a')]);
      expect(results.map(result => result.body.name)).toEqual(['Same', 'Same']);
    });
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
    expect((await request(server).delete('/api/session/config/Friday.json')).status).toBe(200);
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
    await request(server).post('/api/session/save').send({ filename: 'Friday', config: { type: 'strategist', llmPlayers: {}, lastPlayed: 'x', updatedAt: 'x', filename: 'x' } });
    const file = JSON.parse(await readFile(join(folder.dir, 'Friday.json'), 'utf8'));
    for (const field of ['lastPlayed', 'updatedAt', 'filename']) expect(file).not.toHaveProperty(field);
  });
});
