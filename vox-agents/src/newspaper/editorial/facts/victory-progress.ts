import type {
  NewspaperEvidence, NewspaperSourceReference, NewspaperVictoryProgressObservation,
} from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { fact, reference, type FactField, type FactObject } from './model.js';

type VictoryProgress = NonNullable<NewspaperVictoryProgressObservation['domination' | 'science' | 'culture' | 'diplomatic']>
  & { contenderPlayerID?: number };

/** Give the published standings player links and retain the observation's citation on every field. */
function standings(progress: VictoryProgress, source: NewspaperSourceReference): FactField {
  const { players, contenderPlayerID, ...totals } = progress;
  const sources = [source];
  const fields: Record<string, FactField> = {};
  for (const [name, value] of Object.entries(totals)) fields[name] = fact(value, sources);
  if (contenderPlayerID !== undefined) fields.contender = fact(reference('player', contenderPlayerID), sources);
  fields.players = fact(players.map(({ playerID, ...reading }) => {
    const entry: Record<string, FactField> = { player: fact(reference('player', playerID), sources) };
    for (const [name, value] of Object.entries(reading)) entry[name] = fact(value, sources);
    return entry;
  }), sources);
  return fact(fields, sources);
}

/** Publish the latest and baseline victory facts, leaving unavailable tracks absent. */
export function buildVictoryProgressFact(evidence: NewspaperEvidence): FactField | undefined {
  const progress = evidence.victoryProgress;
  if (!progress) return undefined;
  const current = progress.observations.at(-1) ?? progress.baseline;
  if (!current?.domination && !current?.science && !current?.culture && !current?.diplomatic) return undefined;

  /** Build one view from a recorded row; no missing track can borrow values from an older row. */
  function observation(row: NewspaperVictoryProgressObservation): FactObject {
    // Only the same standings row can identify a holdout. A later reading could reverse the result.
    const influence = evidence.culturalInfluence;
    const sameRow = row.culture && influence && [influence.baseline, ...influence.observations].find(
      entry => entry && entry.source.id === row.source.id && entry.source.turn === row.source.turn
    );
    const sources = [row.source];
    const readings = sameRow?.readings.map(reading => ({
      rival: fact(reference('player', reading.otherPlayerID), sources),
      direction: fact(reading.direction, sources),
      influential: fact(reading.level === 'Influential' || reading.level === 'Dominant', sources),
      percentage: fact(reading.percentage, sources),
    }));
    return {
      observedTurn: fact(row.source.turn, [row.source]),
      ...(row.domination && { domination: standings(row.domination, row.source) }),
      ...(row.science && { science: standings(row.science, row.source) }),
      ...(row.culture && { culture: standings(row.culture, row.source) }),
      ...(readings && { influences: fact(readings, sources) }),
      ...(row.diplomatic && { diplomatic: standings(row.diplomatic, row.source) }),
    };
  }
  return fact({
    ...observation(current),
    ...(progress.baseline && current !== progress.baseline && {
      before: fact(observation(progress.baseline), [progress.baseline.source]),
    }),
  }, [current.source]);
}
