/**
 * Read city-state quest records stored in PlayerSummaries.Quests.
 *
 * Current rows hold `{ Version: 1, Player<N>: CityStateQuest[] }`, one list per viewing major.
 * Older rows hold tooltip text per seat and carry no version; that text has no reliable owner,
 * so readers here treat it as unknown instead of exposing or parsing it.
 */

import type { CityStateQuest } from '../schema/timed.js';

/** Version marker written by get-player-summary.lua for structured quest records. */
export const questRecordVersion = 1;

const questScopes = new Set(['Global', 'Personal', 'Event']);
const targetKinds = new Set(['Resource', 'Building', 'Unit', 'Player', 'City', 'SpyMission', 'Religion']);

/**
 * Target kind each targeted quest type carries, as get-city-state-quests.lua resolves it.
 * Other known quest types carry no target. Consumers rely on this, for example the
 * newspaper names a wonder only when the target really is a building.
 */
const questTargetKinds: Record<string, string> = Object.fromEntries(Object.entries({
  Building: ['CONSTRUCT_WONDER', 'CONSTRUCT_NATIONAL_WONDER', 'BUILD_X_BUILDINGS'],
  Resource: ['CONNECT_RESOURCE'],
  Unit: ['GREAT_PERSON', 'GIFT_SPECIFIC_UNIT'],
  Player: ['KILL_CITY_STATE', 'FIND_CITY_STATE', 'SPY_ON_MAJOR', 'COUP', 'FIND_PLAYER', 'GIVE_GOLD',
    'PLEDGE_TO_PROTECT', 'BULLY_CITY_STATE', 'DENOUNCE_MAJOR', 'WAR'],
  City: ['FIND_CITY', 'LIBERATION', 'ACQUIRE_CITY'],
  Religion: ['SPREAD_RELIGION'],
  SpyMission: ['SPY_MISSION'],
}).flatMap(([kind, suffixes]) => suffixes.map(suffix => [`MINOR_CIV_QUEST_${suffix}`, kind])));

/** Known quest types without a target. */
const untargetedQuestTypes = new Set([
  'ROUTE', 'KILL_CAMP', 'FIND_NATURAL_WONDER', 'INVEST', 'TRADE_ROUTE', 'INFLUENCE', 'ARCHAEOLOGY',
  'CIRCUMNAVIGATION', 'HORDE', 'REBELLION', 'EXPLORE_AREA', 'CONTEST_CULTURE', 'CONTEST_FAITH',
  'CONTEST_TECHS', 'CONTEST_TOURISM', 'CONTEST_ARTSY_UNITS', 'CONTEST_SCIENCEY_UNITS',
].map(suffix => `MINOR_CIV_QUEST_${suffix}`));

/** Progress fields and the type each one holds. */
const progressFields: Record<string, 'number' | 'boolean'> = {
  Score: 'number', LeaderScore: 'number', Percent: 'number', Remaining: 'number', IsLeader: 'boolean',
};

/** True for a plain JSON object (not an array or null). */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when the value is absent or a finite number. */
function optionalNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

/** Check a stored Target: a known kind, the kind its quest type uses, an optional ID and name. */
function isQuestTarget(type: string, target: unknown): boolean {
  if (target === undefined) return !(type in questTargetKinds);
  if (untargetedQuestTypes.has(type)) return false;
  if (!isObject(target) || typeof target.Kind !== 'string' || !targetKinds.has(target.Kind)) return false;
  if (type in questTargetKinds && questTargetKinds[type] !== target.Kind) return false;
  return optionalNumber(target.ID) && (target.Name === undefined || typeof target.Name === 'string');
}

/** Check stored Progress holds only known fields with their expected types. */
function isQuestProgress(progress: unknown): boolean {
  if (progress === undefined) return true;
  if (!isObject(progress)) return false;
  return Object.entries(progress).every(([key, value]) => {
    const expected = progressFields[key];
    if (expected === 'number') return typeof value === 'number' && Number.isFinite(value);
    return expected === 'boolean' && typeof value === 'boolean';
  });
}

/** Check one stored record has the fields consumers rely on, with the right types. */
function isQuestRecord(value: unknown): value is CityStateQuest {
  if (!isObject(value)) return false;
  if (typeof value.Type !== 'string' || typeof value.Description !== 'string' || typeof value.Text !== 'string')
    return false;
  if (typeof value.Scope !== 'string' || !questScopes.has(value.Scope)) return false;
  if (!optionalNumber(value.TurnsRemaining) || !optionalNumber(value.EndTurn) || !optionalNumber(value.MinimumXP))
    return false;
  if ((value.TurnsRemaining === undefined) !== (value.EndTurn === undefined)) return false;
  if (value.EndTurn !== undefined && !Number.isSafeInteger(value.EndTurn)) return false;
  if (value.Rewards !== undefined &&
      !(Array.isArray(value.Rewards) && value.Rewards.every(reward => typeof reward === 'string'))) return false;
  return isQuestTarget(value.Type, value.Target) && isQuestProgress(value.Progress);
}

/**
 * Turn empty seats from the game into empty lists, in place.
 *
 * The DLL serializes an empty Lua table as `{}`, so a viewer with no quests arrives as an
 * empty object. Only versioned maps are touched, and absent seats stay absent.
 */
export function normalizeQuestSeats(quests: unknown): void {
  if (!isObject(quests) || quests.Version !== questRecordVersion) return;
  for (const [key, seat] of Object.entries(quests)) {
    if (/^Player\d+$/.test(key) && isObject(seat) && Object.keys(seat).length === 0)
      quests[key] = [];
  }
}

/**
 * Return one viewer's quest records from a stored Quests value.
 *
 * Returns undefined when the seat is unknown: the map is unversioned (older recordings),
 * the seat is missing, or any record in it is malformed. An empty array means the game
 * confirmed this viewer has no quests from the city-state.
 */
export function readViewerQuests(quests: unknown, viewerId: number): CityStateQuest[] | undefined {
  if (!Number.isSafeInteger(viewerId) || viewerId < 0) return undefined;
  if (!isObject(quests) || quests.Version !== questRecordVersion) return undefined;
  const seat = quests[`Player${viewerId}`];
  if (!Array.isArray(seat) || !seat.every(isQuestRecord)) return undefined;
  return seat;
}
