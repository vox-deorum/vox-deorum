/**
 * Turn checkpoints: the gameplay capture that reads the game when a civilization ends its turn,
 * and the step that records the snapshot it sends with that `PlayerDoneTurn` event.
 */

import { readFileSync } from 'node:fs';
import { eventCaptureName } from '../bridge/protocol.js';
import { MaxMajorCivs } from './schema/base.js';
import { createLogger } from '../utils/logger.js';
import { recordPlayerOpinions } from './getters/player-opinions.js';
import { recordPlayerStrategy } from './getters/player-strategy.js';
import { recordPlayerPersona } from './getters/player-persona.js';
import { recordMilitaryReport } from './getters/military-report.js';
import { recordPlayerSummaries } from './getters/player-summary.js';
import { recordCityInformations } from './getters/city-information.js';
import { recordPlayerOptions } from './getters/player-options.js';
import { recordVictoryProgress } from './getters/victory-progress.js';
import type { CheckpointAttribution } from './store.js';

const logger = createLogger('TurnCheckpoint');

export const turnCheckpointCaptureName = eventCaptureName('PlayerDoneTurn');

/** The barbarian slot, whose turn end closes the round. */
const roundEndPlayer = 63;

/** Assemble the gameplay capture from the same Lua bodies used by the live getters. */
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
        return {
          PlayerOpinions = readPlayerOpinions(playerID),
          PlayerStrategy = readPlayerStrategy(playerID),
          PlayerPersona = readPlayerPersona(playerID),
          MilitaryReport = readMilitaryReport(playerID)
        }
      end
      return nil
    end)
    return true
  `;
}

/** What the game sent with one `PlayerDoneTurn` event. */
export interface CheckpointCapture {
  snapshot?: unknown;
  snapshotError?: { code: string; message: string };
  /** Missing-capture reasons already warned about on the DLL connection that sent the event. */
  warned?: Set<string>;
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

/**
 * One section of a checkpoint. `parse` checks the containers the processor reads, without
 * repeating the gameplay schema, and returns undefined for a malformed section. A genuine empty
 * container, such as no cities, parses as empty. `record` runs the live getter's processor.
 */
interface Section {
  parse: (raw: unknown) => any;
  record: (parsed: any, playerID: number, checkpoint: CheckpointAttribution) => Promise<unknown>;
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
    record: (opinions, player, checkpoint) => recordPlayerOpinions(player, opinions, true, checkpoint),
  },
  PlayerStrategy: {
    parse: raw => {
      const strategies = asRecord(raw);
      return strategies && asList(strategies.EconomicStrategies) && asList(strategies.MilitaryStrategies) ? strategies : undefined;
    },
    record: (strategies, player, checkpoint) => recordPlayerStrategy(player, strategies, checkpoint),
  },
  PlayerPersona: {
    parse: raw => {
      const persona = asRecord(raw);
      const values = Object.values(persona ?? {});
      return values.length > 0 && values.every(value => typeof value === 'number') ? persona : undefined;
    },
    record: (persona, player, checkpoint) => recordPlayerPersona(player, persona, checkpoint),
  },
  // Units and zones; only the zones are saved.
  MilitaryReport: {
    parse: raw => {
      const report = asList(raw);
      const valid = report?.length === 2 && isTable(report[0]) && isTable(report[1]) && Object.values(report[1]).every(isTable);
      return valid ? report : undefined;
    },
    record: (report, player, checkpoint) => recordMilitaryReport(player, [report[0], report[1]], true, checkpoint),
  },
};

/** The sections of a round end, covering every living player. */
const roundSections: Record<string, Section> = {
  PlayerSummaries: {
    parse: raw => asRows(raw, 'Key'),
    record: (summaries, _player, checkpoint) => recordPlayerSummaries(summaries, true, checkpoint),
  },
  CityInformations: {
    parse: raw => asRows(raw, 'Key'),
    record: (cities, _player, checkpoint) => recordCityInformations(cities, checkpoint),
  },
  PlayerOptions: {
    parse: raw => asRows(raw, 'PlayerID'),
    record: (options, _player, checkpoint) => recordPlayerOptions(options, true, checkpoint),
  },
  // A list holding the one global entry.
  VictoryProgress: {
    parse: raw => {
      const progress = asList(raw);
      return progress?.length === 1 && asRecord(progress[0]) ? progress : undefined;
    },
    record: (progress, _player, checkpoint) => recordVictoryProgress(progress, true, checkpoint),
  },
};

/**
 * Record a `PlayerDoneTurn` checkpoint from the snapshot the game captured with it, under the
 * event's turn and ID. A city-state turn end records nothing. Without a usable snapshot nothing is
 * recorded and the reason is logged: a late live read would describe the wrong turn. Each section
 * is recorded on its own, so a malformed section or a failed write leaves the others.
 */
export async function recordTurnCheckpoint(
  checkpoint: CheckpointAttribution, playerID: number, capture?: CheckpointCapture
): Promise<void> {
  const sections = playerID === roundEndPlayer ? roundSections
    : playerID >= 0 && playerID < MaxMajorCivs ? majorSections : undefined;
  if (!sections) return;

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
    return;
  }

  const snapshot = asRecord(capture!.snapshot);
  if (!snapshot) {
    logger.warn(`Recording nothing for ${label}: the snapshot is not a table`);
    return;
  }
  for (const [name, { parse, record }] of Object.entries(sections)) {
    try {
      const parsed = parse(snapshot[name]);
      if (parsed === undefined) {
        logger.warn(`Skipped ${name} of ${label}: the section is missing or malformed`);
        continue;
      }
      await record(parsed, playerID, checkpoint);
    } catch (error) {
      logger.error(`Could not record ${name} of ${label}:`, error);
    }
  }
}
