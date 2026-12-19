/** Serve recorded reports from a knowledge database a test prepared, as the verified game's own. */
import type { KnowledgeManager, ReportTimeline } from '../../src/knowledge/manager.js';
import type { KnowledgeStore } from '../../src/knowledge/store.js';
import { enumMappings } from '../../src/knowledge/helpers/enum.js';

/** The game and timeline the recorded report fixture serves. */
export const reportFixtureGame = 'report-fixture';
export const reportFixtureTimeline = 'report-fixture-timeline';

/** The enum names the fixture's captures use; a server process outside the test needs them too. */
export const reportFixtureEnums = {
  GrandStrategy: { 0: 'None', 1: 'Capitalist' },
  EconomicStrategy: { 10: 'Growth' },
  MilitaryStrategy: { 20: 'Defense' },
  TechID: { 100: 'Agriculture', 101: 'Writing' },
  PolicyID: { 10: 'Oligarchy' },
  BranchType: { 1: 'Liberty' },
  UnitType: { 5: 'Swordsman' },
  AIType: { 3: 'Melee' },
};

/**
 * Open the fixture game's database in a folder and make reports read it on the fixture timeline,
 * as if a verified connection had loaded it. Returns a function that closes it again.
 */
export async function serveRecordedReports(manager: KnowledgeManager, directory: string): Promise<() => Promise<void>> {
  Object.assign(enumMappings, structuredClone(reportFixtureEnums));
  const currentConfig = (manager as unknown as { config: { autoSaveInterval: number } }).config;
  Object.assign(manager, {
    config: { ...currentConfig, databasePath: directory },
    gameIdentity: { gameId: reportFixtureGame, turn: 101, activePlayerId: 0 },
  });
  await manager.loadKnowledge(reportFixtureGame);
  const store: KnowledgeStore = manager.getStore();
  Object.assign(manager, {
    reportTimeline: async (): Promise<ReportTimeline> => ({ timeline: reportFixtureTimeline, store, tacticalFlavors: false }),
    isCurrentTimeline: (current: ReportTimeline) =>
      current.timeline === reportFixtureTimeline && current.store === store && !store.isClosing(),
  });
  return async () => {
    delete (manager as unknown as Record<string, unknown>).reportTimeline;
    delete (manager as unknown as Record<string, unknown>).isCurrentTimeline;
    await manager.shutdown();
  };
}
