/**
 * Knowledge Database Initialization and Migration Utility
 * Handles SQLite database creation and schema migration using Kysely
 */

import { Kysely, sql } from 'kysely';
import { checkpointTables, MaxMajorCivs, type KnowledgeDatabase } from './base.js';
import {
  createPublicKnowledgeTable,
  createTimedKnowledgeTable,
  createTimedKnowledgeIndexes,
  createMutableKnowledgeTable,
  createMutableKnowledgeIndexes
} from './table-utils.js';

/** Add missing text columns to an existing table, leaving old rows untouched. */
async function ensureTextColumns(
  db: Kysely<KnowledgeDatabase>, tableName: keyof KnowledgeDatabase, columns: string[]
): Promise<void> {
  const table = (await db.introspection.getTables()).find(entry => entry.name === tableName);
  for (const name of columns) {
    if (table && !table.columns.some(column => column.name === name)) {
      await db.schema.alterTable(tableName).addColumn(name, 'text').execute();
    }
  }
}

/** Add missing integer columns to an existing table, backfilling old rows with the given default. */
async function ensureIntegerColumns(
  db: Kysely<KnowledgeDatabase>, tableName: keyof KnowledgeDatabase, columns: string[], defaultValue: number
): Promise<void> {
  const table = (await db.introspection.getTables()).find(entry => entry.name === tableName);
  for (const name of columns) {
    if (table && !table.columns.some(column => column.name === name)) {
      await db.schema.alterTable(tableName)
        .addColumn(name, 'integer', (col) => col.defaultTo(defaultValue))
        .execute();
    }
  }
}

/**
 * Add the nullable checkpoint link to every table a turn checkpoint writes, keeping old rows with
 * unknown provenance, and index it for lookups by checkpoint and for resync cleanup.
 */
async function ensureCheckpointColumns(db: Kysely<KnowledgeDatabase>): Promise<void> {
  const tables = await db.introspection.getTables();
  for (const tableName of checkpointTables) {
    const table = tables.find(entry => entry.name === tableName);
    if (table && !table.columns.some(column => column.name === 'CheckpointEventID')) {
      await db.schema.alterTable(tableName).addColumn('CheckpointEventID', 'integer').execute();
    }
    await db.schema
      .createIndex(`idx_${tableName.toLowerCase()}_checkpoint`)
      .on(tableName)
      .column('CheckpointEventID')
      .ifNotExists()
      .execute();
  }
}

/**
 * Setup a knowledge database
 * Creates the database file and schema if it doesn't exist
 * Always runs migrations and creates database if not exists
 */
