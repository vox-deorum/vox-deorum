/**
 * Tests for the get-diplomatic-events tool, exercised against a REAL in-memory
 * KnowledgeStore. GameEvents rows are written directly via store.getDatabase()
 * (with explicit visibility flags); the player-name resolution path reads seeded
 * PlayerInformations from the store, and the city lookup (which would otherwise hit
 * the game DB) is stubbed to [].
 *
 * Focus: player-pair (OtherPlayerID) relevance filtering, result ordering by ID,
 * and per-player visibility. These are distinct from the diplomacy transcript tests
 * (read-transcript / append-message), which cover the DiplomaticMessages thread store.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, seedPlayer } from '../helpers.js';
import { applyVisibility, composeVisibility } from '../../../src/knowledge/helpers/visibility.js';
import * as cityInfo from '../../../src/knowledge/getters/city-information.js';
import createGetDiplomaticEventsTool from '../../../src/tools/knowledge/get-diplomatic-events.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { connectToolClient } from '../tool-client.js';

const tool = createGetDiplomaticEventsTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;

beforeEach(async () => {
  store = await setupStore(10);
  // Seed major civs so the tool's name-resolution batch reads from the store
  // (and never falls back to the live getPlayerInformations Lua fetch).
  await seedPlayer(store, 0, { civilization: 'Rome', teamID: 0 });
  await seedPlayer(store, 1, { civilization: 'Egypt', teamID: 1 });
  await seedPlayer(store, 2, { civilization: 'Greece', teamID: 2 });
  // The city coordinate lookup would otherwise hit the game DB; none of our events
  // reference cities, so an empty list is sufficient.
  vi.spyOn(cityInfo, 'getCityInformations').mockResolvedValue([] as any);
  client = await connectToolClient(tool);
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  await store.close();
});

let nextId = 1;

/**
 * Insert one GameEvents row directly into the in-memory DB with explicit
 * per-player visibility. Payload is an object (the store's JsonSerializePlugin
 * serializes it on write; ParseJSONResultsPlugin restores it on read).
 */
async function seedEvent(
  type: string,
  turn: number,
  payload: Record<string, unknown>,
  visibleTo: number[]
): Promise<number> {
  const id = nextId++;
  const row = applyVisibility(
    { ID: id, Turn: turn, Type: type, Payload: payload } as any,
    composeVisibility(visibleTo)
  );
  await store.getDatabase().insertInto('GameEvents').values(row).execute();
  return id;
}

beforeEach(() => {
  nextId = 1;
});

describe('get-diplomatic-events: player-pair relevance filtering', () => {
  beforeEach(async () => {
    // 0 declares war on team 1 (relevant to player 1)
    await seedEvent('DeclareWar', 5,
      { OriginatingPlayerID: 0, TargetTeamID: 1, IsAggressor: true }, [0, 1, 2]);
    // 0 gifts gold to 2 (relevant to player 2, NOT player 1)
    await seedEvent('PlayerGifted', 6,
      { GivingPlayerID: 0, ReceivingPlayerID: 2, GoldAmount: 100 }, [0, 1, 2]);
  });

  it('with no OtherPlayerID, returns every visible diplomatic event', async () => {
    const result = await client.call({ PlayerID: 0 });
    const types = Object.values(result).flat().map((e: any) => e.Type);
    expect(types).toContain('DeclareWar');
    expect(types).toContain('PlayerGifted');
  });

  it('OtherPlayerID matches on a playerIdField (PlayerGifted -> player 2)', async () => {
    const result = await client.call({ PlayerID: 0, OtherPlayerID: 2 });
    const types = Object.values(result).flat().map((e: any) => e.Type);
    // The gift to player 2 is kept; the war (no player-2 field) is filtered out.
    expect(types).toEqual(['PlayerGifted']);
  });

  it('OtherPlayerID matches on a teamIdField (DeclareWar -> team 1)', async () => {
    const result = await client.call({ PlayerID: 0, OtherPlayerID: 1 });
    const types = Object.values(result).flat().map((e: any) => e.Type);
    // The war targets team 1; the gift to player 2 is not relevant to player 1.
    expect(types).toEqual(['DeclareWar']);
  });

  it('OtherPlayerID with no matching events yields an empty result', async () => {
    // Player 3 has no player or team match in either event.
    const result = await client.call({ PlayerID: 0, OtherPlayerID: 3 });
    expect(result).toEqual({});
  });
});

