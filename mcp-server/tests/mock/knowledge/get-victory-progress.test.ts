import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStore, seedPlayer } from '../helpers.js';
import * as victoryProgress from '../../../src/knowledge/getters/victory-progress.js';
import * as playerSummary from '../../../src/knowledge/getters/player-summary.js';
import * as cached from '../../../src/knowledge/helpers/cached.js';
import createGetVictoryProgressTool from '../../../src/tools/knowledge/get-victory-progress.js';
import { connectToolClient } from '../tool-client.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';

const tool = createGetVictoryProgressTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;

beforeEach(async () => {
  store = await setupStore(14);
  await seedPlayer(store, 0, { civilization: 'Rome', leader: 'Augustus', teamID: 0 });
  await seedPlayer(store, 1, { civilization: 'Egypt', leader: 'Ramesses', teamID: 1 });
  await seedPlayer(store, 2, { civilization: 'Greece', leader: 'Alexander', teamID: 2 });
  vi.spyOn(playerSummary, 'getPlayerSummaries').mockResolvedValue([
    { Key: 0, Player0: 2, Player1: 1 },
    { Key: 1, Player0: 1, Player1: 2 },
    { Key: 2, Player0: 0, Player1: 1 },
  ] as any);
  vi.spyOn(victoryProgress, 'getVictoryProgress').mockImplementation(async () => ({
    DominationVictory: {
      Rome: { CapitalsNeeded: 2, Contender: 'Egypt' },
      Egypt: { CapitalsNeeded: 1, Contender: 'Rome' },
      Greece: { CapitalsNeeded: 3, Contender: null },
    },
    ScienceVictory: 'Not available',
    CulturalVictory: 'Not available',
    DiplomaticVictory: 'Not available',
  } as any));
  client = await connectToolClient(tool);
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  await store.close();
});

