/**
 * Turn checkpoints: the gameplay capture that reads the game when a civilization ends its turn,
 * and the step that records the snapshot it sends with that `PlayerDoneTurn` event.
 */

import { readFileSync } from 'node:fs';
import { eventCaptureName } from '../bridge/protocol.js';
import { MaxMajorCivs, worldSubject, type CheckpointKind } from './schema/base.js';
import { createLogger } from '../utils/logger.js';
import { knowledgeManager } from '../server.js';
import { recordPlayerOpinions } from './getters/player-opinions.js';
import { recordPlayerStrategy } from './getters/player-strategy.js';
import { recordPlayerPersona } from './getters/player-persona.js';
import { recordMilitaryReport } from './getters/military-report.js';
import { recordPlayerSummaries } from './getters/player-summary.js';
import { recordCityInformations } from './getters/city-information.js';
import { recordPlayerOptions } from './getters/player-options.js';
import { recordVictoryProgress } from './getters/victory-progress.js';
import { getPlayerInformations } from './getters/player-information.js';
import { freezeDirectives, type DirectiveUpdates } from './helpers/directives.js';
import type { DirectiveContext } from './schema/timed.js';
import type { CheckpointAttribution } from './store.js';

const logger = createLogger('TurnCheckpoint');

export const turnCheckpointCaptureName = eventCaptureName('PlayerDoneTurn');

/** The barbarian slot, whose turn end closes the round. */
const roundEndPlayer = 63;

/**
 * Assemble the gameplay capture from the same Lua bodies used by the live getters. A major whose
 * strategist mark is set at its turn end also records the whole world picture and its own
 * options ranked for it, so its decision reads one moment.
 */
export function turnCheckpointCaptureScript(): string {
  const readers = [
    ['PlayerOpinions', 'get-player-opinions.lua', 'firstPlayer'],
    ['PlayerStrategy', 'get-player-strategy.lua', 'playerId'],
    ['PlayerPersona', 'get-player-persona.lua', 'playerId'],
    ['MilitaryReport', 'get-military-report.lua', 'playerID'],
    ['PlayerSummaries', 'get-player-summary.lua', ''],
    ['CityInformations', 'get-city-information.lua', ''],
    ['PlayerOptions', 'get-player-options.lua', 'requestedPlayerID'],
    ['VictoryProgress', 'get-victory-progress.lua', ''],
  ].map(([section, file, args]) => `local function read${section}(${args})\n${readFileSync(`lua/${file}`, 'utf8')}\nend`);

  return `
    ${readers.join('\n')}
    Game.RegisterFunction("${turnCheckpointCaptureName}", function(eventType, payload)
      local playerID = payload.PlayerID
      if playerID == ${roundEndPlayer} then
        return {
          PlayerSummaries = readPlayerSummaries(),
          CityInformations = readCityInformations(),
          PlayerOptions = readPlayerOptions(),
          VictoryProgress = readVictoryProgress()
        }
      elseif playerID >= 0 and playerID < ${MaxMajorCivs} then
        local sections = {
          PlayerOpinions = readPlayerOpinions(playerID),
          PlayerStrategy = readPlayerStrategy(playerID),
          PlayerPersona = readPlayerPersona(playerID),
          MilitaryReport = readMilitaryReport(playerID)
        }
        local player = Players[playerID]
        if player ~= nil and player:IsVoxStrategist() then
          sections.Steered = true
          sections.PlayerSummaries = readPlayerSummaries()
          sections.CityInformations = readCityInformations()
          sections.VictoryProgress = readVictoryProgress()
          sections.PlayerOptions = readPlayerOptions(playerID)
        end
        return sections
      end
      return nil
    end)
    return true
  `;
}

/** What the game sent with one `PlayerDoneTurn` event, and what MCP knew when it arrived. */
export interface CheckpointCapture {
  snapshot?: unknown;
  snapshotError?: { code: string; message: string };
  /** Missing-capture reasons already warned about on the DLL connection that sent the event. */
  warned?: Set<string>;
  /** The timeline of the DLL connection the event arrived on. */
  timeline?: string;
  /** The instructions recorded on that connection when the event arrived, copied then. */
  directives?: DirectiveUpdates;
  /** Whether a late identity query still belongs to this capture's originating game connection. */
  isOriginCurrent?: () => boolean;
}