describe('get-diplomatic-events: ordering', () => {
  it('groups by turn and preserves insertion (ID) order within a turn', async () => {
    // Insert out of turn order; the query orders by ID, then buckets by turn.
    await seedEvent('PlayerGifted', 7,
      { GivingPlayerID: 0, ReceivingPlayerID: 1, GoldAmount: 10 }, [0]); // ID 1
    await seedEvent('PlayerGifted', 5,
      { GivingPlayerID: 0, ReceivingPlayerID: 2, GoldAmount: 20 }, [0]); // ID 2
    await seedEvent('PlayerGifted', 5,
      { GivingPlayerID: 0, ReceivingPlayerID: 1, GoldAmount: 30 }, [0]); // ID 3

    const result = await client.call({ PlayerID: 0 });

    // Turn buckets present
    expect(Object.keys(result).sort()).toEqual(['5', '7']);
    // Within turn 5, ID 2 precedes ID 3 (insertion order, by ID).
    const turn5 = result['5'].map((e: any) => e.ReceivingPlayer ?? e.ReceivingPlayerID);
    expect(turn5).toEqual([2, 1]);
    // Turn 7 has the single later event.
    expect(result['7']).toHaveLength(1);
  });
});

describe('get-diplomatic-events: visibility', () => {
  beforeEach(async () => {
    // Visible only to player 0
    await seedEvent('PlayerGifted', 5,
      { GivingPlayerID: 0, ReceivingPlayerID: 1, GoldAmount: 10 }, [0]);
    // Visible only to player 1
    await seedEvent('MakePeace', 5,
      { OriginatingPlayerID: 1, TargetTeamID: 0 }, [1]);
  });

  it('returns only events flagged visible to the requesting player', async () => {
    const forZero = await client.call({ PlayerID: 0 });
    const forOne = await client.call({ PlayerID: 1 });

    const typesZero = Object.values(forZero).flat().map((e: any) => e.Type);
    const typesOne = Object.values(forOne).flat().map((e: any) => e.Type);

    expect(typesZero).toEqual(['PlayerGifted']);
    expect(typesOne).toEqual(['MakePeace']);
  });

  it('returns nothing for a player with no visible events', async () => {
    const forTwo = await client.call({ PlayerID: 2 });
    expect(forTwo).toEqual({});
  });
});

