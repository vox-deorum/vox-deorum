/** Exercise diplomatic event visibility, relevance, and formatting through MCP. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedPlayer, setupStore } from '../helpers.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';
import { applyVisibility, composeVisibility } from '../../../src/knowledge/helpers/visibility.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import createGetDiplomaticEventsTool from '../../../src/tools/knowledge/get-diplomatic-events.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';

let store: KnowledgeStore;
let client: ToolClient;

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  store = await setupStore(10);
  await seedPlayer(store, 0, { civilization: 'Rome' });
  await seedPlayer(store, 1, { civilization: 'Egypt', teamID: 4 });
  await seedPlayer(store, 2, { civilization: 'Greece' });
  // The events below are stored directly; reads see them as published by the end of turn 10.
  vi.spyOn(store, 'readHeads').mockResolvedValue({ checkpointId: -1, eventId: 10_999_999, ceiling: Infinity });
  client = await connectToolClient(createGetDiplomaticEventsTool());
  // Only reads must leave the game alone; store startup asks it for identities
  vi.mocked(LuaFunction.prototype.execute).mockClear();
});

afterEach(async () => {
  await client?.close();
  vi.restoreAllMocks();
  await store?.close();
});

/** Record one event with explicit visibility in the in-memory game history. */
async function seedEvent(
  id: number, type: string, turn: number, payload: Record<string, unknown>, visibleTo: number[],
): Promise<void> {
  await store.getDatabase().insertInto('GameEvents').values(applyVisibility(
    { ID: id, Turn: turn, Type: type, Payload: JSON.stringify(payload) },
    composeVisibility(visibleTo),
  )).execute();
}

/** Project raw results to event types while retaining the turn buckets. */
function eventTypes(report: Record<string, Array<{ Type: string }>>) {
  return Object.fromEntries(Object.entries(report).map(([turn, events]) => [turn, events.map(event => event.Type)]));
}

