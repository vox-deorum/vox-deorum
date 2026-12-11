/** Tests for the caller-visible player visibility array and PlayerN fields. */
import { describe, it, expect } from 'vitest';
import {
  applyVisibility,
  parseVisibility,
  getVisibility,
  getPlayerVisibility,
  composeVisibility,
} from '../../../../src/knowledge/helpers/visibility.js';

/** One zero level for each of the 22 major-civilization player slots. */
const hidden = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

describe('composeVisibility', () => {
  it('grants detailed visibility to valid recipients and hides everyone else', () => {
    expect(composeVisibility([])).toEqual(hidden);

    const visibility = composeVisibility([-1, 0, 3, 21, 22, 27]);
    expect(visibility).toStrictEqual([2, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
    expect(visibility).not.toHaveProperty('-1');
  });
});

describe('visibility fields', () => {
  it('writes, reads and returns independent per-player levels', () => {
    expect(applyVisibility({ Name: 'Rome' })).toEqual({ Name: 'Rome' });

    const levels = [...hidden];
    levels[2] = 1;
    levels[5] = 2;
    levels[21] = 2;
    expect(applyVisibility({ Name: 'Rome' }, levels)).toMatchObject({
      Name: 'Rome', Player0: 0, Player2: 1, Player5: 2, Player21: 2,
    });

    const row = {
      Player0: 0, Player1: 0, Player2: 0, Player3: 0, Player4: 1, Player5: 0, Player6: 2, Player7: 0,
      Player8: 0, Player9: 0, Player10: 0, Player11: 0, Player12: 0, Player13: 0, Player14: 0, Player15: 0,
      Player16: 0, Player17: 0, Player18: 0, Player19: 0, Player20: 0, Player21: 2,
    };
    expect(parseVisibility(row)).toStrictEqual(
      [0, 0, 0, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2],
    );

    expect(getVisibility(row, 4)).toBe(1);
    expect(getVisibility(row, 6)).toBe(2);
    expect(getVisibility(row, 0)).toBe(0);
  });
});

describe('getPlayerVisibility', () => {
  it('grants full visibility when no viewing player is supplied', () => {
    expect(getPlayerVisibility([], undefined, 3)).toBe(2);
  });

  it('uses the viewer-specific level from the target summary', () => {
    const summaries = [{ Key: 1, Player0: 0, Player4: 2 }, { Key: 2, Player0: 2, Player4: 0 }] as any;
    expect(getPlayerVisibility(summaries, 4, 1)).toBe(2);
    expect(getPlayerVisibility(summaries, 4, 2)).toBe(0);
  });
});