describe.each([false, true])('get-diplomatic-events: spying outcomes (formatted: %s)', (Formatted) => {
  const operation = {
    SourcePlayerID: 1, TargetPlayerID: 0, CityX: 2, CityY: 3,
    SpyResult: 'Undetected', TechID: -1, AmountStolen: 0,
  };

  it.each([
    { Type: 'EspionageResult', SpyResult: 'Undetected', outcome: 'Undetected' },
    { Type: 'EspionageNotificationData', SpyResult: 2, outcome: 'Identified' },
  ])('reports $Type to Egypt when filtering for Rome', async ({ Type, SpyResult, outcome }) => {
    await seedEvent(Type, 5, { ...operation, SpyResult }, [0, 1, 2]);
    const args = { PlayerID: 1, Formatted, FromTurn: 5, ToTurn: 5 };
    const report = await client.call({ ...args, OtherPlayerID: 0 });

    expect(report['5']).toHaveLength(1);
    if (Formatted) {
      expect(report['5'][0]).toContain('Egypt');
      expect(report['5'][0]).toContain('Rome');
      expect(report['5'][0]).toContain(outcome);
    } else {
      expect(report['5'][0]).toMatchObject({ Type, SourcePlayerID: 1, TargetPlayerID: 0, SpyResult });
    }
    expect(await client.call({ ...args, OtherPlayerID: 2 })).toEqual({});
    expect(await client.call({ ...args, FromTurn: 6, ToTurn: 6 })).toEqual({});
  });

  it('requires the source to have the recorded visibility flag', async () => {
    await seedEvent('EspionageResult', 5, operation, [0, 2]);
    expect(await client.call({ PlayerID: 1, Formatted })).toEqual({});
  });

  it('hides both notification types from the defender, observers and teammates', async () => {
    await seedPlayer(store, 3, { teamID: 1 });
    await seedEvent('EspionageResult', 5, operation, [0, 1, 2, 3]);
    await seedEvent('EspionageResult', 5, { ...operation, SpyResult: 'Detected' }, [0, 1, 2, 3]);
    await seedEvent('EspionageNotificationData', 5, { ...operation, SpyResult: 'Identified' }, [0, 1, 2, 3]);
    await seedEvent('PlayerDoTurn', 6, { PlayerID: 0 }, [0]);

    for (const PlayerID of [0, 2, 3]) {
      expect(await client.call({ PlayerID, Formatted })).toEqual({});
      expect(await client.call({ PlayerID, Formatted, OtherPlayerID: 1 })).toEqual({});
    }
  });

  it('skips native events, invalid participants and unknown outcomes even with visibility', async () => {
    await seedEvent('EspionageResult', 5, { SpyOwnerID: 1, SpyIndex: 0, CityX: 2, CityY: 3, SpyResult: 2 }, [1]);
    for (const override of [{ TargetPlayerID: -1 }, { TargetPlayerID: 1 }, { TargetPlayerID: 0.5 },
      { TargetPlayerID: 22 }, { TargetPlayerID: null }, { SpyResult: 5 }, { SpyResult: 'None' }]) {
      await seedEvent('EspionageResult', 5, { ...operation, ...override }, [1]);
    }
    expect(await client.call({ PlayerID: 1, Formatted })).toEqual({});
  });
});

