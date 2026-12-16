import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, insertPlayer, openEvidenceRecording, summary } from './fixtures.js';

const pyramids = {
  Type: 'MINOR_CIV_QUEST_CONSTRUCT_WONDER', Scope: 'Personal', Target: { Kind: 'Building', ID: 7, Name: 'Pyramids' },
  TurnsRemaining: 6, EndTurn: 105, Rewards: ['44 Influence'], Description: 'They want you to build Pyramids.',
  Text: 'They want you to build Pyramids. (Turns remaining: 6)\nPotential Quest Reward:\n44 Influence',
};
const porcelain = {
  Type: 'MINOR_CIV_QUEST_CONNECT_RESOURCE', Scope: 'Personal', Target: { Kind: 'Resource', ID: 4, Name: 'Porcelain' },
  TurnsRemaining: 9, EndTurn: 110, Description: 'They want you to connect Porcelain to your trade network.',
  Text: 'They want you to connect Porcelain to your trade network. (Turns remaining: 9)',
};
// The same quests as compact entries, a turn later.
const compactPyramids = {
  Type: pyramids.Type, Target: { Kind: 'Building', Name: 'Pyramids' }, EndTurn: 105, Rewards: ['44 Influence'],
  Text: 'They want you to build Pyramids. (Turns remaining: 4)\nPotential Quest Reward:\n44 Influence',
};
const compactPorcelain = {
  Type: porcelain.Type, Target: { Kind: 'Resource', Name: 'Porcelain' }, EndTurn: 110,
  Text: 'They want you to connect Porcelain to your trade network. (Turns remaining: 7)',
};
const legacyText = ['They want you to build Pyramids. (Turns remaining: 3)\nPotential Quest Reward:\n* 44 Influence'];
const legacyRaw = 'Personal Quests:[NEWLINE]* Connect a resource 2 turns remaining';

let directory: string;
let file: string;
let recording: Kysely<KnowledgeDatabase> | undefined;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-quest-records-'));
  file = path.join(directory, 'recording.db');
  const db = await createEvidenceDatabase(file);
  await insertPlayer(db, 0);
  await insertPlayer(db, 1);
  await insertPlayer(db, 5, 'Geneva', { isMajor: 0 });
  // Older rows: one seat's private text copied into another seat, raw tooltips, and an old empty list.
  await summary(db, 10, 5, 4, 1, { Player1: 1, Quests: { Player0: legacyText, Player1: legacyText } });
  await summary(db, 11, 5, 6, 1, { Player1: 1, Quests: { Player0: legacyRaw, Player1: [] } });
  // The game resumes with vd-1405's fuller records, then moves to the compact entries.
  await summary(db, 12, 5, 8, 1, { Player1: 1, Quests: { Version: 1, Player0: [pyramids], Player1: [] } });
  await summary(db, 13, 5, 10, 1, { Player1: 1, Quests: { Player0: [compactPyramids], Player1: [compactPorcelain] } });
  await db.destroy();
  recording = openEvidenceRecording(file);
});

afterEach(async () => {
  await recording?.destroy();
  fs.rmSync(directory, { recursive: true, force: true });
});

/** Read Geneva's quest facts by turn for one receiver from the read-only recording. */
async function questFacts(receiverPlayerID: number) {
  const evidence = await queryNewspaperEvidence(recording!, {
    receiverPlayerID, previousCheckTurn: 5, cutoffTurn: 10, comparisonRange: { fromTurn: 3, toTurn: 10 },
  });
  const rows = [...evidence.comparisons.players, ...evidence.players].filter(row => row.subjectID === 5);
  return Object.fromEntries(rows.map(row => [row.source.turn,
    { deadlines: row.values.QuestDeadlines, terms: row.values.QuestTerms }]));
}

describe('quest records in recordings', () => {
  it('gives each receiver only their own facts, and none from older text rows', async () => {
    expect(await questFacts(0)).toEqual({
      4: { deadlines: undefined, terms: undefined },
      6: { deadlines: undefined, terms: undefined },
      8: { deadlines: [105], terms: [{ deadline: 105, type: 'Build a wonder', condition: 'Build Pyramids.', reward: '44 Influence' }] },
      10: { deadlines: [105], terms: [{ deadline: 105, type: 'Build a wonder', condition: 'Build Pyramids.', reward: '44 Influence' }] },
    });
    // An older empty list has the same shape as a confirmed empty seat, so it reads as no quests.
    expect(await questFacts(1)).toEqual({
      4: { deadlines: undefined, terms: undefined },
      6: { deadlines: [], terms: undefined },
      8: { deadlines: [], terms: undefined },
      10: { deadlines: [110], terms: [{ deadline: 110, type: 'Connect a resource', condition: 'Connect Porcelain to your trade network.' }] },
    });
  });

  it('keeps the original stored quest text readable', async () => {
    const rows = await recording!.selectFrom('PlayerSummaries').select(['ID', 'Quests']).where('Key', '=', 5)
      .orderBy('ID').execute();
    expect(rows.map(row => row.Quests)).toEqual([
      { Player0: legacyText, Player1: legacyText },
      { Player0: legacyRaw, Player1: [] },
      { Version: 1, Player0: [pyramids], Player1: [] },
      { Player0: [compactPyramids], Player1: [compactPorcelain] },
    ]);
  });
});
