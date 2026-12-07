import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence, NewspaperVictoryProgressObservation } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { reference } from '../../../../../src/newspaper/editorial/facts/model.js';
import { buildVictoryProgressFact } from '../../../../../src/newspaper/editorial/facts/victory-progress.js';

/** Build an evidence window with verified standings from the newspaper query. */
function evidence(baseline: NewspaperVictoryProgressObservation, observations: NewspaperVictoryProgressObservation[]): NewspaperEvidence {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 },
    players: [], cities: [], events: [], comparisons: { players: [], cities: [] },
    victoryProgress: { baseline, observations },
  };
}

describe('newspaper victory progress facts', () => {
  const baseline: NewspaperVictoryProgressObservation = {
    source: { table: 'VictoryProgress', id: 10, turn: 5, createdAt: 50 },
    domination: { capitalsNeeded: 5, players: [{ playerID: 1, capitalsControlled: 2, capitalsPercentage: 40 }] }
  };
  const current: NewspaperVictoryProgressObservation = {
    source: { table: 'VictoryProgress', id: 11, turn: 8, createdAt: 80 },
    science: { partsNeeded: 8, contenderPlayerID: 1, players: [
      { playerID: 1, apolloComplete: true, partsCompleted: 3, partsPercentage: 37 }
    ] }
  };

  it('should expose the current and baseline tracks with links and dated citations', () => {
    const projected = buildVictoryProgressFact(evidence(baseline, [current]));
    expect(projected).toMatchObject({ sources: [current.source], value: {
      observedTurn: { value: 8 },
      science: { value: { partsNeeded: { value: 8 }, contender: { value: reference('player', 1) }, players: { value: [
        { player: { value: reference('player', 1) }, partsCompleted: { value: 3, sources: [current.source] },
          partsPercentage: { value: 37 }, apolloComplete: { value: true } }
      ] } } },
      before: { sources: [baseline.source], value: { domination: { value: { players: { value: [
        { player: { value: reference('player', 1) }, capitalsControlled: { value: 2 }, capitalsPercentage: { value: 40 } },
      ] } } } } }
    } });
    expect(projected?.value).not.toHaveProperty('domination');
    expect(projected?.value).not.toHaveProperty('before.value.domination.value.contender');
  });

  it('should use a baseline until a new row records that progress is unavailable', () => {
    const unavailable = { source: { table: 'VictoryProgress' as const, id: 12, turn: 10, createdAt: 100 } };
    expect(buildVictoryProgressFact(evidence(baseline, []))?.sources).toEqual([baseline.source]);
    expect(buildVictoryProgressFact(evidence(baseline, [current, unavailable]))).toBeUndefined();
  });
});