describe('get-diplomatic-events: DealMade formatting', () => {
  it('keeps readable and duration terms without reading a live summary or adding resource redaction', async () => {
    const readSummary = vi.spyOn(store, 'getMutableKnowledge');
    await seedEvent('DealMade', 5, { FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Gold: 5'],
      ToGives: ['Open Borders'], TurnsRemaining: 7, TradedItems: [{ Data1: 5 }], ResourceType: 'Uranium' }, [0]);
    const result = await client.call({ PlayerID: 0 });
    expect(result['5'][0]).toMatchObject({ FromGives: ['Gold: 5'], ToGives: ['Open Borders'], TurnsRemaining: 7, ResourceType: 'Uranium' });
    expect(result['5'][0]).not.toHaveProperty('TradedItems');
    expect(readSummary).not.toHaveBeenCalled();
  });

  /** Pull the single formatted markdown line out of a one-event result. */
  const onlyLine = (result: Record<string, any[]>) => Object.values(result).flat()[0] as string;

  it('formats both sides when each is a normal string array', async () => {
    await seedEvent('DealMade', 5,
      { FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Gold: 100'], ToGives: ['Open Borders'] }, [0, 1]);
    const result = await client.call({ PlayerID: 0, Formatted: true });
    const line = onlyLine(result);
    expect(line).toContain('Rome');
    expect(line).toContain('Egypt');
    expect(line).toContain('Gold: 100');
    expect(line).toContain('Open Borders');
  });

  // Regression: a side that gives nothing arrives from Lua as an empty table, which serializes to
  // JSON as `{}` (an object), not `[]`. formatDealSide must render it as "nothing", not throw
  // `items.join is not a function`.
  it('renders a side that arrives as an empty object ({}) as "nothing" without throwing', async () => {
    await seedEvent('DealMade', 5,
      { FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Gold: 100'], ToGives: {} }, [0, 1]);
    const result = await client.call({ PlayerID: 0, Formatted: true });
    const line = onlyLine(result);
    expect(line).toContain('Rome');
    expect(line).toContain('Egypt');
    expect(line).toContain('Gold: 100');
    expect(line).toContain('nothing');
  });

  it('renders missing give fields as "nothing"', async () => {
    await seedEvent('DealMade', 5,
      { FromPlayerID: 0, ToPlayerID: 1 }, [0, 1]);
    const result = await client.call({ PlayerID: 0, Formatted: true });
    const line = onlyLine(result);
    expect(line).toContain('Rome');
    expect(line).toContain('Egypt');
    expect(line.match(/nothing/g)).toHaveLength(2);
  });
});

describe('get-diplomatic-events: relayed report subjects', () => {
  beforeEach(async () => {
    await seedEvent('RelayedMessage', 8, {
      FromPlayerID: 1, ToPlayerID: 0, AboutPlayerIDs: [2],
      Message: 'Rumor', Content: 'A third party may attack.', Memo: 'Our analyst: Watch closely.',
      Categories: ['Military', 'Diplomacy'], Confidence: '3/9', Importance: 6
    }, [0]);
  });

  it('includes reports about the requested player even when they are not source or recipient', async () => {
    const raw = await client.call({ PlayerID: 0, OtherPlayerID: 2 });
    expect(raw['8']).toHaveLength(1);
    expect(raw['8'][0]).toMatchObject({ Type: 'RelayedMessage', AboutPlayerIDs: [2] });
    expect(await client.call({ PlayerID: 0, OtherPlayerID: 3 })).toEqual({});
  });

  it('preserves source and recipient relevance, and enforces report visibility', async () => {
    expect((await client.call({ PlayerID: 0, OtherPlayerID: 1 }))['8']).toHaveLength(1);
    expect((await client.call({ PlayerID: 0, OtherPlayerID: 0 }))['8']).toHaveLength(1);
    expect(await client.call({ PlayerID: 2, OtherPlayerID: 2 })).toEqual({});
  });

  it('formats subject names and rumor type without hiding categories', async () => {
    const result = await client.call({ PlayerID: 0, OtherPlayerID: 2, Formatted: true });
    expect(result['8'][0]).toMatchObject({
      Type: 'Rumor', AboutPlayers: ['Greece'], Categories: 'Military, Diplomacy'
    });
  });
});

describe('get-diplomatic-events: public World Congress outcomes', () => {
  it('returns a historic result to every player slot while keeping unrelated events private', async () => {
    await seedEvent('ResolutionResult', 9,
      { ResolutionType: 'World Religion', ProposerPlayerID: 1, Decision: 0, IsEnact: 1, Passed: 0 }, [0]);
    await seedEvent('PlayerGifted', 9,
      { GivingPlayerID: 0, ReceivingPlayerID: 1, GoldAmount: 10 }, [0]);

    for (const PlayerID of [0, 1, 2]) {
      const result = await client.call({ PlayerID });
      expect(Object.values(result).flat().map((event: any) => event.Type)).toContain('ResolutionResult');
    }
    const forEgypt = await client.call({ PlayerID: 1 });
    expect(Object.values(forEgypt).flat().map((event: any) => event.Type)).not.toContain('PlayerGifted');
  });

  it('formats recorded string and numeric resolution types without inventing a proposer', async () => {
    await seedEvent('ResolutionResult', 9,
      { ResolutionType: 'World Religion', ProposerPlayerID: 1, Decision: 0, IsEnact: 1, Passed: 0 }, [0]);
    await seedEvent('ResolutionResult', 9,
      { ResolutionType: 7, ProposerPlayerID: -1, Decision: 0, IsEnact: 0, Passed: 1 }, [0]);

    const result = await client.call({ PlayerID: 2, Formatted: true });
    const lines = Object.values(result).flat() as string[];
    expect(lines.some(line => line.includes('World Religion') && line.includes('failed'))).toBe(true);
    expect(lines.some(line => line.includes('Resolution 7') && line.includes('Repeal') && line.includes('passed'))).toBe(true);
    expect(lines.every(line => !line.includes('Player -1'))).toBe(true);
  });
});
