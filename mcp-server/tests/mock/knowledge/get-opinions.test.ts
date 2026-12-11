import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as playerInformation from '../../../src/knowledge/getters/player-information.js';
import * as playerOpinions from '../../../src/knowledge/getters/player-opinions.js';
import * as playerSummary from '../../../src/knowledge/getters/player-summary.js';
import createGetOpinionsTool from '../../../src/tools/knowledge/get-opinions.js';
import { connectToolClient } from '../tool-client.js';

const tool = createGetOpinionsTool();
let client: Awaited<ReturnType<typeof connectToolClient>>;

beforeEach(async () => {
  vi.spyOn(playerInformation, 'getPlayerInformations').mockResolvedValue([
    { Key: 0, TeamID: 0, Civilization: 'Rome', Leader: 'Augustus', IsMajor: 1 } as any,
    { Key: 1, TeamID: 1, Civilization: 'Egypt', Leader: 'Ramesses', IsMajor: 1 } as any,
    { Key: 22, TeamID: 22, Civilization: 'Geneva', Leader: 'City State', IsMajor: 0 } as any,
    { Key: 3, TeamID: 3, Civilization: 'Greece', Leader: 'Alexander', IsMajor: 1 } as any,
    // A defeated player still has an identity, but no live summary or opinion.
    { Key: 4, TeamID: 4, Civilization: 'Persia', Leader: 'Darius', IsMajor: 1 } as any,
  ]);
  vi.spyOn(playerSummary, 'getPlayerSummaries').mockResolvedValue([
    { Key: 0, Player0: 2, Player1: 2 },
    { Key: 1, Player0: 1, Player1: 2 },
    { Key: 22, Player0: 1, Player1: 1 },
    { Key: 3, Player0: 0, Player1: 0 },
  ] as any);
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
  });
});
