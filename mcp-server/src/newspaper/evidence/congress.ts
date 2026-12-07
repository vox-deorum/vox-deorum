import { sql, type Kysely, type Selectable } from 'kysely';
import { resolutionResultEventType } from '../../knowledge/history.js';
import type { KnowledgeDatabase } from '../../knowledge/schema/base.js';
import type { GameEvent } from '../../knowledge/schema/timed.js';
import type {
  NewspaperCongressEvidence, NewspaperCongressObservation, NewspaperCongressProposal, NewspaperCongressResolution,
  NewspaperEvent
} from '../contracts/evidence.js';

/** Recorded row fields needed to project one public Congress observation. */
interface CongressRow {
  ID: number;
  Turn: number;
  CreatedAt: number;
  DiplomaticVictory: unknown;
}

/** Status text the game writes when the league is known but not yet available to observe. */
const lockedStatuses = new Set([
  'Not yet unlocked',
  'Unlocked in Atomic or Information eras'
]);

// The ID of this game-defined enum can vary across recordings.
const diplomaticVictoryLabels = new Set(['diplomatic', 'diplomatic victory', 'victory_diplomatic']);

/** Index diplomatic victories by the successful automatic ballot that awarded them. */
export function congressDiplomaticVictories(
  results: readonly Selectable<GameEvent>[], victories: readonly Selectable<GameEvent>[]
): ReadonlyMap<number, Selectable<GameEvent>> {
  const matches = new Map<number, Selectable<GameEvent>>();
  for (const victory of victories) {
    const { PlayerID, VictoryType } = victory.Payload;
    if (typeof VictoryType !== 'string' || !diplomaticVictoryLabels.has(VictoryType.trim().toLowerCase()) ||
        typeof PlayerID !== 'number' || PlayerID < 0) continue;
    const ballots = results.filter(row => {
      const { IsEnact, Passed, Decision, ProposerPlayerID } = row.Payload;
      return row.Type === resolutionResultEventType && row.Turn === victory.Turn && row.ID < victory.ID &&
        (IsEnact === true || IsEnact === 1) && (Passed === true || Passed === 1) &&
        ProposerPlayerID === -1 && Decision === PlayerID;
    });
    if (ballots.length === 1) matches.set(ballots[0].ID, victory);
  }
  return matches;
}

/** Cite the recorded victory and keep its public label separate from the motion's proposer. */
export function withCongressVictory(ballot: NewspaperEvent, victory: Selectable<GameEvent>, knowsWinner: boolean): NewspaperEvent {
  const player = victory.Payload.Player;
  const name = knowsWinner && isRecord(player) && typeof player.Civilization === 'string' ? player.Civilization.trim() : undefined;
  return {
    ...ballot,
    values: { ...ballot.values, DiplomaticVictory: true, ...(name ? { VictoryWinnerName: name } : {}) },
    relatedSources: [...ballot.relatedSources ?? [],
      { table: 'GameEvents', id: victory.ID, turn: victory.Turn, createdAt: victory.CreatedAt }]
  };
}

/** Keep plain objects separate from arrays and other JSON values. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read the league label and session timing from the recorded status string. */
function parseSession(status: string): { league: string; votingNow: boolean; countdown?: number } | undefined {
  const match = /^(.*?) - Voting (Now|in (\d+) turns?)$/.exec(status.trim());
  if (!match) return undefined;
  const league = match[1].trim();
  if (match[2] === 'Now') return { league, votingNow: true };
  const countdown = Number(match[3]);
  if (!Number.isInteger(countdown) || countdown < 0) return undefined;
  return { league, votingNow: false, countdown };
}

/** Project one recorded proposal without its direction prefix. */
function projectProposal(key: string, value: unknown): NewspaperCongressProposal | undefined {
  if (!isRecord(value)) return undefined;
  const match = /^(Enact|Repeal): (.+)$/.exec(key);
  if (!match) return undefined;
  const name = match[2].trim();
  if (!name) return undefined;
  return {
    name,
    isEnact: match[1] === 'Enact',
    ...(typeof value.Proposer === 'string' && value.Proposer !== 'Unknown' ? { proposer: value.Proposer } : {}),
    ...(typeof value.Description === 'string' ? { description: value.Description } : {})
  };
}

/** Project one active resolution while keeping a date that may predate the observation. */
function projectResolution(key: string, value: unknown, observedTurn: number): NewspaperCongressResolution | undefined {
  if (!isRecord(value)) return undefined;
  const name = key.trim();
  if (!name) return undefined;
  const enacted = value.EnactedOn;
  return {
    name,
    ...(typeof value.Description === 'string' ? { description: value.Description } : {}),
    ...(typeof enacted === 'number' && Number.isInteger(enacted) && enacted > 0 && enacted <= observedTurn
      ? { enactedTurn: enacted } : {})
  };
}

/** Project readable entries, keeping a recorded empty agenda distinct from a missing one. */
function projectEntries<T>(
  value: unknown, project: (key: string, entry: unknown) => T | undefined
): T[] | undefined {
  if (!isRecord(value)) return undefined;
  const entries: T[] = [];
  for (const [key, entry] of Object.entries(value)) {
    const projected = project(key, entry);
    if (projected !== undefined) entries.push(projected);
  }
  return entries;
}

