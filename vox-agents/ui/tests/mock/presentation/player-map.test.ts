import { describe, expect, it } from 'vitest';
import { layOutPlayers, type MapLead } from '@/presentation/player-map';

/** Lay out a game with one person and a number of Vox Populi leaders. */
const layOut = (name: string, rivals: number) => layOutPlayers(name, ['you', ...Array<MapLead>(rivals).fill('vp')]);

describe('layOutPlayers', () => {
  it.each([1, 7, 21])('gives the person and %i rivals a place of their own', rivals => {
    for (const name of ['Friday', 'Weekend', '3 LLM leaders', '']) {
      const territories = layOut(name, rivals);
      expect(territories.map(({ lead }) => lead)).toEqual(['you', ...Array(rivals).fill('vp')]);
      expect(new Set(territories.map(({ center }) => String(center))).size).toBe(rivals + 1);
    }
  });

  it('draws the same map for the same setup', () => {
    expect(layOut('Friday', 7)).toEqual(layOut('Friday', 7));
    expect(layOut('Friday', 7)).not.toEqual(layOut('Weekend', 7));
  });

  it('draws nobody without players', () => {
    expect(layOutPlayers('Friday', [])).toEqual([]);
  });
});
