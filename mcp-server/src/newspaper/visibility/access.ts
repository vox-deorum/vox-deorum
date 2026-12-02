import type { Selectable } from 'kysely';
import type { PlayerSummary } from '../../knowledge/schema/timed.js';
import { dealTermsDiplomatPoints } from '../../knowledge/helpers/report-projection.js';
import { isMasterOf, parseRelationship } from '../../diplomacy/relationships.js';
import {
  newspaperAccessLevels, newspaperAccessSources, type NewspaperAccess, type NewspaperSourceReference
} from '../contracts/evidence.js';
import { diplomatAtCapital, ownSpyAtCity } from './espionage.js';
import { cityOwner, knowsPlayer, visibility, type NewspaperCityObservation } from '../evidence/recorded-city.js';
import type { NewspaperCityProjectionContext } from '../evidence/projection.js';

/** Diplomat network points behind the access grade, matching the Vox Populi diplomat bonuses. */
export const newspaperAccessThresholds = {
  /** Points at a capital that give exact national detail (the policy and technology view opens at 200). */
  diplomatExact: 200,
  /** Points at either signer's capital that give exact foreign deal terms (the host's deals open at 800). */
  dealTermsExact: dealTermsDiplomatPoints
} as const;

/** A grade together with the roster and city rows that support it. */
export type Grade = NewspaperAccess & { sources?: NewspaperSourceReference[] };

const party: Grade = { level: 'exact', source: 'party' };

/** Order grades by level first, then by the preferred source within that level. */
function rank(grade: NewspaperAccess): number {
  return newspaperAccessLevels.indexOf(grade.level) * newspaperAccessSources.length + newspaperAccessSources.indexOf(grade.source);
}

/** Pick the best grade from those that apply. */
export function bestGrade(grades: readonly (Grade | undefined)[]): Grade | undefined {
  let best: Grade | undefined;
  for (const grade of grades) if (grade && (!best || rank(grade) < rank(best))) best = grade;
  return best;
}

/** Publish a grade without its supporting citations. */
export function publicGrade({ sources: _sources, ...access }: Grade): NewspaperAccess {
  return access;
}

/** Find the receiver's team, which counts as a party to its own news. */
function receiverTeam(context: NewspaperCityProjectionContext): number | undefined {
  return context.players.find(player => player.Key === context.receiverPlayerID)?.TeamID;
}

/** Check whether a player is the receiver or on the receiver's team. */
function isParty(id: unknown, context: NewspaperCityProjectionContext): boolean {
  const team = receiverTeam(context);
  return id === context.receiverPlayerID ||
    (team !== undefined && context.players.some(player => player.Key === id && player.TeamID === team));
}

/** Read the receiver's own national summary, which is private to the receiver at full access. */
function ownSummary(context: NewspaperCityProjectionContext): Partial<Selectable<PlayerSummary>> | undefined {
  const row = context.summaries.find(summary => summary.Key === context.receiverPlayerID);
  return visibility(row, context.receiverPlayerID) === 2 ? row as Partial<Selectable<PlayerSummary>> : undefined;
}

/** Open a foreign paper to its master or a reader with enough diplomat points at its capital. */
export function canReadForeignPaper(host: number, civilization: string, context: NewspaperCityProjectionContext): boolean {
  if (isMasterOf(ownSummary(context)?.Relationships?.[civilization])) return true;
  const diplomat = diplomatAtCapital(context.receiverPlayerID, host, context);
  return diplomat?.present === true && diplomat.points >= newspaperAccessThresholds.dealTermsExact;
}

/**
 * Check whether the receiver holds an embassy in a major's capital. The receiver's summary lists the standing
 * deals with each major, and an embassy the other side granted stays there as a permanent item.
 */
function hasEmbassy(civilization: string | undefined, context: NewspaperCityProjectionContext): boolean {
  const deals = civilization === undefined ? undefined : ownSummary(context)?.DiplomaticDeals?.[civilization];
  return Array.isArray(deals) && deals.some(deal => Array.isArray(deal?.TheyGive) && deal.TheyGive.includes('Embassy'));
}