export async function setupKnowledgeDatabase(
  db: Kysely<KnowledgeDatabase>
): Promise<Kysely<KnowledgeDatabase>> {
  
  // Create GameMetadata table
  await db.schema
    .createTable('GameMetadata')
    .ifNotExists()
    .addColumn('Key', 'text', (col) => col.primaryKey())
    .addColumn('Value', 'text', (col) => col.notNull())
    .execute();
  
  // Create RenderEvents table (render-time events for video metadata)
  await db.schema
    .createTable('RenderEvents')
    .ifNotExists()
    .addColumn('ID', 'integer', (col) => col.primaryKey().autoIncrement())
    .addColumn('Time', 'integer', (col) => col.notNull())
    .addColumn('Turn', 'integer', (col) => col.notNull())
    .addColumn('Event', 'text', (col) => col.notNull())
    .addColumn('Payload', 'text')
    .execute();
  await db.schema
    .createIndex('idx_renderevents_turn')
    .ifNotExists()
    .on('RenderEvents')
    .column('Turn')
    .execute();

  // Create GameEvents table (TimedKnowledge implementation)
  await createTimedKnowledgeTable(db, 'GameEvents')
    .addColumn('Type', 'text', (col) => col.notNull())
    .execute();
  // Create indexes for GameEvents table
  await createTimedKnowledgeIndexes(db, 'GameEvents', 'Type');
  await db.schema
    .createIndex('idx_gameevents_turn')
    .ifNotExists()
    .on('GameEvents')
    .column('Turn')
    .execute();
  await db.schema
    .createIndex('idx_gameevents_type_turn')
    .ifNotExists()
    .on('GameEvents')
    .columns(['Type', 'Turn'])
    .execute();

  // Create StrategyChanges table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'StrategyChanges')
    .addColumn('GrandStrategy', 'integer')
    .addColumn('EconomicStrategies', 'text') // JSON array
    .addColumn('MilitaryStrategies', 'text') // JSON array
    .addColumn('Rationale', 'text')
    .execute();
  // Create indexes for StrategyChanges table
  await createMutableKnowledgeIndexes(db, 'StrategyChanges');

  // Create PolicyChanges table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'PolicyChanges')
    .addColumn('Policy', 'text', (col) => col.notNull())
    .addColumn('Rationale', 'text', (col) => col.notNull())
    .addColumn('IsBranch', 'integer', (col) => col.notNull())
    .execute();
  // Create indexes for PolicyChanges table
  await createMutableKnowledgeIndexes(db, 'PolicyChanges');

  // Create ResearchDecisions table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'ResearchChanges')
    .addColumn('Technology', 'text', (col) => col.notNull())
    .addColumn('Rationale', 'text', (col) => col.notNull())
    .execute();
  // Create indexes for ResearchChanges table
  await createMutableKnowledgeIndexes(db, 'ResearchChanges');

  await createMutableKnowledgeTable(db, 'IdeologyChanges')
    .addColumn('Tenet', 'text', (col) => col.notNull())
    .addColumn('Rationale', 'text', (col) => col.notNull())
    .execute();
  await createMutableKnowledgeIndexes(db, 'IdeologyChanges');

  // Create RelationshipChanges table (TimedKnowledge implementation)
  await createTimedKnowledgeTable(db, 'RelationshipChanges')
    .addColumn('PlayerID', 'integer', (col) => col.notNull())
    .addColumn('TargetID', 'integer', (col) => col.notNull())
    .addColumn('PublicValue', 'integer', (col) => col.notNull())
    .addColumn('PrivateValue', 'integer', (col) => col.notNull())
    .addColumn('Rationale', 'text', (col) => col.notNull())
    .execute();
  // Create indexes for RelationshipChanges table
  await createTimedKnowledgeIndexes(db, 'RelationshipChanges', 'PlayerID');
  // Create additional index for TargetID
  await db.schema
    .createIndex('idx_relationshipchanges_targetid')
    .on('RelationshipChanges')
    .columns(['TargetID', 'Turn'])
    .ifNotExists()
    .execute();
  // Find the latest relationship change for each target of one player.
  await db.schema
    .createIndex('idx_relationshipchanges_player_target_turn')
    .ifNotExists()
    .on('RelationshipChanges')
    .columns(['PlayerID', 'TargetID', 'Turn'])
    .execute();

  // Create PlayerOptions table (TimedKnowledge implementation)
  await createTimedKnowledgeTable(db, 'PlayerOptions')
    .addColumn('PlayerID', 'integer', (col) => col.notNull()) // Player ID
    .addColumn('EconomicStrategies', 'text') // JSON array
    .addColumn('MilitaryStrategies', 'text') // JSON array
    .addColumn('Technologies', 'text') // JSON array
    .addColumn('NextResearch', 'text') // Next technology to research (nullable)
    .addColumn('Policies', 'text') // JSON array
    .addColumn('PolicyBranches', 'text') // JSON array
    .addColumn('NextPolicy', 'text') // Next policy to select (nullable)
    .addColumn('NextBranch', 'text') // Next policy branch to select (nullable)
    .addColumn('FirstTenets', 'text') // JSON array
    .addColumn('FirstTenet', 'text')
    .addColumn('Ideology', 'text')
    .execute();
  // Create indexes for PlayerOptions table
  await createTimedKnowledgeIndexes(db, 'PlayerOptions', 'PlayerID');
  await ensureTextColumns(db, 'PlayerOptions', ['FirstTenets', 'FirstTenet', 'Ideology', 'Waiting', 'Directives']);
  await ensureNullableIntegerColumns(db, 'PlayerOptions', ['FirstTenetWindowOpen']);

  // Create PersonaChanges table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'PersonaChanges')
    // Core Competitiveness & Ambition
    .addColumn('VictoryCompetitiveness', 'integer', (col) => col.notNull())
    .addColumn('WonderCompetitiveness', 'integer', (col) => col.notNull())
    .addColumn('MinorCivCompetitiveness', 'integer', (col) => col.notNull())
    .addColumn('Boldness', 'integer', (col) => col.notNull())

    // War & Peace Tendencies (including defensive traits)
    .addColumn('WarBias', 'integer', (col) => col.notNull())
    .addColumn('HostileBias', 'integer', (col) => col.notNull())
    .addColumn('WarmongerHate', 'integer', (col) => col.notNull())
    .addColumn('NeutralBias', 'integer', (col) => col.notNull())
    .addColumn('FriendlyBias', 'integer', (col) => col.notNull())
    .addColumn('GuardedBias', 'integer', (col) => col.notNull())
    .addColumn('AfraidBias', 'integer', (col) => col.notNull())

    // Diplomacy & Cooperation
    .addColumn('DiplomaticBalance', 'integer', (col) => col.notNull())
    .addColumn('Friendliness', 'integer', (col) => col.notNull())
    .addColumn('WorkWithWillingness', 'integer', (col) => col.notNull())
    .addColumn('WorkAgainstWillingness', 'integer', (col) => col.notNull())
    .addColumn('Loyalty', 'integer', (col) => col.notNull())

    // Minor Civ Relations
    .addColumn('MinorCivFriendlyBias', 'integer', (col) => col.notNull())
    .addColumn('MinorCivNeutralBias', 'integer', (col) => col.notNull())
    .addColumn('MinorCivHostileBias', 'integer', (col) => col.notNull())
    .addColumn('MinorCivWarBias', 'integer', (col) => col.notNull())

    // Personality Traits
    .addColumn('DenounceWillingness', 'integer', (col) => col.notNull())
    .addColumn('Forgiveness', 'integer', (col) => col.notNull())
    .addColumn('Meanness', 'integer', (col) => col.notNull())
    .addColumn('Neediness', 'integer', (col) => col.notNull())
    .addColumn('Chattiness', 'integer', (col) => col.notNull())
    .addColumn('DeceptiveBias', 'integer', (col) => col.notNull())

    // Metadata
    .addColumn('Rationale', 'text', (col) => col.notNull())
    .execute();
  // Create indexes for PersonaChanges table
  await createMutableKnowledgeIndexes(db, 'PersonaChanges');

  // Create FlavorChanges table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'FlavorChanges')
    // Military Flavors (18)
    .addColumn('Offense', 'integer')
    .addColumn('Defense', 'integer')
    .addColumn('Mobilization', 'integer')
    .addColumn('CityDefense', 'integer')
    .addColumn('MilitaryTraining', 'integer')
    .addColumn('Recon', 'integer')
    .addColumn('Ranged', 'integer')
    .addColumn('Mobile', 'integer')
    .addColumn('Nuke', 'integer')
    .addColumn('UseNuke', 'integer')
    .addColumn('Naval', 'integer')
    .addColumn('NavalRecon', 'integer')
    .addColumn('NavalGrowth', 'integer')
    .addColumn('NavalTileImprovement', 'integer')
    .addColumn('Air', 'integer')
    .addColumn('AirCarrier', 'integer')
    .addColumn('Antiair', 'integer')
    .addColumn('Airlift', 'integer')

    // Economy Flavors (9)
    .addColumn('Expansion', 'integer')
    .addColumn('Growth', 'integer')
    .addColumn('TileImprovement', 'integer')
    .addColumn('Infrastructure', 'integer')
    .addColumn('Production', 'integer')
    .addColumn('WaterConnection', 'integer')
    .addColumn('Gold', 'integer')
    .addColumn('Science', 'integer')
    .addColumn('Culture', 'integer')

    // Development Flavors (7)
    .addColumn('Happiness', 'integer')
    .addColumn('GreatPeople', 'integer')
    .addColumn('Wonder', 'integer')
    .addColumn('Religion', 'integer')
    .addColumn('Diplomacy', 'integer')
    .addColumn('Spaceship', 'integer')
    .addColumn('Espionage', 'integer')

    // Tactical Flavors (5)
    .addColumn('Risk', 'integer')
    .addColumn('Occupation', 'integer')
    .addColumn('Attrition', 'integer')
    .addColumn('HoldCity', 'integer')
    .addColumn('HoldGround', 'integer')

    // Metadata
    .addColumn('GrandStrategy', 'text', (col) => col.notNull())
    .addColumn('Rationale', 'text', (col) => col.notNull())
    .execute();
  // Create indexes for FlavorChanges table
  await createMutableKnowledgeIndexes(db, 'FlavorChanges');
  await ensureIntegerColumns(db, 'FlavorChanges', ['Risk', 'Occupation', 'Attrition', 'HoldCity', 'HoldGround'], 50);

  // Create PlayerSummaries table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'PlayerSummaries')
    .addColumn('Score', 'integer') // Player's current score (major civs only)
    .addColumn('Era', 'text')
    .addColumn('MajorAlly', 'text')
    .addColumn('Votes', 'integer')
    .addColumn('Cities', 'integer', (col) => col.notNull())
    .addColumn('Population', 'integer', (col) => col.notNull())
    .addColumn('Territory', 'integer') // Number of plots owned (major civs only)
    .addColumn('BestSettlementLocation', 'text')
    .addColumn('Gold', 'integer', (col) => col.notNull())
    .addColumn('GoldPerTurn', 'real', (col) => col.notNull())
    .addColumn('HappinessPercentage', 'integer') // Excess happiness percentage (can be negative)
    .addColumn('GoldenAge', 'text') // Golden Age status (e.g., "5 turns remaining", "Estimated in 8 turns", "Need More Happiness")
    .addColumn('SciencePerTurn', 'integer')
    .addColumn('CulturePerTurn', 'integer')
    .addColumn('FaithPerTurn', 'integer')
    .addColumn('TourismPerTurn', 'integer')
    .addColumn('PolicyBranches', 'text') // JSON object
    .addColumn('Technologies', 'integer', (col) => col.notNull())
    .addColumn('CurrentResearch', 'text') // Current technology being researched
    .addColumn('NextPolicyTurns', 'integer') // Turns until next policy can be adopted
    .addColumn('MilitaryUnits', 'integer') // Current military units needing supply
    .addColumn('MilitarySupply', 'integer') // Maximum supply capacity
    .addColumn('MilitaryStrength', 'integer') // Total military strength (attack power of all units)
    .addColumn('Resources', 'text')
    .addColumn('Monopolies', 'text')
    .addColumn('FoundedReligion', 'text')
    .addColumn('MajorityReligion', 'text')
    .addColumn('Relationships', 'text') // JSON object of diplomatic relationships
    .addColumn('OutgoingTradeRoutes', 'text')
    .addColumn('IncomingTradeRoutes', 'text')
    .addColumn('Spies', 'text')
    .addColumn('DiplomaticDeals', 'text')
    .addColumn('Quests', 'text')
    .addColumn('DiplomatPoints', 'text') // JSON object: "Player0" -> network points
    .execute();
  // Create indexes for PlayerSummaries table
  await createMutableKnowledgeIndexes(db, 'PlayerSummaries');
  await ensureTextColumns(db, 'PlayerSummaries', ['Monopolies']);

  // Create PlayerOpinions table (MutableKnowledge implementation)
  let opinions = createMutableKnowledgeTable(db, 'PlayerOpinions');
  for (let I = 0; I < MaxMajorCivs; I++) {
    opinions = opinions.addColumn('OpinionFrom' + I, 'text')
    opinions = opinions.addColumn('OpinionTo' + I, 'text')
  }
  await opinions.execute();

  // Create indexes for PlayerOpinions table
  await createMutableKnowledgeIndexes(db, 'PlayerOpinions');

  // Create CityInformations table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'CityInformations')
    // Basic fields (visibility level 1)
    .addColumn('Owner', 'text', (col) => col.notNull())
    .addColumn('Name', 'text', (col) => col.notNull())
    .addColumn('X', 'integer', (col) => col.notNull())
    .addColumn('Y', 'integer', (col) => col.notNull())
    .addColumn('Population', 'integer', (col) => col.notNull())
    .addColumn('MajorityReligion', 'text')
    .addColumn('DefenseStrength', 'integer', (col) => col.notNull())
    .addColumn('HitPoints', 'integer', (col) => col.notNull())
    .addColumn('MaxHitPoints', 'integer', (col) => col.notNull())
    .addColumn('IsCapital', 'integer', (col) => col.notNull())
    .addColumn('CapitalLink', 'text')
    .addColumn('MajorOwnerID', 'integer')
    .addColumn('FullBlockade', 'integer')
    .addColumn('IsPuppet', 'integer', (col) => col.notNull())
    .addColumn('IsOccupied', 'integer', (col) => col.notNull())
    .addColumn('IsCoastal', 'integer', (col) => col.notNull())
    // Full fields (visibility level 2)
    .addColumn('FoodStored', 'integer', (col) => col.notNull())
    .addColumn('FoodPerTurn', 'integer', (col) => col.notNull())
    .addColumn('ProductionStored', 'integer', (col) => col.notNull())
    .addColumn('ProductionPerTurn', 'integer', (col) => col.notNull())
    .addColumn('GoldPerTurn', 'integer', (col) => col.notNull())
    .addColumn('SciencePerTurn', 'integer', (col) => col.notNull())
    .addColumn('CulturePerTurn', 'integer', (col) => col.notNull())
    .addColumn('FaithPerTurn', 'integer', (col) => col.notNull())
    .addColumn('TourismPerTurn', 'integer', (col) => col.notNull())
    .addColumn('HappinessDelta', 'integer', (col) => col.notNull())
    .addColumn('UnhappinessSources', 'text') // JSON object of nonzero unhappiness causes
    .addColumn('RazingTurns', 'integer', (col) => col.notNull())
    .addColumn('ResistanceTurns', 'integer', (col) => col.notNull())
    .addColumn('BuildingCount', 'integer', (col) => col.notNull())
    .addColumn('Wonders', 'text', (col) => col.notNull()) // JSON array of wonder names
    .addColumn('ImportantBuildings', 'text', (col) => col.notNull()) // JSON array of wonder names
    .addColumn('GreatWorkCount', 'integer', (col) => col.notNull())
    .addColumn('CurrentProduction', 'text')
    .addColumn('ProductionTurnsLeft', 'integer', (col) => col.notNull())
    .execute();
  // Create indexes for CityInformations table
  await createMutableKnowledgeIndexes(db, 'CityInformations');
  await ensureTextColumns(db, 'CityInformations', ['UnhappinessSources', 'CapitalLink']);
  await ensureNullableIntegerColumns(db, 'CityInformations', ['FullBlockade', 'MajorOwnerID']);

  // Create PlayerInformation table (PublicKnowledge implementation)
  await createPublicKnowledgeTable(db, 'PlayerInformations')
    .addColumn('Civilization', 'text', (col) => col.notNull())
    .addColumn('Leader', 'text', (col) => col.notNull())
    .addColumn('TeamID', 'integer', (col) => col.notNull())
    .addColumn('IsHuman', 'integer', (col) => col.notNull())
    .addColumn('IsMajor', 'integer', (col) => col.notNull())
    .execute();
  // Create indexes for PlayerInformation table
  await ensureIntegerColumns(db, 'PlayerInformations', ['ReportFromEventID'], -1);
  await db.schema
    .createIndex('idx_playerinformations_key')
    .on('PlayerInformations')
    .columns(['Key'])
    .unique()
    .ifNotExists()
    .execute();

  // Create VictoryProgress table (MutableKnowledge implementation)
  await createMutableKnowledgeTable(db, 'VictoryProgress')
    .addColumn('DominationVictory', 'text', (col) => col.notNull()) // JSON or status string
    .addColumn('ScienceVictory', 'text', (col) => col.notNull()) // JSON or status string
    .addColumn('CulturalVictory', 'text', (col) => col.notNull()) // JSON or status string
    .addColumn('DiplomaticVictory', 'text', (col) => col.notNull()) // JSON or status string
    .execute();
  // Create indexes for VictoryProgress table
  await createMutableKnowledgeIndexes(db, 'VictoryProgress');

  // Create TacticalZones table (TimedKnowledge implementation)
  await createTimedKnowledgeTable(db, 'TacticalZones')
    .addColumn('PlayerID', 'integer', (col) => col.notNull())
    .addColumn('ZoneID', 'integer', (col) => col.notNull())
    .addColumn('Territory', 'text', (col) => col.notNull())
    .addColumn('Dominance', 'text', (col) => col.notNull())
    .addColumn('Domain', 'text', (col) => col.notNull())
    .addColumn('Posture', 'text', (col) => col.notNull())
    .addColumn('AreaID', 'integer', (col) => col.notNull())
    .addColumn('City', 'text')
    .addColumn('CenterX', 'integer', (col) => col.notNull())
    .addColumn('CenterY', 'integer', (col) => col.notNull())
    .addColumn('Plots', 'integer', (col) => col.notNull())
    .addColumn('Value', 'integer', (col) => col.notNull())
    .addColumn('FriendlyStrength', 'integer', (col) => col.notNull())
    .addColumn('EnemyStrength', 'integer', (col) => col.notNull())
    .addColumn('NeutralStrength', 'integer', (col) => col.notNull())
    .addColumn('Neighbors', 'text', (col) => col.notNull()) // JSON array
    .addColumn('Units', 'text', (col) => col.notNull()) // JSON object: Civ name -> Unit type -> Count
    .execute();
  // Create indexes for TacticalZones table
  await createTimedKnowledgeIndexes(db, 'TacticalZones', 'PlayerID');

  // Create MilitaryUnits table (TimedKnowledge implementation): a major's unit map at its turn end
  await createTimedKnowledgeTable(db, 'MilitaryUnits')
    .addColumn('PlayerID', 'integer', (col) => col.notNull())
    .addColumn('Units', 'text', (col) => col.notNull()) // JSON object: AI role -> Unit type -> data
    .execute();
  await createTimedKnowledgeIndexes(db, 'MilitaryUnits', 'PlayerID');

  // Create DiplomaticMessages table (TimedKnowledge implementation)
  // One conversation per ordered player pair: no thread table, no status column.
  // Player1ID = min(playerID), Player2ID = max(playerID); -1 (observer) sorts to Player1ID.
  // Transcript order is the append ID; Turn is metadata.
  await createTimedKnowledgeTable(db, 'DiplomaticMessages')
    .addColumn('Player1ID', 'integer', (col) => col.notNull())
    .addColumn('Player2ID', 'integer', (col) => col.notNull())
    .addColumn('Player1Role', 'text', (col) => col.notNull())
    .addColumn('Player2Role', 'text', (col) => col.notNull())
    .addColumn('SpeakerID', 'integer', (col) => col.notNull())
    .addColumn('MessageType', 'text', (col) => col.notNull())
    .addColumn('Content', 'text', (col) => col.notNull())
    .execute();
  // Create standard timed indexes for DiplomaticMessages table
  await createTimedKnowledgeIndexes(db, 'DiplomaticMessages');
  // Extra player-pair index for transcript reads (one conversation per pair, ordered by ID)
  await db.schema
    .createIndex('idx_diplomaticmessages_pair')
    .on('DiplomaticMessages')
    .columns(['Player1ID', 'Player2ID', 'ID'])
    .ifNotExists()
    .execute();

  await ensureCheckpointColumns(db);
  // Older saves need both Directives and CheckpointEventID before we can index their snapshots.
  await db.schema
    .createIndex('idx_playeroptions_directives')
    .ifNotExists()
    .on('PlayerOptions')
    .columns(['PlayerID', 'CheckpointEventID'])
    .where(sql.ref('Directives'), 'is not', null)
    .execute();
  await ensureCheckpointRecords(db);

  return db;
}

