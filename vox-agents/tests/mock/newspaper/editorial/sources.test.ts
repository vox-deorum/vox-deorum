/** Verify the stable source deduplication shared by detectors and diplomacy. */
import { describe, expect, it } from 'vitest';
import type { NewspaperSourceReference } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { uniqueSources } from '../../../../src/newspaper/editorial/shared/sources.js';

/** Build a recorded source reference with controlled identity and date. */
function source(overrides: Partial<NewspaperSourceReference> = {}): NewspaperSourceReference {
  return { table: 'PlayerSummaries', id: 1, turn: 5, createdAt: 100, ...overrides };
}

describe('editorial source deduplication', () => {
  it('should take a later reference with the same table and ID and keep the same ID from another table', () => {
    const result = uniqueSources([
      source({ id: 7 }),
      source({ table: 'CityInformations', id: 7 }),
      source({ id: 7, turn: 6, createdAt: 200 }),
    ]);
    expect(result).toHaveLength(2);
    expect(result).toEqual(expect.arrayContaining([
      { table: 'PlayerSummaries', id: 7, turn: 6, createdAt: 200 },
      { table: 'CityInformations', id: 7, turn: 5, createdAt: 100 },
    ]));
  });
});
