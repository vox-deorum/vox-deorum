/** Exercise relationship reports from a real in-memory knowledge store. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, seedPlayer } from '../../helpers.js';
import { getPlayerRelationships } from '../../../../src/knowledge/getters/player-relationships.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';

let store: KnowledgeStore;

beforeEach(async () => {
  store = await setupStore(10);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

/** Seed one RelationshipChanges row. */
async function seedRelationship(
  playerId: number,
  targetId: number,
  publicValue: number,
  privateValue: number,
  rationale: string,
  turn: number
) {
  await store.storeTimedKnowledge('RelationshipChanges', {
    data: {
      PlayerID: playerId,
      TargetID: targetId,
      PublicValue: publicValue,
      PrivateValue: privateValue,
      Rationale: rationale,
    },
    turn,
  });
}

describe('getPlayerRelationships', () => {
  it('throws when the player does not exist in PlayerInformations', async () => {
    await seedPlayer(store, 0, { civilization: 'Rome' });
    await expect(getPlayerRelationships(5)).rejects.toThrow();
  });

  it('should report the latest relationship from the requested player to each known target', async () => {
    await seedPlayer(store, 0, { civilization: 'Rome' });
    await seedPlayer(store, 1, { civilization: 'Greece' });
    await seedPlayer(store, 2, { civilization: 'Egypt' });
    expect(await getPlayerRelationships(0)).toEqual({});

    await seedRelationship(0, 1, 10, 5, 'early friendship', 8);
    await seedRelationship(0, 1, 20, 15, 'strong friendship', 9);
    await seedRelationship(0, 2, -5, -8, 'wary of Egypt', 7);
    await seedRelationship(1, 2, 30, 25, 'Greece trusts Egypt', 10);
    await seedRelationship(0, 9, 99, 99, 'unknown target', 6);

    expect(await getPlayerRelationships(0)).toEqual({
      Greece: { Public: 20, Private: 15, Rationale: 'strong friendship', UpdatedTurn: 9 },
      Egypt: { Public: -5, Private: -8, Rationale: 'wary of Egypt', UpdatedTurn: 7 },
    });
  });
});
