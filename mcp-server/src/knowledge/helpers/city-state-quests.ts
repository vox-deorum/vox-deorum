/**
 * Read city-state quest entries stored in PlayerSummaries.Quests.
 *
 * A city-state's Quests value holds `{ Player<N>: CityStateQuest[] }`, one list per viewing
 * major. Rows recorded before the entries existed hold tooltip text per seat; that text has no
 * reliable owner, so readers here treat it as unknown instead of exposing or parsing it.
 */

import type { CityStateQuest } from '../schema/timed.js';

const targetKinds = new Set(['Resource', 'Building', 'Unit', 'Player', 'City', 'SpyMission', 'Religion']);

/**
 * Target kind each targeted quest type carries, as get-player-summary.lua resolves it.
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

/** True for a plain JSON object (not an array or null). */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Check a stored Target: absent, or a known kind matching its quest type with an optional name. */
function isQuestTarget(type: string, target: unknown): boolean {
  if (target === undefined) return true;
  if (!isObject(target) || typeof target.Kind !== 'string' || !targetKinds.has(target.Kind)) return false;
  if (questTargetKinds[type] !== target.Kind) return false;
  return target.Name === undefined || typeof target.Name === 'string';
}

/** Check one stored entry has the fields consumers rely on, with the right types. */
function isQuestRecord(value: unknown): value is CityStateQuest {
  if (!isObject(value)) return false;
  if (typeof value.Type !== 'string' || typeof value.Text !== 'string') return false;
  if (value.EndTurn !== undefined && !Number.isSafeInteger(value.EndTurn)) return false;
  if (value.Rewards !== undefined &&
      !(Array.isArray(value.Rewards) && value.Rewards.every(reward => typeof reward === 'string'))) return false;
  return isQuestTarget(value.Type, value.Target);
}

/**
 * Turn empty seats from the game into empty lists, in place.
 *
 * The DLL serializes an empty Lua table as `{}`, so a viewer with no quests arrives as an
 * empty object. Absent seats stay absent.
 */
export function normalizeQuestSeats(quests: unknown): void {
  if (!isObject(quests)) return;
  for (const [key, seat] of Object.entries(quests)) {
    if (/^Player\d+$/.test(key) && isObject(seat) && Object.keys(seat).length === 0)
      quests[key] = [];
  }
}

/**
 * Return one viewer's quest entries from a stored Quests value.
 *
 * Returns undefined when the seat is unknown: the seat is missing, holds legacy tooltip text,
 * or any entry in it is malformed. An empty array means the game confirmed this viewer has
 * no quests from the city-state.
 */
export function readViewerQuests(quests: unknown, viewerId: number): CityStateQuest[] | undefined {
  if (!Number.isSafeInteger(viewerId) || viewerId < 0 || !isObject(quests)) return undefined;
  const seat = quests[`Player${viewerId}`];
  if (!Array.isArray(seat) || !seat.every(isQuestRecord)) return undefined;
  return seat;
}
