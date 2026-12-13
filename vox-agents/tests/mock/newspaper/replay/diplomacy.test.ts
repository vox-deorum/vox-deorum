import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { ReplaySession } from '../../../../src/newspaper/replay/session.js';
import { createReplayRecording, replaySettings, writeReplayCatalogue } from '../../../helpers/newspaper-replay.js';
import { editionBriefRule, editionBriefTemplate } from '../../../helpers/newspaper-briefs.js';
import { newspaperPageProblems } from '../../../helpers/newspaper-invariants.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

describe('diplomacy rules in offline replay', () => {
  it('should reopen a breaking lead with its covered declarations and source rows intact', async () => {
    const recording = await createReplayRecording('Standard', [12]);
    let session = new ReplaySession();
    try {
      const sqlite = new Database(recording.filename);
      try {
        const addPlayer = sqlite.prepare(`INSERT INTO PlayerInformations
          (Key, TeamID, IsMajor, Civilization, Leader, IsHuman) VALUES (?, ?, 1, ?, ?, 0)`);
        const summary = sqlite.prepare(`INSERT INTO PlayerSummaries
          (ID, Key, Turn, CreatedAt, Player0, Relationships, Payload, Cities, Population, Gold, GoldPerTurn, Technologies)
          VALUES (?, ?, ?, ?, ?, ?, '{}', 1, 1, 0, 0, 0)`);
        const declare = sqlite.prepare(`INSERT INTO GameEvents
          (ID, Turn, CreatedAt, Player0, Type, Payload) VALUES (?, 12, 1200, 1, 'DeclareWar', ?)`);
        const wars: Record<string, string[]> = {};
        for (const player of [1, 2, 3, 4, 5]) {
          if (player !== 1) addPlayer.run(player, player, `Civ${player}`, `Leader${player}`);
          summary.run(300 + player, player, 11, 1100, 1, '{}');
          declare.run(200 + player, JSON.stringify({ OriginatingPlayerID: player, TargetTeamID: 0, IsAggressor: true }));
          wars[`Civ${player}`] = ['War'];
        }
        summary.run(400, 0, 12, 1250, 2, JSON.stringify(wars));
      } finally { sqlite.close(); }
      const catalogue = await writeReplayCatalogue(path.join(path.dirname(recording.filename), 'war-catalogue'), {
        // The fixture briefs share one rule, so repetition penalties would leave the front short.
        defaults: { rulePenalty: 0, ruleFatigue: 0 }, triggers: [editionBriefRule], templates: [editionBriefTemplate],
      });
      const settings = {
        ...replaySettings(recording.filename), fromTurn: 12, toTurn: 18, runId: 'war-fronts',
        editorialConfigDirectory: catalogue,
        outputPath: path.join(path.dirname(recording.filename), 'fronts.sqlite'),
      };
      await session.configure(settings);
      const { check } = await session.advance();
      expect(check?.status).toBe('published');
      const issue = check?.issue;
      expect(issue?.pages[0].hasLead).toBe(true);
      expect(issue?.pages[0].layout).toBe('breaking');
      expect(newspaperPageProblems(issue!)).toEqual([]);
      await session.close();
      session = new ReplaySession();
      await session.configure({ ...settings, mode: 'resume' });
      const archived = await session.getIssue(issue!.issueId);
      expect(archived.issue).toEqual(issue);
      const lead = archived.articles.find(article => article.id === archived.issue.pages[0].itemIds[0])!;
      expect(lead.ruleIds).toContain('war-on-three-fronts');
      expect(lead.sources.filter(source => source.table === 'GameEvents').map(source => source.id))
        .toEqual(expect.arrayContaining([201, 202, 203, 204, 205]));
    } finally {
      await session.close();
      await recording.cleanup();
    }
  });

  const stalledRule = 'war-advantage-stalls';

  /** Record a war score that jumps on turn 15 and settles higher from turn 40, with only the stall rule enabled. */
  async function stalledWarRun(recording: Awaited<ReturnType<typeof createReplayRecording>>) {
    const directory = path.dirname(recording.filename);
    const sqlite = new Database(recording.filename);
    try {
      const insert = sqlite.prepare(`INSERT INTO PlayerSummaries
        (ID, Key, Turn, CreatedAt, Player0, Relationships, Gold, CulturePerTurn, Era, FoundedReligion,
         Resources, DiplomatPoints, OutgoingTradeRoutes, PolicyBranches, Payload, Cities, Population, GoldPerTurn, Technologies)
        SELECT ?, Key, ?, ?, Player0, ?, Gold, CulturePerTurn, Era, FoundedReligion,
               Resources, DiplomatPoints, OutgoingTradeRoutes, PolicyBranches, Payload, Cities, Population, GoldPerTurn, Technologies
        FROM PlayerSummaries WHERE ID = 1`);
      for (let turn = 7; turn <= 54; turn++) {
        const score = turn === 15 ? 28 : turn >= 40 ? 20 : 10;
        insert.run(400 + turn, turn, 8000 + turn,
          JSON.stringify({ Civ1: [`War (Our Score: ${score}%; Our War Weariness: 0%)`] }));
      }
    } finally { sqlite.close(); }
    const base = await stockEditorialConfig();
    const catalogue = await writeReplayCatalogue(path.join(directory, 'diplomacy-catalogue'), {
      // The fixture briefs share one rule, so repetition penalties would leave the front short.
      defaults: { rulePenalty: 0, ruleFatigue: 0 },
      triggers: [
        ...base.triggers.filter(rule => rule.id !== stalledRule).map(rule => ({ id: rule.id, enabled: false })),
        { id: 'wide-war-window', subject: 'pair', tier: 'filler', window: 45, when: 'false' },
        editionBriefRule,
      ],
      templates: [editionBriefTemplate],
    });
    return {
      ...replaySettings(recording.filename), fromTurn: 46, toTurn: 54,
      frequencyStandardTurns: 4, editorialConfigDirectory: catalogue, runId: 'first',
      outputPath: path.join(directory, 'diplomacy.sqlite'),
    };
  }

  /** Find the stall rule's audit for the pair in one check. */
  function stalledAudit(result: Awaited<ReturnType<ReplaySession['advance']>>) {
    return result.check?.decision.triggerAudit.find(rule => rule.rule === stalledRule);
  }

  it('should fire a stalled war advantage from its history after a skipped check and then hold its repeat', async () => {
    const recording = await createReplayRecording('Standard', [50]);
    const session = new ReplaySession();
    try {
      await session.configure(await stalledWarRun(recording));
      const skipped = await session.advance();
      expect(skipped.check?.status).toBe('skipped');
      expect(stalledAudit(skipped)?.subjects).toMatchObject([{ subject: 'pair/0/1', outcome: 'false', failedWhen: 2 }]);
      const fired = await session.advance();
      expect(fired.check?.status).toBe('published');
      expect(fired.evidence.request).toMatchObject({ cutoffTurn: 50, historyFromTurn: 5 });
      expect(stalledAudit(fired)).toMatchObject({ windowFromTurn: 10, subjects: [{
        subject: 'pair/0/1', outcome: 'fired', repeat: { lastTurn: 50, armed: false },
        sources: expect.arrayContaining([expect.objectContaining({ id: 415, turn: 15 })]),
      }] });
      expect(stalledAudit(await session.advance())?.subjects)
        .toMatchObject([{ subject: 'pair/0/1', outcome: 'repeat', repeat: { lastTurn: 50, armed: false } }]);
    } finally {
      await session.close();
      await recording.cleanup();
    }
  });

  it('should give the same stalled war outcome, repeat state and sources after resuming past the skipped check', async () => {
    const recording = await createReplayRecording('Standard', [50]);
    let session = new ReplaySession();
    try {
      const settings = await stalledWarRun(recording);
      await session.configure(settings);
      expect((await session.advance()).check?.status).toBe('skipped');
      await session.close();
      session = new ReplaySession();
      await session.configure({ ...settings, mode: 'resume' });
      const resumed = await session.advance();
      expect(resumed.check?.status).toBe('published');
      expect(stalledAudit(resumed)).toMatchObject({ windowFromTurn: 10, subjects: [{
        subject: 'pair/0/1', outcome: 'fired', repeat: { lastTurn: 50, armed: false },
        sources: expect.arrayContaining([expect.objectContaining({ id: 415, turn: 15 })]),
      }] });
      await session.close();
      session = new ReplaySession();
      await session.configure({ ...settings, mode: 'resume' });
      expect(stalledAudit(await session.advance())?.subjects)
        .toMatchObject([{ subject: 'pair/0/1', outcome: 'repeat', repeat: { lastTurn: 50, armed: false } }]);
    } finally {
      await session.close();
      await recording.cleanup();
    }
  });
});
