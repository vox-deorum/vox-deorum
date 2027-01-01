/** Check event filtering, formatting, bounds and privacy through MCP. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordTurnEnd, seedPlayer, setupStore } from '../helpers.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';
import { gameDatabase } from '../../../src/server.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import createGetEventsTool from '../../../src/tools/knowledge/get-events.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';

const playerSummary = { Cities: 1, Population: 1, Gold: 0, GoldPerTurn: 0, Technologies: 0 };
/** The round end that publishes the events each test stores before it. */
const roundEnd = 9_000_050;

/**
 * Record turn 9's round end with these summaries, so reads reach the events stored before it and
 * redact them by the viewer's recorded inventory. The round end itself is visible to nobody. The
 * summarized players' identities are seeded, so recording never asks the game for them.
 */
async function publishRound(store: KnowledgeStore, summaries: Array<Record<string, unknown> & { Key: number }> = [{ Key: 0, Player0: 2 }]) {
  for (const { Key } of summaries) await seedPlayer(store, Key);
  await recordTurnEnd(store, roundEnd, 63, { PlayerSummaries: summaries.map(summary => ({ ...playerSummary, ...summary })) });
}

describe('get-events', () => {
  let store: KnowledgeStore;
  let client: ToolClient;

  beforeEach(() => {
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
    vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  });

  afterEach(async () => {
    await client?.close();
    vi.restoreAllMocks();
    await store?.close();
  });

  it('redacts unknown resources for the viewer and preserves them in an unscoped read', async () => {
    store = await setupStore(9);
    const payload = { FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Gold: 5'], ToGives: ['Open Borders'],
      TurnsRemaining: 7, TradedItems: [{ ItemType: 'Gold', Data1: 5 }], Plot: { ResourceType: 'Uranium' },
      Items: [{ Resource: 'Iron' }] };
    await store.getDatabase().insertInto('GameEvents').values({ ID: 1, Turn: 9, Type: 'DealMade', Player0: 1, Player1: 1, Payload: payload } as any).execute();
    await publishRound(store, [{ Key: 0, Player0: 2, Resources: { Iron: '1 / 1' } }]);
    client = await connectToolClient(createGetEventsTool());
    // Only the reads below must leave the game alone; store startup asks it for identities
    vi.mocked(LuaFunction.prototype.execute).mockClear();
    const result = await client.call({ PlayerID: 0, Original: true });
    expect(result.events[0]).toMatchObject({ FromGives: ['Gold: 5'], ToGives: ['Open Borders'], TurnsRemaining: 7,
      Plot: { ResourceType: 'None' }, Items: [{ Resource: 'Iron' }] });
    expect(result.events[0]).not.toHaveProperty('TradedItems');
    const unscoped = await client.call({ Original: true });
    expect(unscoped.events[0]).toMatchObject({
      FromGives: ['Gold: 5'], ToGives: ['Open Borders'], TurnsRemaining: 7,
      Plot: { ResourceType: 'Uranium' }, Items: [{ Resource: 'Iron' }],
    });
    // A viewer without a recorded summary sees no resource it might not know
    const unknown = await client.call({ PlayerID: 1, Original: true });
    expect(unknown.events[0].Items).toEqual([{ Resource: 'None' }]);
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it('keeps personal names in the recording and preserves the unit details in both event reports', async () => {
    store = await setupStore(9);
    const payload = { PlayerID: 0, UnitID: 8, GreatPersonType: 5, CityX: 2, CityY: 3 };
    await store.handleGameEvent(9_000_001, 'GreatPersonExpended', payload, undefined, {
      Unit: { GreatPerson: 'Hypatia', GreatPersonVisibility: [2, 0], Level: 2 },
    });
    client = await connectToolClient(createGetEventsTool());

    const raw = await client.call({ Original: true });
    const grouped = await client.call({});
    expect(raw.events[0].Unit).toEqual({ Level: 2 });
    expect(grouped['9'][0].Unit).toEqual({ Level: 2, ID: 8 });
    const row = await store.getDatabase().selectFrom('GameEvents').select('Payload').executeTakeFirstOrThrow();
    expect(row.Payload.Unit).toMatchObject({ GreatPerson: 'Hypatia' });
  });

  it('reports visible resource placements with quantity and city, hiding unrevealed resources', async () => {
    store = await setupStore(9);
    const placement = (ID: number, ResourceType: string, Player0: number) => ({
      ID, Turn: 9, Type: 'PlaceResource', Player0,
      Payload: JSON.stringify({ PlayerID: 0, ResourceType, Quantity: 2, CityX: 4, CityY: 5,
        City: { Owner: 'Indonesia', City: 'Jakarta' } }),
    });
    // Visible and revealed, visible and unrevealed, and one the viewer cannot see
    await store.getDatabase().insertInto('GameEvents')
      .values([placement(1, 'Nutmeg', 2), placement(2, 'Cloves', 2), placement(3, 'Nutmeg', 0)]).execute();
    await publishRound(store, [{ Key: 0, Player0: 2, Resources: { Nutmeg: 2 } }]);
    // Not yet published, so beyond the read bound
    await store.getDatabase().insertInto('GameEvents').values(placement(9_000_060, 'Nutmeg', 2)).execute();
    client = await connectToolClient(createGetEventsTool());

    const original = await client.call({ PlayerID: 0, Type: 'PlaceResource', Original: true });
    expect(original.events).toMatchObject([
      { ID: 1, ResourceType: 'Nutmeg', Quantity: 2, CityX: 4, CityY: 5 },
      { ID: 2, ResourceType: 'None', Quantity: 2, CityX: 4, CityY: 5 },
    ]);
    const grouped = await client.call({ PlayerID: 0, Type: 'PlaceResource' });
    expect(grouped['9']).toMatchObject([
      { Resource: 'Nutmeg', Quantity: 2, City: { City: 'Jakarta', X: 4, Y: 5 } },
      { Quantity: 2, City: { City: 'Jakarta', X: 4, Y: 5 } },
    ]);
    expect(JSON.stringify(grouped)).not.toContain('Cloves');
  });

  it('hides only unrevealed strategic and luxury resources, keeping bonus resources readable', async () => {
    store = await setupStore(9);
    const rules = new Database(':memory:');
    rules.exec(`CREATE TABLE Resources (ID INTEGER, ResourceClassType TEXT);
      INSERT INTO Resources VALUES (0, 'RESOURCECLASS_RUSH'), (1, 'RESOURCECLASS_MODERN'), (2, 'RESOURCECLASS_LUXURY'), (3, 'RESOURCECLASS_BONUS');`);
    vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(new Kysely<any>({ dialect: new SqliteDialect({ database: rules }) }));
    enumMappings['ResourceType'] = { [-1]: 'None', 0: 'Iron', 1: 'Uranium', 2: 'Silk', 3: 'Wheat' };
    try {
      const plots = ['Iron', 'Uranium', 'Silk', 'Wheat', 'None', 4];
      for (const [index, resource] of plots.entries()) {
        await store.getDatabase().insertInto('GameEvents')
          .values({ ID: index + 1, Turn: 9, Type: 'TileRevealed', Player0: 1, Payload: { Plot: { ResourceType: resource } } } as any).execute();
      }
      await publishRound(store, [{ Key: 0, Player0: 2, Resources: { Iron: '0 / 2', Silk: 0 } }]);
      client = await connectToolClient(createGetEventsTool());
      const result = await client.call({ PlayerID: 0, Original: true });
      expect(result.events.map((event: any) => event.Plot.ResourceType)).toEqual(['Iron', 'None', 'Silk', 'Wheat', 'None', 'None']);
    } finally {
      delete enumMappings['ResourceType'];
    }
  });

  it('reports the three owner changes to the owner alone, keeping a lifted blockade status', async () => {
    store = await setupStore(9);
    const rules = new Database(':memory:');
    rules.exec(`CREATE TABLE Resources (ID INTEGER, ResourceClassType TEXT);
      INSERT INTO Resources VALUES (5, 'RESOURCECLASS_RUSH');`);
    vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(new Kysely<any>({ dialect: new SqliteDialect({ database: rules }) }));
    enumMappings['ResourceType'] = { 5: 'Iron' };
    try {
      // The flags the visibility processor writes: full access for player 3 and none for anyone else
      const ownerOnly = Array.from({ length: 22 }, (_, player) => player === 3 ? 2 : 0);
      const names = { Player: { Name: 'Elizabeth', Civilization: 'England' } };
      const cityNames = { ...names, City: { Name: 'York', Population: 11 } };
      const at = { PlayerID: 3, CityID: 524295, CityX: 34, CityY: 12 };
      await store.handleGameEvent(9_000_001, 'CityCapitalConnectionChanged',
        { ...at, OldLink: 'Industrial', NewLink: 'Connected' }, ownerOnly, cityNames);
      await store.handleGameEvent(9_000_002, 'CityBlockadeChanged', { ...at, Status: false }, ownerOnly, cityNames);
      await store.handleGameEvent(9_000_003, 'ResourceMonopolyChanged',
        { PlayerID: 3, ResourceType: 5, Status: 'Strategic', ControlledCopies: 18, TotalCopies: 40 }, ownerOnly, names);
      await store.handleGameEvent(9_000_004, 'CityBlockadeChanged', { ...at, Status: true }, ownerOnly, cityNames);
      // Without the visibility processor no one is recorded as permitted
      await store.handleGameEvent(9_000_005, 'CityBlockadeChanged', { ...at, Status: true });
      // The same field on another event still drops when false
      await store.getDatabase().insertInto('GameEvents')
        .values({ ID: 9_000_006, Turn: 9, Type: 'TestEvent', Player3: 2, Payload: { Status: false, Kept: 1 } } as any).execute();
      await publishRound(store, [1, 3, 4].map(Key => ({ Key, [`Player${Key}`]: 2, Resources: { Iron: '1 / 1' } })));
      client = await connectToolClient(createGetEventsTool());

      const city = { Name: 'York', Population: 11, ID: 524295, X: 34, Y: 12 };
      const player = '3: England';
      expect(await client.call({ PlayerID: 3 })).toEqual({ 9: [
        { Type: 'CityCapitalConnectionChanged', OldLink: 'Industrial', NewLink: 'Connected', Player: player, City: city },
        { Type: 'CityBlockadeChanged', Status: false, Player: player, City: city },
        { Type: 'ResourceMonopolyChanged', Status: 'Strategic', ControlledCopies: 18, TotalCopies: 40,
          Player: player, Resource: 'Iron' },
        { Type: 'CityBlockadeChanged', Status: true, Player: player, City: city },
        { Type: 'TestEvent', Kept: 1 },
      ] });
      const original = await client.call({ PlayerID: 3, Original: true });
      expect(original.events).toMatchObject([
        { ID: 9_000_001, OldLink: 'Industrial', NewLink: 'Connected' },
        { ID: 9_000_002, Status: false, CityID: 524295 },
        { ID: 9_000_003, ResourceType: 'Iron', Status: 'Strategic', ControlledCopies: 18, TotalCopies: 40 },
        { ID: 9_000_004, Status: true },
        { ID: 9_000_006, Status: false },
      ]);
      expect(original.events).toHaveLength(5);
      for (const PlayerID of [1, 4]) {
        expect(await client.call({ PlayerID })).toEqual({});
        expect(await client.call({ PlayerID, Original: true })).toEqual({ events: [] });
      }
    } finally {
      delete enumMappings['ResourceType'];
    }
  });

  it('combines exact turn, type, ID bounds and optional player visibility', async () => {
    store = await setupStore(9);
    await store.getDatabase().insertInto('GameEvents').values([
      { ID: 117, Turn: 9, Type: 'PlayerDoneTurn', Player0: 2 },
      { ID: 101, Turn: 9, Type: 'PlayerDoneTurn', Player0: 2 },
      { ID: 105, Turn: 8, Type: 'PlayerDoneTurn', Player0: 2 },
      { ID: 109, Turn: 9, Type: 'PlayerDoTurn', Player0: 2 },
      { ID: 112, Turn: 9, Type: 'PlayerDoneTurn', Player0: 1 },
      { ID: 115, Turn: 9, Type: 'PlayerDoneTurn', Player0: 0 },
      { ID: 121, Turn: 9, Type: 'PlayerDoneTurn', Player0: 2 },
      { ID: 125, Turn: 9, Type: 'ResolutionResult', Player0: 0 },
    ].map(row => ({ ...row, Payload: '{}' }))).execute();
    await publishRound(store);
    client = await connectToolClient(createGetEventsTool());

    const bounds = { Turn: 9, Type: 'PlayerDoneTurn', After: 101, Before: 117, Original: true };
    const scoped = await client.call({ ...bounds, PlayerID: 0 });
    const unscoped = await client.call(bounds);
    expect(scoped.events.map((event: { ID: number }) => event.ID)).toEqual([112, 117]);
    expect(unscoped.events.map((event: { ID: number }) => event.ID)).toEqual([112, 115, 117]);
    expect(await client.call({ PlayerID: 0, Type: 'ResolutionResult', Original: true })).toEqual({
      events: [expect.objectContaining({ ID: 125, Type: 'ResolutionResult' })],
    });
    expect(await client.call({ Type: 'UnrecordedEvent', Original: true })).toEqual({ events: [] });
    for (const PlayerID of [-1, 22]) {
      await expect(client.call({ PlayerID })).rejects.toThrow(/Input validation error[\s\S]*PlayerID/i);
    }
  });

  it('stops at the read bound, intersected with every other filter', async () => {
    store = await setupStore(9);
    await store.getDatabase().insertInto('GameEvents').values([
      { ID: 8_000_001, Turn: 8, Type: 'PlayerDoTurn', Player0: 2 },
      // A synthetic message of turn 8 enters later windows in ID order
      { ID: 8_900_001, Turn: 8, Type: 'RelayedMessage', Player0: 2 },
      { ID: 9_000_001, Turn: 9, Type: 'PlayerDoTurn', Player0: 2 },
    ].map(row => ({ ...row, Payload: '{}' }))).execute();
    // The new store's first event resyncs, dropping every stored ID from its own on
    await publishRound(store);
    await store.getDatabase().insertInto('GameEvents').values([
      // Synthetic messages of the current turn never advance the head
      { ID: 9_900_001, Turn: 9, Type: 'RelayedMessage', Player0: 2 },
      // Not yet published: a later ordinary event
      { ID: 9_000_060, Turn: 9, Type: 'PlayerDoTurn', Player0: 2 },
    ].map(row => ({ ...row, Payload: '{}' })) as any).execute();
    client = await connectToolClient(createGetEventsTool());
    const ids = async (args: Record<string, unknown>) =>
      (await client.call({ PlayerID: 0, Original: true, ...args })).events.map((event: { ID: number }) => event.ID);

    // The newest read keeps current synthetic messages, never unpublished events
    expect(await ids({})).toEqual([8_000_001, 8_900_001, 9_000_001, 9_900_001]);
    // The ordinary Before filter is inclusive.
    expect(await ids({ Before: 9_000_001 })).toEqual([8_000_001, 8_900_001, 9_000_001]);
    expect(await ids({ Before: 8_000_001 })).toEqual([8_000_001]);
    expect(await ids({ Before: 10_000_000 })).toEqual([8_000_001, 8_900_001, 9_000_001, 9_900_001]);
    // Bounds intersect with the other filters
    expect(await ids({ Before: 9_000_001, After: 8_000_001, Type: 'PlayerDoTurn' })).toEqual([9_000_001]);
    expect(await ids({ Turn: 8 })).toEqual([8_000_001, 8_900_001]);
    // -1 reads nothing
    expect(await ids({ Before: -1 })).toEqual([]);
  });

  it('groups consecutive moves from one unit without combining different units or turns', async () => {
    store = await setupStore(9);
    await store.getDatabase().insertInto('GameEvents').values([
      { id: 1, turn: 9, unit: 8, name: 'Scout', x: 2, y: 3 },
      { id: 2, turn: 9, unit: 8, name: 'Scout', x: 3, y: 3 },
      { id: 3, turn: 10, unit: 8, name: 'Scout', x: 4, y: 3 },
      { id: 4, turn: 10, unit: 9, name: 'Warrior', x: 1, y: 5 },
    ].map(({ id, turn, unit, name, x, y }) => ({
      ID: id, Turn: turn, Type: 'UnitMoved', Player0: 2, Payload: JSON.stringify({
        PlayerID: 0, UnitID: unit, Unit: { Type: name },
        Plot: { X: x, Y: y, Terrain: 'Grassland', Plot: 'Hill', Feature: 'Forest' },
      }),
    }))).execute();
    await publishRound(store);
    client = await connectToolClient(createGetEventsTool());

    const grouped = await client.call({ PlayerID: 0 });
    const original = await client.call({ PlayerID: 0, Original: true });
    expect(grouped).toMatchObject({
      9: [{
        Type: 'UnitMoved', Unit: { ID: 8, Type: 'Scout' },
        Plots: { 'Grassland Hill 2,3': { Feature: 'Forest' }, 'Grassland Hill 3,3': { Feature: 'Forest' } },
      }],
      10: [
        { Type: 'UnitMoved', Unit: { ID: 8 }, 'Grassland Hill 4,3': { Feature: 'Forest' } },
        { Type: 'UnitMoved', Unit: { ID: 9 }, 'Grassland Hill 1,5': { Feature: 'Forest' } },
      ],
    });
    expect(original.events).toMatchObject([
      { ID: 1, Turn: 9, UnitID: 8, Plot: { X: 2, Y: 3 } },
      { ID: 2, Turn: 9, UnitID: 8, Plot: { X: 3, Y: 3 } },
      { ID: 3, Turn: 10, UnitID: 8, Plot: { X: 4, Y: 3 } },
      { ID: 4, Turn: 10, UnitID: 9, Plot: { X: 1, Y: 5 } },
    ]);
  });
});
