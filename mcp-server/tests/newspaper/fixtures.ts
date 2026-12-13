import { expect } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import type { NewspaperProjectionContext } from '../../src/newspaper/evidence/projection.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { newspaperGameCatalogKey, newspaperGameCatalogVersion } from '../../src/newspaper/evidence/game-catalog.js';
import { event, summary } from '../fixtures/newspaper-seeds.js';

// Recordings and inserts shared with the tool and transport tests.
export {
  createEvidenceDatabase, openEvidenceRecording, summaryRow, summary, event, city, seedEvidence
} from '../fixtures/newspaper-seeds.js';

/** Insert one public player identity. */
export async function insertPlayer(db: Kysely<KnowledgeDatabase>, key: number, civilization = `Civ${key}`,
  { isMajor = 1, teamID = key }: { isMajor?: number; teamID?: number } = {}) {
  await db.insertInto('PlayerInformations').values({
    Key: key, TeamID: teamID, Civilization: civilization, Leader: `Leader${key}`, IsMajor: isMajor, IsHuman: 0, Data: {}
  } as any).execute();
}

/** Save the per-game catalog the way the live server prepares it for replay, with empty lists by default. */
export async function saveGameCatalog(db: Kysely<KnowledgeDatabase>, catalog: Record<string, unknown> = {}) {
  const value = {
    version: newspaperGameCatalogVersion, language: 'en_US', gameLanguage: 'en_US',
    units: {}, buildings: {}, improvements: {}, ...catalog
  };
  await db.insertInto('GameMetadata').values({ Key: newspaperGameCatalogKey, Value: JSON.stringify(value) }).execute();
}

type VictoryTracks = Partial<Record<'domination' | 'science' | 'culture' | 'diplomatic', unknown>>;

/** Insert one recorded victory-progress row; each track is a JSON reading or a recorded status string. */
export async function insertVictoryProgress(db: Kysely<KnowledgeDatabase>, id: number, turn: number, tracks: VictoryTracks,
  { key = 0, createdAt = 4000 + turn }: { key?: number; createdAt?: number } = {}) {
  /** Store a reading the way the recorder does: status text as is, anything else as JSON. */
  const column = (value: unknown) => value === undefined ? 'Not available' : typeof value === 'string' ? value : JSON.stringify(value);
  await db.insertInto('VictoryProgress').values({
    ID: id, Key: key, Turn: turn, Version: id, IsLatest: 0, CreatedAt: createdAt, Payload: {}, Changes: [],
    DominationVictory: column(tracks.domination), ScienceVictory: column(tracks.science),
    CulturalVictory: column(tracks.culture), DiplomaticVictory: column(tracks.diplomatic)
  } as any).execute();
}

/** Replace VictoryProgress with a table from an older recording that has none of the victory columns. */
export async function createLegacyVictoryTable(db: Kysely<KnowledgeDatabase>) {
  await db.schema.dropTable('VictoryProgress').execute();
  await db.schema.createTable('VictoryProgress')
    .addColumn('ID', 'integer', column => column.primaryKey().autoIncrement())
    .addColumn('Key', 'integer', column => column.notNull())
    .addColumn('Turn', 'integer', column => column.notNull())
    .addColumn('CreatedAt', 'integer', column => column.notNull())
    .execute();
}

/**
 * Receiver 0 has met players 1 and 2, but not 3 or 4. Optional diplomats sit at the capitals of players 1 and 2
 * on the roster from before the event turn.
 */
export function projectionContext(firstPartyPoints?: number, secondPartyPoints = firstPartyPoints): NewspaperProjectionContext {
  const earlierRoster = { ID: 1, Key: 0, Turn: 9, CreatedAt: 1009, Spies: Object.fromEntries([1, 2].map(id => [
    `Agent${id}`, { Role: 'Diplomat', State: 'Schmoozing', Location: `Capital${id} (Civ${id})`,
      Network: id === 1 ? firstPartyPoints : secondPartyPoints, NetworkPerTurn: 0 }
  ])) };
  return {
    receiverPlayerID: 0,
    summaries: [
      { Key: 0, Player0: 2, Resources: { Iron: '1 / 1' } },
      { Key: 1, Player0: 1 }, { Key: 2, Player0: 1 }, { Key: 3, Player0: 0 }, { Key: 4, Player0: 0 }
    ] as any,
    players: [0, 1, 2, 3, 4].map(Key => ({ Key, TeamID: Key, IsMajor: 1, Civilization: `Civ${Key}`, Leader: `Leader${Key}` })) as any,
    cityHistory: [1, 2].map(id => ({ Key: id, ID: id, Turn: 9, CreatedAt: 1009, Name: `Capital${id}`,
      Owner: `Civ${id}`, X: id, Y: 0, IsCapital: 1, Player0: 1 })),
    espionage: { turn: 10, ...(firstPartyPoints === undefined ? {} : { earlierRoster }), rosters: new Map() }
  };
}

