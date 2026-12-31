/** Saving the open game, with a stand-in for the Bridge and the player's save folder. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saveOpenGame } from '../../../src/game/save-game.js';

let documents: string;
let folder: string;

beforeEach(async () => {
  documents = await fs.mkdtemp(path.join(os.tmpdir(), 'vd-save-'));
  vi.stubEnv('DB_DOCUMENTS_PATH', documents);
  folder = path.join(documents, 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single');
  await fs.mkdir(folder, { recursive: true });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await fs.rm(documents, { recursive: true, force: true });
});

/** A whole save ends like this, whatever is in it. */
const whole = Buffer.from([1, 2, 0x00, 0x00, 0xff, 0xff]);

/** Answer VD's scripts like Civ V: name the game, write the save, then report it. */
function openGame(title: string, file?: Buffer) {
  let saved = '';
  const answer = vi.fn(async (_url: string, init: { body: string }) => {
    const { script } = JSON.parse(init.body);
    let result: unknown = saved;
    if (script.includes('UI.SaveGame')) {
      saved = script.match(/name = \{\}, "(.*?)"/)[1];
      if (file) await fs.writeFile(path.join(folder, `${saved}.Civ5Save`), file);
      result = true;
    } else if (script.includes('GetCivilizationShortDescription')) result = title;
    return { json: async () => ({ success: true, result }) };
  });
  vi.stubGlobal('fetch', answer);
  return answer;
}

it('saves under a new name and keeps an older save of the same turn', async () => {
  await fs.writeFile(path.join(folder, 'Rome, turn 98.Civ5Save'), 'older');
  openGame('Rome, turn 98', whole);
  const saved = await saveOpenGame('http://bridge');
  expect(saved).toHaveProperty('name');
  expect(await fs.readFile(path.join(folder, 'Rome, turn 98.Civ5Save'), 'utf8')).toBe('older');
  expect(await fs.readFile(path.join(folder, `${(saved as { name: string }).name}.Civ5Save`))).toEqual(whole);
});

it('reports a problem without a whole file, outside the turn, and without a Bridge', async () => {
  for (const file of [undefined, whole.subarray(0, 3)]) {
    openGame('Rome, turn 98', file);
    expect(await saveOpenGame('http://bridge')).toHaveProperty('problem');
  }
  const answer = openGame('');
  expect(await saveOpenGame('http://bridge')).toHaveProperty('problem');
  expect(answer).toHaveBeenCalledTimes(1);
  expect(await saveOpenGame(undefined)).toHaveProperty('problem');
});