describe('get-diplomatic-events', () => {
  it('reads visible diplomatic events and matches a counterpart by player or team', async () => {
    await seedEvent(1, 'DeclareWar', 5,
      { OriginatingPlayerID: 0, TargetTeamID: 4, IsAggressor: true }, [0, 1]);
    await seedEvent(2, 'PlayerGifted', 6,
      { GivingPlayerID: 0, ReceivingPlayerID: 2, GoldAmount: 100 }, [0]);
    await seedEvent(3, 'MakePeace', 6, { OriginatingPlayerID: 1, TargetTeamID: 0 }, [1]);

    expect(eventTypes(await client.call({ PlayerID: 0 }))).toEqual({ 5: ['DeclareWar'], 6: ['PlayerGifted'] });
    expect(eventTypes(await client.call({ PlayerID: 0, OtherPlayerID: 1 }))).toEqual({ 5: ['DeclareWar'] });
    expect(eventTypes(await client.call({ PlayerID: 0, OtherPlayerID: 2 }))).toEqual({ 6: ['PlayerGifted'] });
    expect(eventTypes(await client.call({ PlayerID: 1 }))).toEqual({ 5: ['DeclareWar'], 6: ['MakePeace'] });
    expect(await client.call({ PlayerID: 2 })).toEqual({});
    expect(await client.call({ PlayerID: 0, OtherPlayerID: 3 })).toEqual({});
  });

  it('groups events in ID order within inclusive turn bounds', async () => {
    for (const [id, turn, amount] of [[14, 5, 30], [10, 7, 10], [13, 5, 20], [15, 4, 40], [16, 8, 50]]) {
      await seedEvent(id, 'PlayerGifted', turn, { GivingPlayerID: 0, ReceivingPlayerID: 1, GoldAmount: amount }, [0]);
    }
    const result = await client.call({ PlayerID: 0, FromTurn: 5, ToTurn: 7 });

    expect(Object.keys(result)).toEqual(['5', '7']);
    expect(result['5']).toMatchObject([{ GoldAmount: 20 }, { GoldAmount: 30 }]);
    expect(result['7']).toMatchObject([{ GoldAmount: 10 }]);
  });

  const operation = {
    SourcePlayerID: 1, TargetPlayerID: 0, CityX: 2, CityY: 3,
    SpyResult: 'Undetected', TechID: -1, AmountStolen: 0,
  };

  describe('espionage notifications', () => {
    beforeEach(async () => {
      await seedPlayer(store, 3, { teamID: 4 });
      await seedEvent(1, 'EspionageResult', 5, operation, [0, 1, 2, 3]);
      await seedEvent(2, 'EspionageNotificationData', 5, { ...operation, SpyResult: 2 }, [0, 1, 2, 3]);
      await seedEvent(3, 'EspionageResult', 5, { ...operation, SpyResult: 'Detected' }, [0, 1, 2, 3]);
      await seedEvent(4, 'EspionageResult', 5, operation, [0, 2]);
      await seedEvent(5, 'EspionageResult', 5, { SpyOwnerID: 1, SpyIndex: 0, CityX: 2, CityY: 3, SpyResult: 2 }, [1]);
      const invalid = [{ TargetPlayerID: -1 }, { TargetPlayerID: 1 }, { TargetPlayerID: 0.5 },
        { TargetPlayerID: 22 }, { TargetPlayerID: null }, { SpyResult: 5 }, { SpyResult: 'None' }];
      for (const [index, override] of invalid.entries()) {
        await seedEvent(6 + index, 'EspionageResult', 5, { ...operation, ...override }, [1]);
      }
    });

    it('returns only the recorded, valid notifications to the owner in raw reads', async () => {
      const report = await client.call({ PlayerID: 1 });
      expect(Object.keys(report)).toEqual(['5']);
      expect(report['5']).toMatchObject([
        { Type: 'EspionageResult', SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 'Undetected' },
        { Type: 'EspionageNotificationData', SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 2 },
        { Type: 'EspionageResult', SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 'Detected' },
      ]);
      expect(await client.call({ PlayerID: 1, OtherPlayerID: 0 })).toEqual(report);
      expect(await client.call({ PlayerID: 1, OtherPlayerID: 2 })).toEqual({});
    });

    it('formats notifications for the owner and hides both forms from other viewers', async () => {
      const report = await client.call({ PlayerID: 1, OtherPlayerID: 0, Formatted: true });
      expect(report).toEqual({ 5: [
        expect.stringMatching(/Egypt.*Rome.*\bUndetected\b/),
        expect.stringMatching(/Egypt.*Rome.*\bIdentified\b/),
        expect.stringMatching(/Egypt.*Rome.*\bDetected\b/),
      ] });
      expect(await client.call({ PlayerID: 1, OtherPlayerID: 2, Formatted: true })).toEqual({});
      for (const PlayerID of [0, 2, 3]) {
        expect(await client.call({ PlayerID })).toEqual({});
        expect(await client.call({ PlayerID, OtherPlayerID: 1, Formatted: true })).toEqual({});
      }
    });
  });

  it('keeps readable deal terms and duration in raw results', async () => {
    await seedEvent(1, 'DealMade', 5, {
      FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Gold: 5'], ToGives: ['Open Borders'],
      TurnsRemaining: 7, TradedItems: [{ Data1: 5 }], ResourceType: 'Uranium',
    }, [0]);
    const result = await client.call({ PlayerID: 0 });
    expect(result['5'][0]).toMatchObject({
      FromGives: ['Gold: 5'], ToGives: ['Open Borders'], TurnsRemaining: 7, ResourceType: 'Uranium',
    });
    expect(result['5'][0]).not.toHaveProperty('TradedItems');
  });

  it('filters history, never asks the game, and dates deal expiry by the newest recorded turn', async () => {
    const deal = { FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Gold: 5'], ToGives: ['Open Borders'] };
    await seedEvent(5_000_001, 'DealMade', 5, { ...deal, StartTurn: 5, TurnsRemaining: 3 }, [0]);
    await seedEvent(6_000_001, 'PlayerGifted', 6, { GivingPlayerID: 0, ReceivingPlayerID: 1, GoldAmount: 10 }, [0]);

    expect(eventTypes(await client.call({ PlayerID: 0, ToTurn: 5 }))).toEqual({ 5: ['DealMade'] });
    expect(await client.call({ PlayerID: 0, ToTurn: -1 })).toEqual({});
    const atDeal = await client.call({ PlayerID: 0, ToTurn: 5, Formatted: true });
    const newest = await client.call({ PlayerID: 0, Formatted: true });
    expect(atDeal['5'][0]).toContain('expired at turn 8');
    expect(newest['5'][0]).toContain('expired at turn 8');
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it('formats full deals, empty Lua sides, and omitted sides in one history', async () => {
    const parties = { FromPlayerID: 0, ToPlayerID: 1 };
    await seedEvent(1, 'DealMade', 5, { ...parties, FromGives: ['Gold: 100'], ToGives: ['Open Borders'] }, [0]);
    await seedEvent(2, 'DealMade', 5, { ...parties, FromGives: ['Gold: 50'], ToGives: {} }, [0]);
    await seedEvent(3, 'DealMade', 5, parties, [0]);

    expect(await client.call({ PlayerID: 0, Formatted: true })).toEqual({ 5: [
      expect.stringMatching(/Rome.*Gold: 100.*Egypt.*Open Borders/),
      expect.stringMatching(/Rome.*Gold: 50.*Egypt.*nothing/),
      expect.stringMatching(/Rome.*nothing.*Egypt.*nothing/),
    ] });
  });

  it('matches a visible relayed report by subject, source, and recipient, and names its subject', async () => {
    await seedEvent(1, 'RelayedMessage', 8, {
      FromPlayerID: 1, ToPlayerID: 0, AboutPlayerIDs: [2],
      Message: 'Rumor', Content: 'A third party may attack.', Memo: 'Our analyst: Watch closely.',
      Categories: ['Military', 'Diplomacy'], Confidence: '3/9', Importance: 6,
    }, [0]);

    for (const OtherPlayerID of [2, 1, 0]) {
      const result = await client.call({ PlayerID: 0, OtherPlayerID });
      expect(result).toMatchObject({ 8: [{
        Type: 'RelayedMessage', FromPlayerID: 1, ToPlayerID: 0, AboutPlayerIDs: [2], Content: 'A third party may attack.',
      }] });
    }
    expect(await client.call({ PlayerID: 0, OtherPlayerID: 3 })).toEqual({});
    expect(await client.call({ PlayerID: 2, OtherPlayerID: 2 })).toEqual({});
    const report = await client.call({ PlayerID: 0, OtherPlayerID: 2, Formatted: true });
    expect(report).toMatchObject({ 8: [{ Type: 'Rumor', AboutPlayers: ['Greece'], Categories: 'Military, Diplomacy' }] });
  });

  describe('city-state missions and embassies', () => {
    const sender = { PlayerID: 1, Player: { Name: 'Cleopatra', Civilization: 'Egypt' }, MinorPlayerID: 22 };
    /** A named Great Person unit as the recorder stores it for the newspaper. */
    const named = (UnitType: string) => ({
      UnitType, Level: 1, GreatPerson: 'Jane Addams', GreatPersonVisibility: [0, 2],
    });
    const mission = { ...sender, UnitID: 561, UnitType: 'Envoy', IsGreatDiplomat: false, Influence: 40,
      Unit: { UnitType: 'Envoy', Level: 1 } };
    const greatMission = { ...sender, UnitID: 562, UnitType: 'Great Diplomat', IsGreatDiplomat: true, Influence: 90,
      Unit: named('Great Diplomat') };
    const embassy = { ...sender, UnitID: 563, UnitType: 'Great Diplomat', Unit: named('Great Diplomat') };

    beforeEach(async () => {
      await seedPlayer(store, 22, { civilization: 'City State', leader: 'Geneva', isMajor: 0 });
      await seedEvent(1, 'DiplomaticMissionCompleted', 5, mission, [0, 1]);
      await seedEvent(2, 'DiplomaticMissionCompleted', 5, greatMission, [0, 1]);
      await seedEvent(3, 'CityStateEmbassyEstablished', 6, embassy, [0, 1]);
      await seedEvent(4, 'PlaceResource', 6,
        { PlayerID: 1, ResourceType: 'Nutmeg', Quantity: 1, CityX: 2, CityY: 3 }, [0, 1]);
    });

    it('returns them raw to permitted viewers without personal names, keeping the recording', async () => {
      const report = await client.call({ PlayerID: 0 });

      expect(eventTypes(report)).toEqual({
        5: ['DiplomaticMissionCompleted', 'DiplomaticMissionCompleted'], 6: ['CityStateEmbassyEstablished'],
      });
      expect(report['5']).toMatchObject([
        { PlayerID: 1, MinorPlayerID: 22, Influence: 40 },
        { PlayerID: 1, MinorPlayerID: 22, Influence: 90, IsGreatDiplomat: true },
      ]);
      expect(report['6'][0]).toMatchObject({ PlayerID: 1, MinorPlayerID: 22 });
      // Nested unit details go through the usual cleaning, which shortens `UnitType` to `Unit`
      expect([report['5'][1].Unit, report['6'][0].Unit]).toEqual([
        { Unit: 'Great Diplomat', Level: 1 }, { Unit: 'Great Diplomat', Level: 1 },
      ]);
      expect(await client.call({ PlayerID: 0, OtherPlayerID: 1 })).toEqual(report);
      expect(await client.call({ PlayerID: 1 })).toEqual(report);
      expect(await client.call({ PlayerID: 0, OtherPlayerID: 2 })).toEqual({});
      expect(await client.call({ PlayerID: 2 })).toEqual({});

      const rows = await store.getDatabase().selectFrom('GameEvents').select('Payload').where('ID', 'in', [2, 3]).execute();
      for (const row of rows) expect(row.Payload.Unit).toEqual(named('Great Diplomat'));
    });

    it('formats the sender, city-state, mission kind and influence', async () => {
      const report = await client.call({ PlayerID: 0, OtherPlayerID: 1, Formatted: true });

      expect(report).toEqual({
        5: [
          expect.stringMatching(/Egypt.*diplomatic mission.*Geneva.*\+40/),
          expect.stringMatching(/Egypt.*Great Diplomat.*Geneva.*\+90/),
        ],
        6: [expect.stringMatching(/Egypt.*embassy.*Geneva/)],
      });
      expect(JSON.stringify(report)).not.toContain('Jane Addams');
      expect(await client.call({ PlayerID: 0, OtherPlayerID: 2, Formatted: true })).toEqual({});
      expect(await client.call({ PlayerID: 2, Formatted: true })).toEqual({});
    });
  });

  it('shows historic Congress outcomes to all perspectives while keeping other events private', async () => {
    await seedEvent(1, 'ResolutionResult', 9,
      { ResolutionType: 'World Religion', ProposerPlayerID: 1, Decision: 0, IsEnact: 1, Passed: 0 }, [0]);
    await seedEvent(2, 'ResolutionResult', 9,
      { ResolutionType: 7, ProposerPlayerID: -1, Decision: 0, IsEnact: 0, Passed: 1 }, [0]);
    await seedEvent(3, 'PlayerGifted', 9, { GivingPlayerID: 0, ReceivingPlayerID: 1, GoldAmount: 10 }, [0]);

    expect(eventTypes(await client.call({ PlayerID: 0 }))).toEqual({ 9: ['ResolutionResult', 'ResolutionResult', 'PlayerGifted'] });
    for (const PlayerID of [1, 2, 21]) {
      expect(eventTypes(await client.call({ PlayerID }))).toEqual({ 9: ['ResolutionResult', 'ResolutionResult'] });
    }
    const report = await client.call({ PlayerID: 2, Formatted: true });
    expect(report).toEqual({ 9: [
      expect.stringMatching(/Enact.*World Religion.*failed.*Egypt/),
      expect.stringMatching(/Repeal.*Resolution 7.*passed/),
    ] });
    expect(report['9'][1]).not.toMatch(/proposed by|Player -1/);
  });
});
