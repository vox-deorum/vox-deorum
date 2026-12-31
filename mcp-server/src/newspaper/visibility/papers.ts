import type { Kysely } from 'kysely';
import { readSnapshotsAtCutoff } from '../../knowledge/history.js';
import { MaxMajorCivs, type KnowledgeDatabase } from '../../knowledge/schema/base.js';
import { canReadForeignPaper, newspaperAccessThresholds } from './access.js';
import { hasDiplomatPoints } from './espionage.js';
import type { NewspaperCityProjectionContext } from '../evidence/projection.js';
import { readCityJoinHistory, readNewspaperCityLifecycle } from '../evidence/queries.js';
import { visibility } from '../evidence/recorded-city.js';

/** Offer a paper only to its owner, a pure observer, or a reader with current access. */
export async function readNewspaperPapers(
  db: Kysely<KnowledgeDatabase>, turn: number, living: ReadonlySet<number>, readerId: number, observer: boolean,
) {
  const players = await db.selectFrom('PlayerInformations').selectAll().orderBy('Key').execute();
  const majors = players.filter(player => player.IsMajor === 1 && player.Key >= 0 && player.Key < MaxMajorCivs);
  let context: NewspaperCityProjectionContext | undefined;
  if (!observer && living.has(readerId) && majors.some(player => player.Key === readerId)) {
    // The reader's own dated summary suffices for vassals. Only a possible diplomat
    // needs other civilizations' contact records and the history of their capitals.
    const reader = await db.selectFrom('PlayerSummaries').selectAll()
      .where('Key', '=', readerId).where('Turn', '<=', turn)
      .orderBy('Turn', 'desc').orderBy('ID', 'desc').limit(1).executeTakeFirst();
    if (reader && visibility(reader, readerId) === 2 && hasDiplomatPoints(reader, newspaperAccessThresholds.dealTermsExact)) {
      const [summaries, cityHistory, cityLifecycle] = await Promise.all([
        readSnapshotsAtCutoff(db, 'PlayerSummaries', turn),
        readCityJoinHistory(db, turn, turn, readerId),
        readNewspaperCityLifecycle(db, turn),
      ]);
      // Take contact and placement from the same snapshot if a turn was recorded during the lookup.
      const current = summaries.find(row => row.Key === readerId);
      context = { receiverPlayerID: readerId, players, summaries, cityHistory, cityLifecycle, espionage: {
        turn, receiverRoster: visibility(current, readerId) === 2 ? current : undefined, rosters: new Map(),
      } };
    } else if (reader) {
      context = { receiverPlayerID: readerId, players, summaries: [reader] };
    }
  }

  return majors.flatMap(({ Key: PlayerID, Civilization: Name }) => {
    const Own = !observer && PlayerID === readerId;
    const readable = living.has(PlayerID) && (observer || (context && canReadForeignPaper(PlayerID, Name, context)));
    return Own || readable ? [{ PlayerID, Name, Own }] : [];
  }).sort((a, b) => Number(b.Own) - Number(a.Own) || a.PlayerID - b.PlayerID);
}
