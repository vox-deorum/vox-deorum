import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordTurnEnd, seedPlayer, setupStore } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { gameDatabase } from '../../../src/server.js';
import * as playerOpinions from '../../../src/knowledge/getters/player-opinions.js';
import createGetOpinionsTool from '../../../src/tools/knowledge/get-opinions.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { connectToolClient } from '../tool-client.js';

const tool = createGetOpinionsTool();
const required = { Cities: 1, Population: 1, Gold: 0, GoldPerTurn: 0, Technologies: 0 };
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  store = await setupStore(10);
  await seedPlayer(store, 0, { civilization: 'Rome', leader: 'Augustus', teamID: 0 });
  await seedPlayer(store, 1, { civilization: 'Egypt', leader: 'Ramesses', teamID: 1 });
  await seedPlayer(store, 22, { civilization: 'Geneva', leader: 'City State', teamID: 22, isMajor: 0 });
  await seedPlayer(store, 3, { civilization: 'Greece', leader: 'Alexander', teamID: 3 });
  // A defeated player still has an identity, but no recorded summary or live opinion.
  await seedPlayer(store, 4, { civilization: 'Persia', leader: 'Darius', teamID: 4 });
  await recordTurnEnd(store, 10_000_050, 63, { PlayerSummaries: [
    { ...required, Key: 0, Player0: 2, Player1: 2 },
    { ...required, Key: 1, Player0: 1, Player1: 2 },
    { ...required, Key: 22, Player0: 1, Player1: 1 },
    { ...required, Key: 3, Player0: 0, Player1: 0 },
  ] });
  const romeViewOpinions = {
    OpinionFrom1: 'Delegation is open',
    OpinionTo1: 'Agreement is strong',
    OpinionFrom2: 'Delegation talks are stalled', // The identity reply has no row for seat 2.
    OpinionFrom3: 'Leaders are careful',
    OpinionTo3: 'Envoys are welcome',
    OpinionFrom22: 'A city-state view',
  };
  const egyptViewOpinions = {
    OpinionFrom0: 'Rome gives an independent assessment',
    OpinionTo0: 'Egypt evaluates Rome with care',
  };
  vi.spyOn(playerOpinions, 'getPlayerOpinions').mockImplementation(async playerID => {
    if (playerID === 0) return romeViewOpinions;
    if (playerID === 1) return egyptViewOpinions;
  });
  client = await connectToolClient(tool);
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  await store.close();
});

describe('get-opinions', () => {
  it('returns bidirectional opinions for met majors and reveals an unmet major on request', async () => {
    const defaultView = await client.call({ PlayerID: 0 });
    expect(defaultView['1']).toMatchObject({
      Civilization: 'Egypt',
      OurOpinionOfThem: ['Agreement is strong'],
      TheirOpinionOfUs: ['Delegation is open'],
    });
    expect(defaultView['3']).toBe('Unmet Major Civilization');

    const revealed = await client.call({ PlayerID: 0, RevealAll: true });
    expect(revealed['3']).toMatchObject({
      Civilization: 'Greece',
      OurOpinionOfThem: ['Envoys are welcome'],
      TheirOpinionOfUs: ['Leaders are careful'],
    });
    for (const view of [defaultView, revealed]) {
      for (const seat of ['2', '4', '22']) expect(view).not.toHaveProperty(seat);
    }

    const egyptView = await client.call({ PlayerID: 1 });
    expect(egyptView['0']).toMatchObject({
      Civilization: 'Rome',
      OurOpinionOfThem: ['Egypt evaluates Rome with care'],
      TheirOpinionOfUs: ['Rome gives an independent assessment'],
    });
    // Live opinions are read without saving
    expect(playerOpinions.getPlayerOpinions).toHaveBeenCalledWith(0, false);
  });

  it('treats a major without a recorded summary as unmet when it has opinions', async () => {
    await recordTurnEnd(store, 11_000_050, 63, { PlayerSummaries: [{ ...required, Key: 0, Player0: 2 }] });
    const view = await client.call({ PlayerID: 0 });
    expect(view['1']).toBe('Unmet Major Civilization');
    expect(view['3']).toBe('Unmet Major Civilization');
    expect(view).not.toHaveProperty('4');
  });
});
