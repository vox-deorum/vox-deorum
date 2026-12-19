import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStore, seedPlayer, recordTurnEnd } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { gameDatabase } from '../../../src/server.js';
import createGetVictoryProgressTool from '../../../src/tools/knowledge/get-victory-progress.js';
import { connectToolClient } from '../tool-client.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';

const tool = createGetVictoryProgressTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;
let nextEvent = 14_000_001;

/** The columns every stored summary needs, for rows that leave them out. */
const required = { Cities: 1, Population: 1, Gold: 0, GoldPerTurn: 0, Technologies: 0 };

/** Record a round end with these summaries and this victory progress, captured together. */
async function recordRound(summaries: Record<string, unknown>[], victory: Record<string, unknown>): Promise<number> {
  const eventId = nextEvent++;
  await recordTurnEnd(store, eventId, 63, {
    PlayerSummaries: summaries.map(summary => ({ ...required, ...summary })),
    VictoryProgress: [structuredClone(victory)],
  });
  return eventId;
}

beforeEach(async () => {
  nextEvent = 14_000_001;
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  store = await setupStore(14);
  await seedPlayer(store, 0, { civilization: 'Rome', leader: 'Augustus', teamID: 0 });
  await seedPlayer(store, 1, { civilization: 'Egypt', leader: 'Ramesses', teamID: 1 });
  await seedPlayer(store, 2, { civilization: 'Greece', leader: 'Alexander', teamID: 2 });
  await recordRound([
    { Key: 0, Player0: 2, Player1: 1 },
    { Key: 1, Player0: 1, Player1: 2 },
    { Key: 2, Player0: 0, Player1: 1 },
  ], {
    DominationVictory: {
      Rome: { CapitalsNeeded: 2, Contender: 'Egypt' },
      Egypt: { CapitalsNeeded: 1, Contender: 'Rome' },
      Greece: { CapitalsNeeded: 3, Contender: null },
    },
    ScienceVictory: 'Not available',
    CulturalVictory: 'Not available',
    DiplomaticVictory: 'Not available',
  });
  client = await connectToolClient(tool);
  vi.mocked(LuaFunction.prototype.execute).mockClear();
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  await store.close();
});

describe('get-victory-progress', () => {
  it('returns only victory progress visible from each requested player perspective', async () => {
    const romeView = await client.call({ PlayerID: 0 });
    expect(romeView._Turn).toBe(14);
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
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it('keeps the own row and a visible rival but hides a rival with no summary', async () => {
    // Rome's own snapshot is missing; Egypt's summary records positive visibility
    // for Rome, and Greece has a victory row but no summary
    await recordRound([
      { Key: 1, Player0: 2, Player1: 2 },
    ], {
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
    });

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

  it('keeps shared totals and status when the recorded summary list is empty', async () => {
    await recordRound([], {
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
    });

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
    await store.getDatabase().deleteFrom('PlayerInformations').execute();
    await recordRound([{ Key: 0, Player0: 2 }], {
      DominationVictory: {
        CapitalsNeeded: 3,
        Contender: 'Rome',
        Rome: { CapitalsControlled: ['Antium'], CapitalsPercentage: 33 },
        Greece: { CapitalsControlled: ['Athens', 'Sparta'], CapitalsPercentage: 66 },
      },
      ScienceVictory: 'Not available',
      CulturalVictory: 'Not available',
      DiplomaticVictory: 'Not available',
    });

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
    await recordRound([
      { Key: 0, Player0: 2, Player1: 2 },
      { Key: 1, Player0: 2, Player1: 2 },
      { Key: 3, Player0: 2, Player1: 2 },
    ], {
      DominationVictory: {
        CapitalsNeeded: 4,
        Contender: 'Babylon',
        Rome: { CapitalsControlled: ['Antium'], CapitalsPercentage: 25 },
        Babylon: { CapitalsControlled: ['Babylon', 'Nineveh'], CapitalsPercentage: 50 },
      },
      ScienceVictory: 'Not available',
      CulturalVictory: 'Not available',
      DiplomaticVictory: 'Not available',
    });

    const romeView = await client.call({ PlayerID: 0 });
    expect(romeView.DominationVictory).toMatchObject({ CapitalsNeeded: 4, Rome: { CapitalsPercentage: 25 } });
    expect(romeView.DominationVictory).not.toHaveProperty('Babylon');
    expect(romeView.DominationVictory).not.toHaveProperty('Contender');
  });

  it('reads victory with the summaries captured at the same turn end', async () => {
    const first = nextEvent - 1;
    // A turn end whose summaries failed keeps the earlier pair
    await recordTurnEnd(store, nextEvent++, 63, {
      PlayerSummaries: 'malformed',
      VictoryProgress: [{ DominationVictory: 'Not available', ScienceVictory: 'Not available', CulturalVictory: 'Not available', DiplomaticVictory: 'Not available' }],
    });
    const report = await client.call({ PlayerID: 1 });
    expect(report.DominationVictory).toMatchObject({ Greece: { CapitalsNeeded: 3 } });
    expect(await client.call({ PlayerID: 1, AsOf: first })).toEqual(report);
    await expect(client.call({ PlayerID: 1, AsOf: first - 1 })).rejects.toThrow(/NO_PICTURE/);
  });
});