/** What recording one turn end established. */
export interface CheckpointOutcome {
  kind: CheckpointKind;
  /** Whether the game captured this major with its strategist mark set. */
  steered: boolean;
}

/** Whether a value is an empty Lua table, which can arrive as either {} or []. */
function isEmptyTable(value: unknown): boolean {
  return value !== null && typeof value === 'object' && Object.keys(value).length === 0;
}

/** A list section: an array, or an empty Lua table. Anything else is malformed. */
function asList(value: unknown): any[] | undefined {
  if (Array.isArray(value)) return value;
  return isEmptyTable(value) ? [] : undefined;
}

/** A keyed section: an object, or an empty Lua table. Anything else is malformed. */
function asRecord(value: unknown): Record<string, any> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, any>;
  return isEmptyTable(value) ? {} : undefined;
}

/**
 * A table keyed by game IDs, such as zones by zone ID. Lua sends one whose keys happen to be
 * exactly 1 to N as an array, so either form is a valid table.
 */
function isTable(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

/** A list of rows that each carry a numeric key field, such as cities by `Key`, or undefined when malformed. */
function asRows(value: unknown, keyField: string): Record<string, any>[] | undefined {
  const rows = asList(value);
  return rows?.every(row => typeof asRecord(row)?.[keyField] === 'number') ? rows : undefined;
}

/** What a section's processor needs beyond its own data. */
interface SectionContext {
  playerID: number;
  checkpoint: CheckpointAttribution;
  steered: boolean;
  directives?: DirectiveUpdates;
  isOriginCurrent?: () => boolean;
}

/**
 * One section of a checkpoint. `parse` checks the containers the processor reads, without
 * repeating the gameplay schema, and returns undefined for a malformed section. A genuine empty
 * container, such as no cities, parses as empty. `record` runs the live getter's processor and
 * returns the subjects it recorded, or throws when a write fails.
 */
interface Section {
  parse: (raw: unknown) => any;
  record: (parsed: any, context: SectionContext) => Promise<number[]>;
}

/** The sections of a civilization's turn end, each recorded for the finishing player. */
const majorSections: Record<string, Section> = {
  // Other players map to their pair of opinion lists, and the player itself to its evaluation list.
  PlayerOpinions: {
    parse: raw => {
      const opinions = asRecord(raw);
      const valid = opinions && Object.values(opinions).every(lists => asList(lists)?.every(list => asList(list) !== undefined));
      return valid ? opinions : undefined;
    },
    record: async (opinions, { playerID, checkpoint }) => {
      await recordPlayerOpinions(playerID, opinions, true, checkpoint);
      return [playerID];
    },
  },
  PlayerStrategy: {
    parse: raw => {
      const strategies = asRecord(raw);
      return strategies && asList(strategies.EconomicStrategies) && asList(strategies.MilitaryStrategies) ? strategies : undefined;
    },
    record: async (strategies, { playerID, checkpoint }) => {
      await recordPlayerStrategy(playerID, strategies, checkpoint);
      return [playerID];
    },
  },
  PlayerPersona: {
    parse: raw => {
      const persona = asRecord(raw);
      const values = Object.values(persona ?? {});
      return values.length > 0 && values.every(value => typeof value === 'number') ? persona : undefined;
    },
    record: async (persona, { playerID, checkpoint }) => {
      await recordPlayerPersona(playerID, persona, checkpoint);
      return [playerID];
    },
  },
  // Units and zones, recorded together: the report counts only when both were written.
  MilitaryReport: {
    parse: raw => {
      const report = asList(raw);
      const valid = report?.length === 2 && isTable(report[0]) && Object.values(report[0]).every(isTable)
        && isTable(report[1]) && Object.values(report[1]).every(zone => isTable(zone)
          && (zone.Neighbors === undefined || asList(zone.Neighbors) !== undefined)
          && isTable(zone.Units) && Object.values(zone.Units).every(isTable));
      return valid ? report : undefined;
    },
    record: async (report, { playerID, checkpoint }) => {
      await recordMilitaryReport(playerID, [report[0], report[1]], true, checkpoint);
      return [playerID];
    },
  },
};

/** The world sections shared by a round end and a steered turn end, each about every player. */
const worldSections: Record<string, Section> = {
  PlayerSummaries: {
    parse: raw => asRows(raw, 'Key'),
    record: async (summaries, { checkpoint, isOriginCurrent }) => {
      await refreshIdentitiesFor(summaries.map((summary: { Key: number }) => summary.Key), checkpoint.eventId, isOriginCurrent);
      await recordPlayerSummaries(summaries, true, checkpoint);
      return [worldSubject];
    },
  },
  CityInformations: {
    parse: raw => asRows(raw, 'Key'),
    record: async (cities, { checkpoint }) => {
      await recordCityInformations(cities, checkpoint);
      return [worldSubject];
    },
  },
  // A list holding the one global entry.
  VictoryProgress: {
    parse: raw => {
      const progress = asList(raw);
      return progress?.length === 1 && asRecord(progress[0]) ? progress : undefined;
    },
    record: async (progress, { checkpoint }) => {
      await recordVictoryProgress(progress, true, checkpoint);
      return [worldSubject];
    },
  },
};

/**
 * Options of every living major at a round end, or of the steered major alone, ranked for it,
 * with the choices the game holds for it. Each row freezes its player's instructions.
 */
const optionsSection: Section = {
  parse: raw => {
    const rows = asRows(raw, 'PlayerID');
    const lists = ['EconomicStrategies', 'MilitaryStrategies', 'Technologies', 'Policies', 'PolicyBranches', 'FirstTenets'];
    return rows?.every(row => lists.every(field => asList(row[field]) !== undefined)
      && (row.Waiting === undefined || asList(row.Waiting) !== undefined)) ? rows : undefined;
  },
  record: async (rows: Record<string, any>[], { playerID, checkpoint, steered, directives }) => {
    const own = steered ? rows.filter(row => row.PlayerID === playerID) : rows;
    const db = knowledgeManager.getStore().getDatabase();
    const frozen = new Map<number, DirectiveContext | null>();
    for (const row of own) frozen.set(row.PlayerID, await freezeDirectives(db, row.PlayerID, checkpoint.eventId, directives));
    await recordPlayerOptions(own, true, checkpoint, { waiting: steered, directives: frozen });
    return own.map(row => row.PlayerID as number);
  },
};

const roundSections: Record<string, Section> = { ...worldSections, PlayerOptions: optionsSection };
const steeredSections: Record<string, Section> = { ...majorSections, ...worldSections, PlayerOptions: optionsSection };

/** Players each store has already refreshed identities for, so a missing one is asked about once. */
const identityRefreshes = new WeakMap<object, Set<number>>();

/**
 * Refresh public identities when a summary names a player MCP has no identity for, such as one
 * that appeared mid-game. Await discovery before publishing the checkpoint, and ask the game
 * at most once for each missing player in a store. Newly discovered identities are visible
 * only from this checkpoint onward.
 */
async function refreshIdentitiesFor(keys: number[], eventId: number, isOriginCurrent?: () => boolean): Promise<void> {
  const store = knowledgeManager.getStore();
  const db = store.getDatabase();
  const known = new Map((await db.selectFrom('PlayerInformations').select(['Key', 'ReportFromEventID']).execute())
    .map(row => [row.Key, row.ReportFromEventID]));
  let asked = identityRefreshes.get(store);
  if (!asked) identityRefreshes.set(store, asked = new Set());
  const missing = keys.filter(key => !known.has(key) && !asked.has(key));
  if (missing.length > 0 && (isOriginCurrent?.() ?? true)) {
    for (const key of missing) asked.add(key);
    logger.info(`A checkpoint names players without a recorded identity (${missing.join(', ')}); refreshing identities`);
    const players = await getPlayerInformations(false);
    if (isOriginCurrent && !isOriginCurrent()) {
      // The game changed during discovery; do not store a response from the next game.
      for (const key of missing) asked.delete(key);
      throw new Error('Game connection changed during identity discovery');
    }
    for (const player of players) {
      if (missing.includes(player.Key)) {
        await store.storePublicKnowledge('PlayerInformations', player.Key, { ...player, ReportFromEventID: eventId });
      }
    }
  }
  // An identity may already have been read by initialization or another live tool.
  const pending = keys.filter(key => {
    const from = known.get(key);
    return from === null || (from !== undefined && from > eventId);
  });
  if (pending.length > 0) await store.runWriteTransaction(trx =>
    trx.updateTable('PlayerInformations').set({ ReportFromEventID: eventId })
      .where('Key', 'in', pending)
      .where(eb => eb.or([eb('ReportFromEventID', 'is', null), eb('ReportFromEventID', '>', eventId)]))
      .execute());
}

/**
 * Record a `PlayerDoneTurn` checkpoint from the snapshot the game captured with it, under the
 * event's turn and ID, then publish its completion record with the sections that succeeded. A
 * city-state turn end records nothing. Without a usable snapshot nothing is recorded and the
 * reason is logged: a late live read would describe the wrong turn. Each section is recorded on
 * its own, so a malformed section or a failed write leaves the others.
 */
export async function recordTurnCheckpoint(
  checkpoint: CheckpointAttribution, playerID: number, capture?: CheckpointCapture
): Promise<CheckpointOutcome> {
  const major = playerID >= 0 && playerID < MaxMajorCivs;
  const outcome = await recordSections(checkpoint, playerID, major, capture);
  try {
    await knowledgeManager.getStore().recordCheckpointCompletion(checkpoint, playerID, outcome.kind, outcome.sections);
  } catch (error) {
    logger.error(`Could not record the completion of checkpoint ${checkpoint.eventId}:`, error);
  }
  return { kind: outcome.kind, steered: outcome.kind === 'steered' };
}

/** Record each section of a checkpoint, returning its kind and the sections that succeeded. */
async function recordSections(
  checkpoint: CheckpointAttribution, playerID: number, major: boolean, capture?: CheckpointCapture
): Promise<{ kind: CheckpointKind; sections: Array<[string, number]> }> {
  if (playerID !== roundEndPlayer && !major) return { kind: 'other', sections: [] };

  const label = `checkpoint ${checkpoint.eventId} (turn ${checkpoint.turn}, player ${playerID})`;
  const reason = capture?.snapshotError?.code
    ?? (capture?.snapshot === undefined || capture.snapshot === null ? 'MISSING_SNAPSHOT' : undefined);
  if (reason) {
    // Warn once per reason on each DLL connection; repeats carry the same details at debug level.
    const message = `Recording nothing for ${label}: ${reason}${capture?.snapshotError?.message ? ` (${capture.snapshotError.message})` : ''}`;
    if (capture?.warned?.has(reason)) {
      logger.debug(message);
    } else {
      capture?.warned?.add(reason);
      logger.warn(message);
    }
    return { kind: 'failed', sections: [] };
  }

  const snapshot = asRecord(capture!.snapshot);
  if (!snapshot) {
    logger.warn(`Recording nothing for ${label}: the snapshot is not a table`);
    return { kind: 'failed', sections: [] };
  }
  const steered = major && snapshot.Steered === true;
  const kind: CheckpointKind = !major ? 'round' : steered ? 'steered' : 'major';
  const sections = !major ? roundSections : steered ? steeredSections : majorSections;
  const context: SectionContext = { playerID, checkpoint, steered, directives: capture?.directives, isOriginCurrent: capture?.isOriginCurrent };
  const recorded: Array<[string, number]> = [];
  for (const [name, { parse, record }] of Object.entries(sections)) {
    try {
      const parsed = parse(snapshot[name]);
      if (parsed === undefined) {
        logger.warn(`Skipped ${name} of ${label}: the section is missing or malformed`);
        continue;
      }
      for (const subject of await record(parsed, context)) recorded.push([name, subject]);
    } catch (error) {
      logger.error(`Could not record ${name} of ${label}:`, error);
    }
  }
  return { kind, sections: recorded };
}