/** Build a recorded event on turn 10 with explicit receiver access. */
export function eventRow(Type: string, Payload: Record<string, unknown>, Player0 = 1) {
  return { ID: 90, Turn: 10, CreatedAt: 3010, Player0, Type, Payload } as any;
}

/** Build a deal whose private terms have both readable and structured representations. */
export function deal(from = 1, to = 2) {
  return eventRow('DealMade', {
    FromPlayerID: from, ToPlayerID: to,
    FromPlayer: { Name: `Leader${from}`, Civilization: `Civ${from}` }, ToPlayer: { Name: `Leader${to}`, Civilization: `Civ${to}` },
    StartTurn: 10,
    FromGives: ['40 Gold'], ToGives: ['Open Borders'], TurnsRemaining: 30, PeaceTreatyType: 0,
    TradedItems: [
      { FromPlayerID: from, ItemType: 'Gold', Data1: 40, Data2: 0, Data3: 0, Duration: 0 },
      { FromPlayerID: to, ItemType: 'OpenBorders', Data1: 0, Data2: 0, Data3: 0, Duration: 30 }
    ],
    Memo: 'private unrelated text', Unknown: { Player: { ID: 3, Civilization: 'Civ3' } }
  });
}

/** Assert that a projected event carries nothing that names unmet player 3 or 4. */
export function expectNoUnmetIdentity(event: unknown): void {
  const text = JSON.stringify(event);
  for (const name of ['Civ3', 'Leader3', 'Lyon', 'Civ4', 'Leader4']) expect(text).not.toContain(name);
}

/** Insert a dated city observation; every field not overridden copies the seeded observation of city 42. */
export async function cityObservation(db: Kysely<KnowledgeDatabase>, overrides: Record<string, unknown>) {
  const seeded = await db.selectFrom('CityInformations').selectAll().where('ID', '=', 21).executeTakeFirstOrThrow();
  await db.insertInto('CityInformations').values({ ...seeded, ...overrides } as any).execute();
}

/** Build an evidence request for receiver 0 over turn 11, with overrides. */
export function newspaperRequest(overrides: Record<string, unknown> = {}) {
  return { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 11, ...overrides };
}

/** Record one spy operation by player 0 against player 1 at Port, with overrides and explicit access. */
export async function espionageOperation(db: Kysely<KnowledgeDatabase>, id: number, turn: number,
  values: Record<string, unknown> = {}, level = 1) {
  await event(db, id, turn, 'EspionageResult', {
    SourcePlayerID: 0, TargetPlayerID: 1, SpyResult: 'Undetected', TechID: 0, AmountStolen: 0,
    CityX: 2, CityY: 3, City: { Owner: 'Civ1', City: 'Port', CityID: 42 }, ...values
  }, level);
}

/** Record one player turn marker. */
export async function playerTurn(db: Kysely<KnowledgeDatabase>, id: number, turn: number, playerID: number, level = 1) {
  await event(db, id, turn, 'PlayerDoTurn', { PlayerID: playerID }, level);
}

/** Seed majors 0 to 2 and city-states 22 and 23; receiver 0 meets 2 and 23 only on turn 9, after the events. */
export async function seedLateContacts(db: Kysely<KnowledgeDatabase>) {
  for (const key of [0, 1, 2, 22, 23]) await insertPlayer(db, key, `Civ${key}`, { isMajor: key < 22 ? 1 : 0 });
  await summary(db, 1, 0, 5, 2);
  await summary(db, 2, 1, 5, 1);
  await summary(db, 3, 22, 5, 1);
  await summary(db, 4, 2, 9, 1);
  await summary(db, 5, 23, 9, 1);
}

/** Catalog names for recorded events: a religion, world and national wonders, and scripted events with world choices. */
export const recordedEventCatalog = {
  religions: { 2: 'Taoism' }, wonders: ['Petra'], nationalWonders: ['Heroic Epic'], cityEvents: { 2: 'Flood' },
  cityEventChoices: { 2: 'Rebuild', 3: 'Evacuate' }, playerEvents: { 2: 'Reform' },
  playerEventChoices: { 2: 'Reorganize', 3: 'Festival' }, worldCityEventChoices: [3], worldPlayerEventChoices: [3]
};

/** Read receiver 0's events after turn 5 through turn 10, indexed by the original event ID. */
export async function projectedEventsByID(db: Kysely<KnowledgeDatabase>) {
  const evidence = await queryNewspaperEvidence(db, { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 });
  return new Map(evidence.events.map(row => [row.source.id, row]));
}
