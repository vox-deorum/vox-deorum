import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { newspaperEvidenceRequestSchema, newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { newspaperGameCatalogKey } from '../../src/newspaper/evidence/game-catalog.js';
import { createEvidenceDatabase, seedEvidence, summary, summaryRow, event, city } from './fixtures.js';

const request = { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10, comparisonRange: { fromTurn: 5, toTurn: 10 } };
let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('evidence window, cutoff and contact', () => {
  it('should use snapshots for wonder teasers until the catalog supplies a wonder list', async () => {
    await event(db, 201, 10, 'CityConstructed', { OwnerID: 3, BuildingType: 'Beacon' }, 0);
    await event(db, 202, 10, 'CityConstructed', { OwnerID: 3, BuildingType: 'Petra' }, 0);
    /** Read the candidates that actually reached the newspaper as teasers. */
    const teasers = async () => (await queryNewspaperEvidence(db, request)).events.filter(row => row.access.source === 'unmet');
    expect(await teasers()).toMatchObject([{ values: { Building: 'Beacon' } }]);
    const legacy = { version: 2, units: {}, buildings: {}, improvements: {} };
    await db.insertInto('GameMetadata').values({ Key: newspaperGameCatalogKey, Value: JSON.stringify(legacy) }).execute();
    expect(await teasers()).toMatchObject([{ values: { Building: 'Beacon' } }]);
    await db.updateTable('GameMetadata').set({ Value: JSON.stringify({ ...legacy, version: 3, wonders: ['Petra'] }) })
      .where('Key', '=', newspaperGameCatalogKey).execute();
    expect(await teasers()).toMatchObject([{ values: { Building: 'Petra' } }]);
    await db.updateTable('GameMetadata').set({ Value: JSON.stringify({ ...legacy, version: 3, wonders: [] }) })
      .where('Key', '=', newspaperGameCatalogKey).execute();
    expect(await teasers()).toEqual([]);
  });

  it('should keep the receiving team’s last named technology changes through the cutoff', async () => {
    await event(db, 200, 2, 'TeamTechResearched', { TeamID: 0, TechID: 'Printing Press', ChangeAmount: 1 }, 0);
    await event(db, 201, 4, 'TeamTechResearched', { TeamID: 0, TechID: 'Writing', ChangeAmount: 1 });
    await event(db, 202, 4, 'TeamTechResearched', { TeamID: 0, TechID: 'Writing', ChangeAmount: -1 });
    await event(db, 203, 8, 'TeamTechResearched', { TeamID: 1, TechID: 'Radio', ChangeAmount: 1 });
    await event(db, 204, 9, 'TeamTechResearched', { TeamID: 0, TechID: 8, ChangeAmount: 1 });
    await event(db, 205, 10, 'TeamTechResearched', { TeamID: 0, TechID: 'Writing', ChangeAmount: 0 });
    await event(db, 206, 11, 'TeamTechResearched', { TeamID: 0, TechID: 'Printing Press', ChangeAmount: -1 });

    const evidence = newspaperEvidenceSchema.parse(await queryNewspaperEvidence(db, request));
    expect(evidence.receiverTechnologies).toEqual([
      { name: 'Writing', gained: false, source: { table: 'GameEvents', id: 202, turn: 4, createdAt: 2004 } },
      { name: 'Printing Press', gained: true, source: { table: 'GameEvents', id: 200, turn: 2, createdAt: 2002 } },
    ]);
    expect(evidence.events.some(row => row.source.id === 200 || row.source.id === 202)).toBe(false);
  });

  it('should return the same evidence from a recording without the turn index', async () => {
    const before = await queryNewspaperEvidence(db, request);
    // Seeded events after turn 5 through the cutoff, leaving out the unmet civilization's policy (105).
    expect(before.events.map(row => row.source.id)).toEqual([102, 103, 106]);
    await db.schema.dropIndex('idx_gameevents_turn').execute();
    expect(await queryNewspaperEvidence(db, request)).toEqual(before);
  });

  it('should return identical evidence with superseded history before the required window', async () => {
    // The pre-window diplomacy baseline is required evidence too.
    for (const key of [0, 1, 2]) await summary(db, 3000 + key, key, 4, 2);
    const before = await queryNewspaperEvidence(db, request);
    expect(before.diplomacy.baseline.map(row => [row.subjectID, row.source.id])).toEqual([[0, 3000], [1, 3001], [2, 3002]]);
    expect(before.players.map(row => [row.subjectID, row.source.id])).toEqual([[0, 5], [1, 6]]);
    expect(before.comparisons.players.map(row => [row.subjectID, row.source.id])).toEqual([[0, 1], [1, 2], [0, 5], [1, 6]]);
    await db.insertInto('PlayerSummaries').values(Array.from({ length: 60 }, (_, index) =>
      summaryRow(1000 + index, index % 3, Math.floor(index / 15), 2, {
        Gold: index, PolicyBranches: { Tradition: ['A'] }, DiplomatPoints: { Player1: 800, Player2: 800 }
      }))).execute();
    expect(await queryNewspaperEvidence(db, request)).toEqual(before);
  });

  it('should read full national facts for a visible player older than the window', async () => {
    await db.deleteFrom('PlayerSummaries').where('Key', '=', 1).execute();
    await summary(db, 100, 0, 2, 2, { DiplomatPoints: {} });
    await summary(db, 101, 1, 2, 1, { CulturePerTurn: 4, PolicyBranches: { Tradition: ['A'] } });
    const result = await queryNewspaperEvidence(db, request);
    const stale = result.players.find(row => row.subjectID === 1)!;
    expect(stale.source.turn).toBe(2);
    expect(stale.values.CulturePerTurn).toBe(4);
    expect(stale.values.PolicyBranches).toEqual({ Tradition: ['A'] });
  });

  it('should select by cutoff and insertion ID rather than IsLatest or Version', async () => {
    await db.updateTable('PlayerSummaries').set({ Version: 999 }).where('ID', '=', 4).execute();
    const result = await queryNewspaperEvidence(db, request);
    expect(result.players.find(row => row.subjectID === 0)).toMatchObject({
      source: { table: 'PlayerSummaries', id: 5, turn: 10, createdAt: 1010 }, values: { Gold: 20, Era: 'Classical' }
    });
    expect(result.comparisons.players.filter(row => row.subjectID === 0).map(row => row.source.id)).toEqual([1, 5]);
    expect(newspaperEvidenceSchema.parse(result)).toEqual(result);
  });

  it('should order snapshots by turn even when an earlier turn was inserted later', async () => {
    await summary(db, 100, 0, 7, 2, { Gold: 7 });
    const result = await queryNewspaperEvidence(db, request);
    expect(result.players.find(row => row.subjectID === 0)?.source).toMatchObject({ id: 5, turn: 10 });
    expect(result.comparisons.players.filter(row => row.subjectID === 0).map(row => row.source.id)).toEqual([1, 100, 5]);
  });

  it('should bound events after previous check through cutoff and keep raw false and zero', async () => {
    const result = await queryNewspaperEvidence(db, request);
    expect(result.events.map(row => row.source.id)).toEqual([102, 103, 106]);
    expect(result.events[0].values.IsAggressor).toBe(false);
    expect(result.events[1].values).toEqual({ TeamID: 0, HasTech: false });
    expect(result.events[1].source.createdAt).toBe(2010);
    expect(result.events[2].values).toEqual({ PlayerID: 0, HolyCityID: 42 });
    expect((await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 10 })).events).toEqual([]);
  });

  it('should return own trade values, public culture, full city facts and original source IDs', async () => {
    await db.updateTable('PlayerSummaries').set({ Spies: JSON.stringify({
      Envoy: { Role: 'Diplomat', State: 'Schmoozing', Location: 'Port (Civ1)', Network: 200 }
    }) }).where('ID', '=', 5).execute();
    const result = await queryNewspaperEvidence(db, request);
    expect(result.players.map(row => row.subjectID)).toEqual([0, 1]);
    expect(result.players[0].values.OutgoingTradeRoutes).toEqual({ 'Home => Port (Civ1)': { FromGold: 0, ToFood: -1 } });
    expect(result.players[0].values).toHaveProperty('FoundedReligion', null);
    expect(result.players[1].values).toMatchObject({ CulturePerTurn: 9, TourismPerTurn: 0, Gold: 999, PolicyBranches: { Tradition: ['A', 'B'] } });
    expect(result.players[1].values).not.toHaveProperty('OutgoingTradeRoutes');
    expect(result.comparisons.players.find(row => row.subjectID === 1)?.values.PolicyBranches).toEqual({ Tradition: ['A', 'B'] });
    expect(result.cities[0]).toMatchObject({ subjectID: 42, source: { id: 21 }, values: { Population: 0, HitPoints: 0, MajorityReligion: null, IsPuppet: 0, IsCapital: 1, Wonders: ['Beacon'], FoodPerTurn: 999 } });
  });

  it('should anonymize an unmet party, drop events with only unmet parties and avoid retrospective contact grants', async () => {
    await event(db, 107, 10, 'PlayerAdoptPolicy', { PlayerID: 3, PolicyID: 4 });
    await event(db, 108, 10, 'DeclareWar', { OriginatingPlayerID: 3, TargetTeamID: 0, IsAggressor: true, OriginatingPlayer: { Name: 'Leader3', Civilization: 'Civ3' } });
    await event(db, 109, 10, 'MakePeace', { OriginatingPlayerID: 3, TargetTeamID: 0, OriginatingPlayer: { Name: 'Leader3', Civilization: 'Civ3' } });
    await event(db, 112, 10, 'MakePeace', { OriginatingPlayerID: 3, TargetTeamID: 5 });
    const before = await queryNewspaperEvidence(db, request);
    expect(before.events.find(row => row.source.id === 108)?.values)
      .toEqual({ OriginatingPlayerID: { anonymous: true }, TargetTeamID: 0, IsAggressor: true });
    expect(before.events.find(row => row.source.id === 109)?.values).toEqual({ OriginatingPlayerID: { anonymous: true }, TargetTeamID: 0 });
    expect(before.events.map(row => row.source.id)).not.toContain(107);
    expect(before.events.map(row => row.source.id)).not.toContain(112);
    expect(JSON.stringify(before.events)).not.toContain('Civ3');
    await summary(db, 8, 3, 11, 1, { CulturePerTurn: 12 });
    const later = await queryNewspaperEvidence(db, { ...request, cutoffTurn: 11 });
    expect(later.events.map(row => row.source.id)).not.toContain(107);
    expect(later.events.find(row => row.source.id === 108)?.values.OriginatingPlayerID).toEqual({ anonymous: true });
  });

  it('should use the final same-turn contact summary for a meeting and subsequent events', async () => {
    await summary(db, 8, 2, 10, 0);
    await event(db, 110, 10, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 2,
      CurrentTeam: { Player_0: 'Leader0' }, OtherTeam: { Player_2: 'Leader2' } });
    await event(db, 111, 10, 'PlayerAdoptPolicy', { PlayerID: 2, PolicyID: 4,
      Player: { Name: 'Leader2', Civilization: 'Civ2' } });
    const before = await queryNewspaperEvidence(db, request);
    expect(before.events.find(row => row.source.id === 110)?.values.OtherTeamID).toEqual({ anonymous: true });
    expect(before.events.map(row => row.source.id)).not.toContain(111);
    await summary(db, 9, 2, 10, 1);
    const result = await queryNewspaperEvidence(db, request);
    expect(result.events.find(row => row.source.id === 110)?.values.OtherTeamID).toBe(2);
    expect(result.events.map(row => row.source.id)).toContain(111);
  });

  it('should keep earlier results unchanged after future rows or restricted fields are added', async () => {
    const before = await queryNewspaperEvidence(db, request);
    await summary(db, 90, 1, 30, 2, { CulturePerTurn: 1000, DiplomatPoints: { Player2: 900 } });
    await event(db, 200, 30, 'TeamSetEra', { TeamID: 0, NewEra: 6 });
    await db.updateTable('PlayerSummaries').set({ CurrentResearch: 'Secret', SciencePerTurn: 99,
      Spies: JSON.stringify({ Secret: { Location: 'Unknown' } }) }).where('Key', '=', 1).execute();
    expect(await queryNewspaperEvidence(db, request)).toEqual(before);
  });

  it('should show foreign deal terms and grade them exact only after a diplomat at one party reaches the threshold', async () => {
    await summary(db, 8, 2, 5, 1);
    await summary(db, 9, 0, 10, 2, { Spies: {
      Envoy1: { Role: 'Diplomat', State: 'Schmoozing', Location: 'Port (Civ1)', Network: 800 }
    } });
    const payload = { FromPlayerID: 1, ToPlayerID: 2, StartTurn: 10, PeaceTreatyType: 0,
      FromPlayer: { Name: 'Leader1', Civilization: 'Civ1' }, ToPlayer: { Name: 'Leader2', Civilization: 'Civ2' },
      FromGives: ['40 Gold'], ToGives: {},
      TurnsRemaining: -1, TradedItems: [{ FromPlayerID: 1, ItemType: 'Gold', Data1: 40, Data2: 0, Data3: 0, Duration: 0 }] };
    await event(db, 107, 10, 'DealMade', payload);
    await event(db, 108, 11, 'DealMade', payload);
    const result = await queryNewspaperEvidence(db, { ...request, cutoffTurn: 11 });
    const older = result.events.find(row => row.source.id === 107)!;
    const newer = result.events.find(row => row.source.id === 108)!;
    for (const deal of [older, newer]) expect(deal.values).toMatchObject(payload);
    expect(older.access.terms).toEqual({ level: 'rumor', source: 'met' });
    expect(newer.access.terms).toEqual({ level: 'exact', source: 'diplomat', points: 800 });
  });

  it('should omit comparison reads when none are requested', async () => {
    const { comparisonRange: _range, ...latestOnly } = request;
    expect((await queryNewspaperEvidence(db, latestOnly)).comparisons).toEqual({ players: [], cities: [] });
  });

  it('should reject invalid perspectives and ranges before querying', () => {
    for (const invalid of [
      { ...request, receiverPlayerID: 22 }, { ...request, cutoffTurn: 4 },
      { ...request, comparisonRange: { fromTurn: 9, toTurn: 8 } },
      { ...request, comparisonRange: { fromTurn: 0, toTurn: 11 } }
    ]) expect(newspaperEvidenceRequestSchema.safeParse(invalid).success).toBe(false);
  });

  it('should publish an unwitnessed researched technology for a met team in full', async () => {
    await event(db, 120, 10, 'TeamTechResearched', { TeamID: 1, TechID: 'Printing Press', ChangeAmount: 3 }, 0);
    const projected = (await queryNewspaperEvidence(db, request)).events.find(row => row.source.id === 120)!;
    expect(projected.values).toEqual({ TeamID: 1, Tech: 'Printing Press', ChangeAmount: 3 });
  });

  it('should report partially known teams and use contact at the event turn', async () => {
    await event(db, 120, 10, 'TeamTechResearched', { TeamID: 7, TechID: 'Pottery', ChangeAmount: 1 }, 0);
    await db.insertInto('PlayerInformations').values([
      { Key: 4, TeamID: 9, Civilization: 'Civ4', Leader: 'Leader4', IsMajor: 1, IsHuman: 0, Data: {} },
      { Key: 5, TeamID: 9, Civilization: 'Civ5', Leader: 'Leader5', IsMajor: 1, IsHuman: 0, Data: {} }
    ] as any).execute();
    await summary(db, 20, 4, 10, 1);
    await summary(db, 21, 5, 10, 0);
    await event(db, 121, 10, 'TeamTechResearched', { TeamID: 9, TechID: 'Pottery', ChangeAmount: 1 }, 0);
    await summary(db, 22, 2, 9, 1);
    await event(db, 122, 8, 'TeamTechResearched', { TeamID: 2, TechID: 'Pottery', ChangeAmount: 1 }, 0);
    await event(db, 123, 10, 'TeamTechResearched', { TeamID: 2, TechID: 'Writing', ChangeAmount: 1 }, 0);

    const { events } = await queryNewspaperEvidence(db, request);
    const ids = events.map(row => row.source.id);
    expect(ids).not.toContain(120);
    expect(events.find(row => row.source.id === 121)?.values).toMatchObject({
      TeamID: { anonymous: true }, TeamMembers: [4, { anonymous: true }], Tech: 'Pottery'
    });
    expect(ids).not.toContain(122);
    expect(ids).toContain(123);
  });

  it('should report each event once in order, keep window bounds and keep a recorded technology loss as a loss', async () => {
    await event(db, 120, 10, 'TeamTechResearched', { TeamID: 1, TechID: 'Pottery', ChangeAmount: 4 }, 1);
    await event(db, 121, 10, 'TeamSetHasTech', { TeamID: 1, TechID: 'Writing', HasTech: true }, 0);
    await event(db, 123, 9, 'TeamTechResearched', { TeamID: 1, TechID: 'Writing', ChangeAmount: 1 }, 0);
    await event(db, 124, 10, 'TeamTechResearched', { TeamID: 1, TechID: 'Writing', ChangeAmount: -1 }, 0);

    const result = await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 9, historyFromTurn: 5 });
    const ids = result.events.map(row => row.source.id);
    expect(ids.filter(id => id >= 120)).toEqual([120, 121, 124]);
    expect(result.events.find(row => row.source.id === 124)?.values).toEqual({ TeamID: 1, Tech: 'Writing', ChangeAmount: -1 });
    expect(result.history?.events.find(row => row.source.id === 123)?.values).toEqual({ TeamID: 1, Tech: 'Writing', ChangeAmount: 1 });
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
  });

  it('should publish a witnessed construction without a significance marker', async () => {
    await event(db, 201, 10, 'CityConstructed', { OwnerID: 1, CityID: 42, BuildingType: 'Granary' });
    await db.updateTable('GameEvents').set({ CreatedAt: 4010 }).where('ID', '=', 201).execute();

    const constructed = (await queryNewspaperEvidence(db, request)).events.find(row => row.source.id === 201)!;
    expect(constructed.values).toMatchObject({ Building: 'Granary', CityX: 0, CityY: 4 });
    expect(constructed.values).not.toHaveProperty('IsImportant');
  });

  it('should tease a wonder by an unmet civilization only when a single city records it as a wonder', async () => {
    // Player 3 is never met. Pyramids is recorded at one plot, Heroic Epic at two, so only Pyramids counts.
    await city(db, 30, 9, { Key: 50, X: 9, Owner: 'Civ3', Name: 'Lyon', Player0: 0, Wonders: ['Pyramids', 'Heroic Epic'] });
    await city(db, 31, 9, { Key: 51, X: 8, Owner: 'Civ2', Name: 'Tyre', Player0: 0, Wonders: ['Heroic Epic'] });
    await event(db, 201, 10, 'CityConstructed', { OwnerID: 3, CityID: 50, BuildingType: 'Pyramids', City: { City: 'Lyon' } }, 2);
    await event(db, 202, 10, 'CityConstructed', { OwnerID: 3, CityID: 50, BuildingType: 'Heroic Epic' }, 2);

    const events = (await queryNewspaperEvidence(db, request)).events;
    expect(events.find(row => row.source.id === 201)).toMatchObject({
      values: { OwnerID: { anonymous: true }, Building: 'Pyramids' }, access: { level: 'rumor', source: 'unmet' }
    });
    expect(events.map(row => row.source.id)).not.toContain(202);
    expect(JSON.stringify(events)).not.toMatch(/Lyon|Civ3/);
  });
});