/** Project one public Congress observation, skipping a row without a readable status. */
function projectCongressObservation(row: CongressRow): NewspaperCongressObservation | undefined {
  const source = { table: 'VictoryProgress' as const, id: row.ID, turn: row.Turn, createdAt: row.CreatedAt };
  const recorded = row.DiplomaticVictory;
  if (typeof recorded === 'string') {
    if (!lockedStatuses.has(recorded.trim())) return undefined;
    return { source, available: false, votingNow: false, proposals: [], activeResolutions: [] };
  }
  if (!isRecord(recorded) || typeof recorded.Status !== 'string') return undefined;
  const session = parseSession(recorded.Status);
  if (!session) return undefined;
  const votes = recorded.VotesNeeded;
  const proposals = projectEntries(recorded.Proposals, projectProposal);
  const activeResolutions = projectEntries(recorded.ActiveResolutions, (name, value) => projectResolution(name, value, row.Turn));
  return {
    source,
    available: true,
    ...(session.league ? { league: session.league } : {}),
    votingNow: session.votingNow,
    ...(session.countdown !== undefined ? { expectedSessionTurn: row.Turn + session.countdown } : {}),
    ...(typeof votes === 'number' && Number.isInteger(votes) ? { diplomaticVictoryVotesNeeded: votes } : {}),
    ...(proposals ? { proposals } : {}),
    ...(activeResolutions ? { activeResolutions } : {})
  };
}

/** Test whether recorded text names one of the given civilizations as a whole word. */
function namesAny(text: string, names: readonly string[]): boolean {
  return names.some(name => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u')
    .test(text));
}

/**
 * Drop any measure whose title names an unmet civilization, and any proposal by one: a title such as
 * "Portuguese Sphere of Influence: Manila" names its proposer by an adjective the recording does not keep.
 */
function withoutUnmetObservation(observation: NewspaperCongressObservation, unmet: readonly string[]): NewspaperCongressObservation {
  if (!unmet.length) return observation;
  const proposals = observation.proposals?.filter(proposal => !namesAny(proposal.name, unmet) &&
    !(proposal.proposer !== undefined && unmet.includes(proposal.proposer)));
  const activeResolutions = observation.activeResolutions?.filter(resolution => !namesAny(resolution.name, unmet));
  return { ...observation, ...(proposals ? { proposals } : {}), ...(activeResolutions ? { activeResolutions } : {}) };
}

/**
 * Apply dated contact to the public agenda, as World Congress results do for their proposer. `unmetAt` lists the
 * civilizations the receiver had not met on an observation's turn.
 */
export function withoutUnmetCongressNames(
  congress: NewspaperCongressEvidence, unmetAt: (turn: number) => readonly string[]
): NewspaperCongressEvidence {
  const apply = (observation: NewspaperCongressObservation) => withoutUnmetObservation(observation, unmetAt(observation.source.turn));
  return {
    ...(congress.baseline ? { baseline: apply(congress.baseline) } : {}),
    observations: congress.observations.map(apply),
    ...(congress.voteAgendas ? { voteAgendas: congress.voteAgendas.map(apply) } : {}),
  };
}

/** Read the public Congress baseline and window without visibility flags or writes. */
export async function readCongressEvidence(
  db: Kysely<KnowledgeDatabase>, previousCheckTurn: number, cutoffTurn: number, eventFromTurn: number
): Promise<NewspaperCongressEvidence | undefined> {
  const columns = await sql<{ name: string }>`select name from pragma_table_info('VictoryProgress')`.execute(db);
  const required = ['ID', 'Key', 'Turn', 'CreatedAt', 'DiplomaticVictory'];
  if (!required.every(name => columns.rows.some(column => column.name === name))) return undefined;

  const baselineRows = db.selectFrom('VictoryProgress')
    .select(['ID', 'Turn', 'CreatedAt', 'DiplomaticVictory'])
    .where('Key', '=', 0).where('Turn', '<=', previousCheckTurn)
    .orderBy('Turn', 'desc').orderBy('ID', 'desc').stream();
  let baseline: NewspaperCongressObservation | undefined;
  // A malformed final row cannot hide an earlier usable snapshot before the window.
  for await (const row of baselineRows) {
    baseline = projectCongressObservation(row);
    if (baseline) break;
  }

  const finalRowPerTurn = sql<number>`(select max(ID) from VictoryProgress
    where "Key" = 0 and Turn > ${previousCheckTurn} and Turn <= ${cutoffTurn} group by Turn)`;
  const progress = db.selectFrom('VictoryProgress')
    .select(['ID', 'Turn', 'CreatedAt', 'DiplomaticVictory']).orderBy('Turn').orderBy('ID');
  // A post-vote refresh can replace the agenda shown in the final snapshot of the turn.
  // Votes may also be recorded on the turn after the league was observed voting.
  const [rows, beforeVotes] = await Promise.all([
    progress.where('ID', 'in', finalRowPerTurn).execute(),
    progress.where('Key', '=', 0).where('Turn', '>=', eventFromTurn - 1).where('Turn', '<=', cutoffTurn)
      .where(eb => eb.exists(eb.selectFrom('GameEvents as result').select('result.ID')
        .where('result.Type', '=', resolutionResultEventType)
        .where('result.Turn', '>=', eventFromTurn).where('result.Turn', '<=', cutoffTurn)
        .where(sql<boolean>`result.Turn = VictoryProgress.Turn + 1
          or (result.Turn = VictoryProgress.Turn and VictoryProgress.CreatedAt < result.CreatedAt)`)))
      .execute()
  ]);
  const observations = rows.map(projectCongressObservation).filter(row => row !== undefined);
  const included = new Set([baseline?.source.id, ...observations.map(row => row.source.id)]);
  const voteAgendas = beforeVotes.filter(row => !included.has(row.ID))
    .map(projectCongressObservation).filter(row => row !== undefined);

  if (!baseline && !observations.length && !voteAgendas.length) return undefined;
  return { ...(baseline ? { baseline } : {}), observations, ...(voteAgendas.length ? { voteAgendas } : {}) };
}
