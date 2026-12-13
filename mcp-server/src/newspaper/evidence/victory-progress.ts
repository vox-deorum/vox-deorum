import { sql, type Kysely, type Selectable } from 'kysely';
import type { KnowledgeDatabase } from '../../knowledge/schema/base.js';
import type { PlayerInformation } from '../../knowledge/schema/public.js';
import type { NewspaperVictoryProgressObservation } from '../contracts/evidence.js';
import { isRecord, source } from './recorded-city.js';

interface ProgressRow {
  ID: number;
  Turn: number;
  CreatedAt: number;
  DominationVictory?: unknown;
  ScienceVictory?: unknown;
  CulturalVictory?: unknown;
  DiplomaticVictory?: unknown;
}

/** Return the recorded VictoryProgress column names, or an empty set when the table is absent. */
export async function victoryProgressColumns(db: Kysely<KnowledgeDatabase>): Promise<Set<string>> {
  const columns = await sql<{ name: string }>`select name from pragma_table_info('VictoryProgress')`.execute(db);
  return new Set(columns.rows.map(row => row.name));
}

/** Select the final global insertion on each observed turn inside the evidence window. */
export function finalRowPerTurn(previousCheckTurn: number, cutoffTurn: number) {
  return sql<number>`(select max(ID) from VictoryProgress
    where "Key" = 0 and Turn > ${previousCheckTurn} and Turn <= ${cutoffTurn} group by Turn)`;
}

/** Read the last global row before the window and the final insertion on each observed turn. */
export async function readVictoryProgressRows(
  db: Kysely<KnowledgeDatabase>, previousCheckTurn: number, cutoffTurn: number
): Promise<ProgressRow[]> {
  // Older read-only recordings can lack the table or some of its current track columns.
  const available = await victoryProgressColumns(db);
  if (!['ID', 'Key', 'Turn', 'CreatedAt'].every(name => available.has(name))) return [];
  const tracks = (['DominationVictory', 'ScienceVictory', 'CulturalVictory', 'DiplomaticVictory'] as const)
    .filter(name => available.has(name));
  if (!tracks.length) return [];
  const rows = db.selectFrom('VictoryProgress').select(['ID', 'Turn', 'CreatedAt', ...tracks])
    .where('Key', '=', 0);
  const finalRows = finalRowPerTurn(previousCheckTurn, cutoffTurn);
  const [baseline, window] = await Promise.all([
    rows.where('Turn', '<=', previousCheckTurn).orderBy('Turn', 'desc').orderBy('ID', 'desc').executeTakeFirst(),
    rows.where('ID', 'in', finalRows).orderBy('Turn').execute(),
  ]);
  return baseline ? [baseline, ...window] : window;
}

/** Read a recorded count or integer percentage. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Resolve recorded labels uniquely before applying dated contact to both standings and contenders. */
export function projectVictoryProgress(
  row: ProgressRow, players: readonly Selectable<PlayerInformation>[], isKnown: (playerID: number) => boolean
): NewspaperVictoryProgressObservation {
  const result: NewspaperVictoryProgressObservation = {
    source: source('VictoryProgress', row)
  };
  const labels = new Map<string, number | undefined>();
  for (const player of players) {
    if (player.IsMajor === 1) labels.set(player.Civilization, labels.has(player.Civilization) ? undefined : player.Key);
  }

  /** Resolve a unique contacted major, including the receiver. */
  function knownID(label: unknown): number | undefined {
    const id = typeof label === 'string' ? labels.get(label) : undefined;
    return id !== undefined && isKnown(id) ? id : undefined;
  }

  const domination = isRecord(row.DominationVictory) ? row.DominationVictory : undefined;
  const capitalsNeeded = count(domination?.CapitalsNeeded);
  if (domination && capitalsNeeded !== undefined) {
    const contenderPlayerID = knownID(domination.Contender);
    result.domination = {
      capitalsNeeded,
      ...(contenderPlayerID !== undefined && { contenderPlayerID }),
      players: Object.entries(domination).flatMap(([label, value]) => {
        const playerID = knownID(label);
        const entry = isRecord(value) ? value : undefined;
        const capitalsPercentage = count(entry?.CapitalsPercentage);
        const capitals = entry?.CapitalsControlled;
        // The recording has city labels without IDs. Publish only their count.
        return playerID !== undefined && capitalsPercentage !== undefined && Array.isArray(capitals) &&
          capitals.every(capital => typeof capital === 'string')
          ? [{ playerID, capitalsControlled: capitals.length, capitalsPercentage }] : [];
      }).sort((a, b) => a.playerID - b.playerID)
    };
  }

  const science = isRecord(row.ScienceVictory) ? row.ScienceVictory : undefined;
  if (row.ScienceVictory === 'Unlocked in the Information era') {
    // The recorder writes this status while no team has finished Apollo.
    result.science = {
      players: [...labels.keys()].flatMap(label => {
        const playerID = knownID(label);
        return playerID === undefined ? [] : [{ playerID, apolloComplete: false, partsCompleted: 0 }];
      }).sort((a, b) => a.playerID - b.playerID)
    };
  } else if (science) {
    const contenderPlayerID = knownID(science.Contender);
    const partsNeeded = count(science.PartsNeeded);
    result.science = {
      ...(contenderPlayerID !== undefined && { contenderPlayerID }),
      ...(partsNeeded !== undefined && { partsNeeded }),
      players: Object.entries(science).flatMap(([label, value]) => {
        const playerID = knownID(label);
        const entry = isRecord(value) ? value : undefined;
        const apollo = count(entry?.ApolloComplete);
        const partsCompleted = count(entry?.PartsCompleted);
        const partsPercentage = count(entry?.PartsPercentage);
        return playerID !== undefined && apollo !== undefined && partsCompleted !== undefined
          ? [{ playerID, apolloComplete: apollo > 0, partsCompleted, ...(partsPercentage !== undefined && { partsPercentage }) }]
          : [];
      }).sort((a, b) => a.playerID - b.playerID)
    };
  }

  const culture = isRecord(row.CulturalVictory) ? row.CulturalVictory : undefined;
  const civsNeeded = count(culture?.CivsNeeded);
  if (culture && civsNeeded !== undefined) {
    result.culture = {
      civsNeeded,
      players: Object.entries(culture).flatMap(([label, value]) => {
        const playerID = knownID(label);
        const influentialCivs = count(isRecord(value) ? value.InfluentialCivs : undefined);
        return playerID !== undefined && influentialCivs !== undefined ? [{ playerID, influentialCivs }] : [];
      }).sort((a, b) => a.playerID - b.playerID)
    };
  }

  const diplomatic = isRecord(row.DiplomaticVictory) ? row.DiplomaticVictory : undefined;
  const votesNeeded = count(diplomatic?.VotesNeeded);
  if (diplomatic && votesNeeded !== undefined) {
    result.diplomatic = {
      votesNeeded,
      players: Object.entries(diplomatic).flatMap(([label, value]) => {
        const playerID = knownID(label);
        const delegates = count(isRecord(value) ? value.Delegates : undefined);
        return playerID !== undefined && delegates !== undefined ? [{ playerID, delegates }] : [];
      }).sort((a, b) => a.playerID - b.playerID)
    };
  }
  return result;
}