/** Add missing nullable integer columns to an existing table, leaving old rows null. */
async function ensureNullableIntegerColumns(
  db: Kysely<KnowledgeDatabase>, tableName: keyof KnowledgeDatabase, columns: string[]
): Promise<void> {
  const table = (await db.introspection.getTables()).find(entry => entry.name === tableName);
  for (const name of columns) {
    if (table && !table.columns.some(column => column.name === name)) {
      await db.schema.alterTable(tableName).addColumn(name, 'integer').execute();
    }
  }
}

/**
 * The linked rows that prove a section of an earlier checkpoint, by table: the section name and
 * the column naming its subject, or none for a world section. A transactional batch leaves rows
 * only when the whole section was written. Military reports are left out: their unit maps were
 * never stored, so no earlier report is complete.
 */
const provableSections: Array<[table: keyof KnowledgeDatabase, section: string, subject?: string]> = [
  ['PlayerSummaries', 'PlayerSummaries'],
  ['CityInformations', 'CityInformations'],
  ['VictoryProgress', 'VictoryProgress'],
  ['PlayerOptions', 'PlayerOptions', 'PlayerID'],
  ['PlayerOpinions', 'PlayerOpinions', 'Key'],
  ['StrategyChanges', 'PlayerStrategy', 'Key'],
  ['PersonaChanges', 'PlayerPersona', 'Key'],
];

