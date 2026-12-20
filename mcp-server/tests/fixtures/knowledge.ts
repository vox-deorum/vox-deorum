import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KnowledgeManager, ReportTimeline } from '../../src/knowledge/manager.js';

/** The timeline the fixture game's reports read, as if a verified connection had loaded it. */
const fixtureTimeline = 'integration-fixture-timeline';

/** Install a private knowledge store with stable game identity and player records. */
export async function configureKnowledgeManager(manager: KnowledgeManager): Promise<() => Promise<void>> {
  const directory = await mkdtemp(join(tmpdir(), 'vox-mcp-knowledge-'));
  const currentConfig = (manager as unknown as { config: { autoSaveInterval: number } }).config;
  Object.assign(manager, { config: { ...currentConfig, databasePath: directory } });
  await manager.loadKnowledge('integration-fixture');
  // Loading closes the previous context, identity included, so the fixture game's identity comes after.
  Object.assign(manager, { gameIdentity: { gameId: 'integration-fixture', turn: 40, activePlayerId: 0 } });
  const store = manager.getStore();
  for (const player of [
    { Key: 0, TeamID: 0, Civilization: 'Rome', Leader: 'Augustus', IsHuman: 1, IsMajor: 1 },
    { Key: 1, TeamID: 1, Civilization: 'Greece', Leader: 'Alexander', IsHuman: 0, IsMajor: 1 },
    { Key: 2, TeamID: 2, Civilization: 'Japan', Leader: 'Oda', IsHuman: 0, IsMajor: 1 },
  ]) {
    await store.storePublicKnowledge('PlayerInformations', player.Key, player);
  }
  // Event reads need a verified game connection, which the fixture has no game to provide.
  Object.assign(manager, {
    reportTimeline: async (): Promise<ReportTimeline> => ({ timeline: fixtureTimeline, store, tacticalFlavors: false }),
    isCurrentTimeline: (current: ReportTimeline) =>
      current.timeline === fixtureTimeline && current.store === store && !store.isClosing(),
  });

  return async () => {
    try {
      delete (manager as unknown as Record<string, unknown>).reportTimeline;
      delete (manager as unknown as Record<string, unknown>).isCurrentTimeline;
      await manager.shutdown();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}