/** Grade a civilization the receiver had met; unmet civilizations get no grade. Events use the earlier roster. */
export function playerGrade(id: unknown, context: NewspaperCityProjectionContext, earlier = false): Grade | undefined {
  if (typeof id !== 'number' || !knowsPlayer(id, context)) return undefined;
  if (isParty(id, context)) return party;
  const info = context.players.find(player => player.Key === id);
  // The city-state screen shows a met city-state's standing and quests to everyone, so it reads as public.
  if (info?.IsMajor === 0 && id !== 63) return { level: 'exact', source: 'public' };
  const grades: Grade[] = [{ level: 'rumor', source: 'met' }];
  const diplomat = diplomatAtCapital(context.receiverPlayerID, id, context, earlier);
  if (diplomat?.present) grades.push({
    level: diplomat.points >= newspaperAccessThresholds.diplomatExact ? 'exact' : 'coarse',
    source: 'diplomat', points: diplomat.points, sources: diplomat.sources
  });
  // The receiver's summary lists its own agreements with each met major.
  const entries = info?.IsMajor === 1 ? ownSummary(context)?.Relationships?.[info.Civilization] : undefined;
  if (Array.isArray(entries)) {
    const facts = parseRelationship(entries);
    if (facts.defensivePact) grades.push({ level: 'coarse', source: 'defensivePact' });
    if (entries.includes('Research Agreement')) grades.push({ level: 'coarse', source: 'researchAgreement' });
    if (facts.friendship) grades.push({ level: 'coarse', source: 'friendship' });
  }
  if (info?.IsMajor === 1 && hasEmbassy(info.Civilization, context)) grades.push({ level: 'coarse', source: 'embassy' });
  return bestGrade(grades);
}

/** Grade a team by its best member, only when the receiver had met every member. */
export function teamGrade(id: unknown, context: NewspaperCityProjectionContext, earlier = false): Grade | undefined {
  const members = context.players.filter(player => player.TeamID === id);
  const grades = members.map(player => playerGrade(player.Key, context, earlier));
  return members.length && grades.every(Boolean) ? bestGrade(grades) : undefined;
}

/** Check whether the city is the destination of one of the receiver's recorded trade routes. */
function tradeDestination(city: NewspaperCityObservation, context: NewspaperCityProjectionContext): boolean {
  const routes = ownSummary(context)?.OutgoingTradeRoutes;
  if (!routes || typeof routes !== 'object') return false;
  let label: string | undefined = city.Owner;
  if (city.Owner === 'City-States') {
    const owner = cityOwner(city, context);
    const info = owner && context.players.find(player => player.Key === owner.id);
    label = info ? `City-State ${info.Civilization}` : undefined;
  }
  return label !== undefined && Object.keys(routes).some(key => key.endsWith(` => ${city.Name} (${label})`));
}

/**
 * Grade a city snapshot, or an event's location. An event location may have no readable city row, and its
 * recorded event access of 2 means current sight for a receiver who is not a party.
 */
export function cityGrade(city: NewspaperCityObservation | undefined, context: NewspaperCityProjectionContext,
  eventLevel?: number): Grade {
  const team = receiverTeam(context);
  if (city && context.players.some(player => player.TeamID === team && player.IsMajor === 1 && player.Civilization === city.Owner))
    return party;
  const level = visibility(city, context.receiverPlayerID);
  const grades: Grade[] = [level === 1 || level === 2 ? { level: 'coarse', source: 'revealed' } : { level: 'rumor', source: 'unrevealed' }];
  if (eventLevel === 2) grades.push({ level: 'exact', source: 'sight' });
  if (city && level !== undefined && level > 0) {
    const spy = ownSpyAtCity(city, context);
    // A foreign city recorded at full access means our spy has established surveillance there.
    if (spy?.present) grades.push({ level: 'exact', source: 'spy', points: spy.points, sources: spy.sources });
    else if (level === 2) grades.push({ level: 'exact', source: 'spy' });
    if (tradeDestination(city, context)) grades.push({ level: 'coarse', source: 'tradeRoute' });
  }
  return bestGrade(grades)!;
}

/**
 * Grade foreign deal terms: exact for a party or with enough diplomat points at either signer's capital,
 * coarse with any diplomat or an embassy there, and otherwise rumor. Uses the roster from before the deal turn.
 */
export function dealTermsGrade(parties: readonly number[], context: NewspaperCityProjectionContext): Grade {
  if (parties.some(id => isParty(id, context))) return party;
  const diplomats = parties.flatMap(id => {
    const diplomat = diplomatAtCapital(context.receiverPlayerID, id, context, true);
    return diplomat?.present ? [diplomat] : [];
  });
  if (!diplomats.length) {
    const embassy = parties.some(id => hasEmbassy(context.players.find(player => player.Key === id)?.Civilization, context));
    return embassy ? { level: 'coarse', source: 'embassy' } : { level: 'rumor', source: 'met' };
  }
  const best = diplomats.reduce((a, b) => b.points > a.points ? b : a);
  return {
    level: best.points >= newspaperAccessThresholds.dealTermsExact ? 'exact' : 'coarse',
    source: 'diplomat', points: best.points, sources: best.sources
  };
}