/**
 * Create the checkpoint completion tables. On a database that predates them, recognize once the
 * sections earlier checkpoints provably recorded, and a completion record for each stored
 * `PlayerDoneTurn`. An earlier checkpoint is never steered, and an empty section, a unit map or a
 * section without linked rows is never inferred.
 */
async function ensureCheckpointRecords(db: Kysely<KnowledgeDatabase>): Promise<void> {
  const existing = new Set((await db.introspection.getTables()).map(table => table.name));
  await db.schema.createTable('TurnCheckpoints').ifNotExists()
    .addColumn('EventID', 'integer', (col) => col.primaryKey())
    .addColumn('Turn', 'integer', (col) => col.notNull())
    .addColumn('PlayerID', 'integer', (col) => col.notNull())
    .addColumn('Kind', 'text', (col) => col.notNull())
    .execute();
  await db.schema.createTable('CheckpointSections').ifNotExists()
    .addColumn('EventID', 'integer', (col) => col.notNull())
    .addColumn('Section', 'text', (col) => col.notNull())
    .addColumn('Subject', 'integer', (col) => col.notNull())
    .execute();
  await db.schema.createIndex('idx_checkpointsections_lookup').ifNotExists()
    .on('CheckpointSections').columns(['Section', 'Subject', 'EventID']).unique().execute();
  await db.schema.createIndex('idx_checkpointsections_event').ifNotExists()
    .on('CheckpointSections').column('EventID').execute();
  if (existing.has('TurnCheckpoints') || !existing.has('GameEvents')) return;

  await db.transaction().execute(async (trx) => {
    for (const [table, section, subject] of provableSections) {
      await sql`insert or ignore into CheckpointSections (EventID, Section, Subject)
        select distinct CheckpointEventID, ${section}, ${subject ? sql.ref(subject) : sql.lit(-1)}
        from ${sql.table(table)} where CheckpointEventID is not null`.execute(trx);
    }
    await sql`insert or ignore into TurnCheckpoints (EventID, Turn, PlayerID, Kind)
      select e.ID, e.Turn, coalesce(json_extract(e.Payload, '$.PlayerID'), -1),
        case
          when coalesce(json_extract(e.Payload, '$.PlayerID'), -1) between ${MaxMajorCivs} and 62 then 'other'
          when exists (select 1 from CheckpointSections s where s.EventID = e.ID)
            then case when json_extract(e.Payload, '$.PlayerID') = 63 then 'round' else 'major' end
          else 'failed'
        end
      from GameEvents e where e.Type = 'PlayerDoneTurn'`.execute(trx);
  });
}
