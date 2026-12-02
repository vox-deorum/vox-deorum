import type { Kysely } from 'kysely';
import { readSnapshotsAtCutoff } from '../../knowledge/history.js';
import { MaxMajorCivs, type KnowledgeDatabase } from '../../knowledge/schema/base.js';
import { canReadForeignPaper } from './access.js';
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
    const [summaries, cityHistory, cityLifecycle] = await Promise.all([
      readSnapshotsAtCutoff(db, 'PlayerSummaries', turn),
      readCityJoinHistory(db, turn, turn, readerId),
      readNewspaperCityLifecycle(db, turn),
    ]);
    const reader = summaries.find(row => row.Key === readerId);
    context = { receiverPlayerID: readerId, players, summaries, cityHistory, cityLifecycle, espionage: {
      turn, receiverRoster: visibility(reader, readerId) === 2 ? reader : undefined, rosters: new Map(),
    } };
  }

  return majors.flatMap(({ Key: PlayerID, Civilization: Name }) => {
    const Own = !observer && PlayerID === readerId;
    const readable = living.has(PlayerID) && (observer || (context && canReadForeignPaper(PlayerID, Name, context)));
    return Own || readable ? [{ PlayerID, Name, Own }] : [];
  }).sort((a, b) => Number(b.Own) - Number(a.Own) || a.PlayerID - b.PlayerID);
}
