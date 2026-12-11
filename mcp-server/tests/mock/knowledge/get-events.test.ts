/** Check event filtering, formatting, and privacy through MCP. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupStore } from '../helpers.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';
import { gameDatabase } from '../../../src/server.js';
import createGetEventsTool from '../../../src/tools/knowledge/get-events.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';

const playerSummary = { Cities: 1, Population: 1, Gold: 0, GoldPerTurn: 0, Technologies: 0 };

describe('get-events', () => {
  let store: KnowledgeStore;
  let client: ToolClient;

  afterEach(async () => {
    await client?.close();
    vi.restoreAllMocks();
    await store?.close();
  });

  it('redacts unknown resources for the viewer and preserves them in an unscoped read', async () => {
    store = await setupStore(9);
    await store.storeMutableKnowledge('PlayerSummaries', 0, {
      ...playerSummary, Resources: { Iron: '1 / 1' }
    } as any);
    const payload = { FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Gold: 5'], ToGives: ['Open Borders'],
      TurnsRemaining: 7, TradedItems: [{ ItemType: 'Gold', Data1: 5 }], Plot: { ResourceType: 'Uranium' },
      Items: [{ Resource: 'Iron' }] };
    await store.getDatabase().insertInto('GameEvents').values({ ID: 1, Turn: 9, Type: 'DealMade', Player0: 1, Payload: payload } as any).execute();
    client = await connectToolClient(createGetEventsTool());
    const result = await client.call({ PlayerID: 0, Original: true });
    expect(result.events[0]).toMatchObject({ FromGives: ['Gold: 5'], ToGives: ['Open Borders'], TurnsRemaining: 7,
      Plot: { ResourceType: 'None' }, Items: [{ Resource: 'Iron' }] });
    expect(result.events[0]).not.toHaveProperty('TradedItems');
    const unscoped = await client.call({ Original: true });
    expect(unscoped.events[0]).toMatchObject({
      FromGives: ['Gold: 5'], ToGives: ['Open Borders'], TurnsRemaining: 7,
      Plot: { ResourceType: 'Uranium' }, Items: [{ Resource: 'Iron' }],
    });
  });

  it('keeps personal names in the recording and preserves the unit details in both event reports', async () => {
    store = await setupStore(9);
    vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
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

  it('hides only unrevealed strategic and luxury resources, keeping bonus resources readable', async () => {
    store = await setupStore(9);
    const rules = new Database(':memory:');
    rules.exec(`CREATE TABLE Resources (ID INTEGER, ResourceClassType TEXT);
      INSERT INTO Resources VALUES (0, 'RESOURCECLASS_RUSH'), (1, 'RESOURCECLASS_MODERN'), (2, 'RESOURCECLASS_LUXURY'), (3, 'RESOURCECLASS_BONUS');`);
    vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(new Kysely<any>({ dialect: new SqliteDialect({ database: rules }) }));
    enumMappings['ResourceType'] = { [-1]: 'None', 0: 'Iron', 1: 'Uranium', 2: 'Silk', 3: 'Wheat' };
    try {
      await store.storeMutableKnowledge('PlayerSummaries', 0, {
        ...playerSummary, Resources: { Iron: '0 / 2', Silk: 0 }
      } as any);
      const plots = ['Iron', 'Uranium', 'Silk', 'Wheat', 'None', 4];
      for (const [index, resource] of plots.entries()) {
        await store.getDatabase().insertInto('GameEvents')
          .values({ ID: index + 1, Turn: 9, Type: 'TileRevealed', Player0: 1, Payload: { Plot: { ResourceType: resource } } } as any).execute();
      }
      client = await connectToolClient(createGetEventsTool());
      const result = await client.call({ PlayerID: 0, Original: true });
      expect(result.events.map((event: any) => event.Plot.ResourceType)).toEqual(['Iron', 'None', 'Silk', 'Wheat', 'None', 'None']);
    } finally {
      delete enumMappings['ResourceType'];
    }
  });

  it('combines exact turn, type, ID bounds and optional player visibility', async () => {
    store = await setupStore(9);
    await store.storeMutableKnowledge('PlayerSummaries', 0, playerSummary as any);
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

  it('groups consecutive moves from one unit without combining different units or turns', async () => {
    store = await setupStore(9);
    await store.storeMutableKnowledge('PlayerSummaries', 0, playerSummary as any);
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