describe('get-victory-progress', () => {
  it('returns only victory progress visible from each requested player perspective', async () => {
    const romeView = await client.call({ PlayerID: 0 });
    expect(romeView.DominationVictory).toMatchObject({
      Rome: { CapitalsNeeded: 2 },
      Egypt: { CapitalsNeeded: 1 },
    });
    expect(romeView.DominationVictory).not.toHaveProperty('Greece');

    const egyptView = await client.call({ PlayerID: 1 });
    expect(egyptView.DominationVictory).toMatchObject({
      Rome: { CapitalsNeeded: 2 },
      Egypt: { CapitalsNeeded: 1 },
      Greece: { CapitalsNeeded: 3 },
    });
  });

  it('keeps the own row and a visible rival but hides a rival with no summary', async () => {
    // Rome's own snapshot is missing; Egypt's summary records positive visibility
    // for Rome, and Greece has a victory row but no summary
    vi.mocked(playerSummary.getPlayerSummaries).mockResolvedValue([
      { Key: 1, Player0: 2, Player1: 2 },
    ] as any);
    vi.mocked(victoryProgress.getVictoryProgress).mockResolvedValue({
      DominationVictory: 'Not available',
      ScienceVictory: {
        PartsNeeded: 5,
        Contender: 'Rome',
        Rome: { PartsCompleted: 1, PartsPercentage: 20 },
      },
      CulturalVictory: {
        CivsNeeded: 2,
        Contender: 'Greece',
        Rome: { InfluentialCivs: 1, Influences: { Egypt: 'Popular (35%)', Greece: 'Exotic (10%)' }, PolicyPercentage: 50 },
        Egypt: { InfluentialCivs: 0, Influences: { Rome: 'Familiar (20%)' }, PolicyPercentage: 40 },
        Greece: { InfluentialCivs: 0, Influences: { Rome: 'Unknown (0%)' }, PolicyPercentage: 30 },
      },
      DiplomaticVictory: 'Not available',
    } as any);

    const romeView = await client.call({ PlayerID: 0 });
    expect(romeView.ScienceVictory).toMatchObject({
      PartsNeeded: 5,
      Contender: 'Rome',
      Rome: { PartsCompleted: 1 },
    });

    expect(romeView.CulturalVictory).toMatchObject({
      CivsNeeded: 2,
      Rome: { Influences: { Egypt: 'Popular (35%)' } },
      Egypt: { Influences: { Rome: 'Familiar (20%)' } },
    });
    expect(romeView.CulturalVictory).not.toHaveProperty('Greece');
    expect(romeView.CulturalVictory).not.toHaveProperty('Contender');
    expect(romeView.CulturalVictory.Rome.Influences).not.toHaveProperty('Greece');

    // The unfiltered report still carries everything the scoped report withheld
    const fullView = await client.call({});
    expect(fullView.CulturalVictory).toMatchObject({
      CivsNeeded: 2,
      Contender: 'Greece',
      Greece: { Influences: { Rome: 'Unknown (0%)' } },
    });
    expect(fullView.CulturalVictory.Rome.Influences).toHaveProperty('Greece', 'Exotic (10%)');
  });

  it('keeps shared totals and status when no player summaries are recorded', async () => {
    vi.mocked(playerSummary.getPlayerSummaries).mockResolvedValue([]);
    vi.mocked(victoryProgress.getVictoryProgress).mockResolvedValue({
      DominationVictory: {
        CapitalsNeeded: 3,
        Contender: 'Greece',
        Rome: { CapitalsControlled: ['Antium'], CapitalsPercentage: 33 },
        Egypt: { CapitalsControlled: ['Thebes'], CapitalsPercentage: 33 },
        Greece: { CapitalsControlled: ['Athens', 'Sparta'], CapitalsPercentage: 66 },
      },
      ScienceVictory: { PartsNeeded: 5, Contender: 'Greece', Rome: { PartsCompleted: 1, PartsPercentage: 20 } },
      CulturalVictory: 'Not available',
      DiplomaticVictory: {
        VotesNeeded: 32,
        Status: 'World Congress - Voting in 2 turns',
        Contender: 'Greece',
        ActiveResolutions: { "World's Fair": { Description: "Hold a fair", EnactedOn: 12 } },
        Proposals: { 'Embargo Egypt': { Proposer: 'Rome', Description: 'Stop trading with Egypt' } },
        Rome: { Delegates: 2, VictoryPercentage: 6 },
        Greece: { Delegates: 4, VictoryPercentage: 12 },
      },
    } as any);

    const romeView = await client.call({ PlayerID: 0 });
    expect(romeView.DominationVictory).toMatchObject({ CapitalsNeeded: 3, Rome: { CapitalsPercentage: 33 } });
    expect(romeView.DominationVictory).not.toHaveProperty('Contender');
    expect(romeView.DominationVictory).not.toHaveProperty('Egypt');
    expect(romeView.DominationVictory).not.toHaveProperty('Greece');

    expect(romeView.ScienceVictory).toMatchObject({ PartsNeeded: 5, Rome: { PartsCompleted: 1 } });
    expect(romeView.ScienceVictory).not.toHaveProperty('Contender');

    expect(romeView.DiplomaticVictory).toMatchObject({
      VotesNeeded: 32,
      Status: 'World Congress - Voting in 2 turns',
      ActiveResolutions: { "World's Fair": { Description: "Hold a fair", EnactedOn: 12 } },
      Rome: { Delegates: 2 },
    });
    expect(romeView.DiplomaticVictory).not.toHaveProperty('Contender');
    expect(romeView.DiplomaticVictory).not.toHaveProperty('Greece');
    expect(romeView.DiplomaticVictory.Proposals).toEqual({
      'Embargo Egypt': { Proposer: 'Rome', Description: 'Stop trading with Egypt' },
    });
  });

  it('keeps filtering when no public player identities are recorded', async () => {
    // Victory rows exist but no public identity maps any civilization to a player
    vi.spyOn(cached, 'readPublicKnowledgeBatch').mockResolvedValue([] as any);
    vi.mocked(victoryProgress.getVictoryProgress).mockResolvedValue({
      DominationVictory: {
        CapitalsNeeded: 3,
        Contender: 'Rome',
        Rome: { CapitalsControlled: ['Antium'], CapitalsPercentage: 33 },
        Greece: { CapitalsControlled: ['Athens', 'Sparta'], CapitalsPercentage: 66 },
      },
      ScienceVictory: 'Not available',
      CulturalVictory: 'Not available',
      DiplomaticVictory: 'Not available',
    } as any);

    const romeView = await client.call({ PlayerID: 0 });
    expect(romeView.DominationVictory).toEqual({ CapitalsNeeded: 3 });

    const fullView = await client.call({});
    expect(fullView.DominationVictory).toMatchObject({
      CapitalsNeeded: 3,
      Contender: 'Rome',
      Rome: { CapitalsPercentage: 33 },
      Greece: { CapitalsPercentage: 66 },
    });
  });

  it('hides a civilization with no public identity, even when a summary exists', async () => {
    // Babylon has a victory row and a summary but no public player information
    vi.mocked(playerSummary.getPlayerSummaries).mockResolvedValue([
      { Key: 0, Player0: 2, Player1: 2 },
      { Key: 1, Player0: 2, Player1: 2 },
      { Key: 3, Player0: 2, Player1: 2 },
    ] as any);
    vi.mocked(victoryProgress.getVictoryProgress).mockResolvedValue({
      DominationVictory: {
        CapitalsNeeded: 4,
        Contender: 'Babylon',
        Rome: { CapitalsControlled: ['Antium'], CapitalsPercentage: 25 },
        Babylon: { CapitalsControlled: ['Babylon', 'Nineveh'], CapitalsPercentage: 50 },
      },
      ScienceVictory: 'Not available',
      CulturalVictory: 'Not available',
      DiplomaticVictory: 'Not available',
    } as any);

    const romeView = await client.call({ PlayerID: 0 });
    expect(romeView.DominationVictory).toMatchObject({ CapitalsNeeded: 4, Rome: { CapitalsPercentage: 25 } });
    expect(romeView.DominationVictory).not.toHaveProperty('Babylon');
    expect(romeView.DominationVictory).not.toHaveProperty('Contender');
  });
});
