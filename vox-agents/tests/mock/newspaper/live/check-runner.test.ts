import { Worker } from 'node:worker_threads';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialPublicationState } from '../../../../src/newspaper/contracts/publication.js';

import { editorialConfigSchema, type EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { runLiveCheck, type LiveCheckJob } from '../../../../src/newspaper/live/check-job.js';
import { createWorkerCheckRunner, type LiveCheckRunner } from '../../../../src/newspaper/live/check-runner.js';
import { deferred } from '../../../helpers/deferred.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

/** Adapt the two PlayerSummaries from editorial/engine.test.ts to a live job. */
function job(gold = 20): LiveCheckJob {
  const receiver = { Civilization: 'France', Leader: 'Napoleon', IsMajor: true };
  return {
    gameId: 'campaign', playerId: 0, receiver, cutoffTurn: 10, speedMultiplier: 1,
    state: { ...createInitialPublicationState(), lastCheckTurn: 5, reportingThroughTurn: 5 },
    players: new Map([[0, receiver], [1, { Civilization: 'Egypt', Leader: 'Ramesses', IsMajor: true }]]),
    settings: { GameSpeed: 'Standard', MapSize: 'Small', StartEra: 'Ancient', MaxTurns: 500 },
    evidence: {
      request: { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 },
      players: [
        {
          subjectID: 0, values: { Era: 'Ancient Era', Gold: gold }, access: { level: 'exact', source: 'party' },
          source: { table: 'PlayerSummaries', id: 1000, turn: 10, createdAt: 10000 },
        },
        {
          subjectID: 1, values: { CulturePerTurn: 12 }, access: { level: 'exact', source: 'sight' },
          source: { table: 'PlayerSummaries', id: 1001, turn: 10, createdAt: 10000 },
        },
      ],
      cities: [], comparisons: { players: [], cities: [] }, events: [],
    },
  };
}

/** Capture the real worker after sending a job, before it can reply. */
function nextWorkerJob(): Promise<Worker> {
  const sent = deferred<Worker>();
  const post = Worker.prototype.postMessage;
  vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(function (this: Worker, message) {
    post.call(this, message);
    sent.resolve(this);
  });
  return sent.promise;
}

describe('live newspaper check runner', () => {
  let runner: LiveCheckRunner;
  let config: EditorialConfig;

  beforeAll(async () => {
    const stock = await stockEditorialConfig();
    // The two player stories and two world briefs fill the front page only when the treasury story fires.
    const stories = [
      ['ledger', 'player', 'player.self && player.gold > 0'],
      ['culture', 'player', '!player.self && player.culturePerTurn > 0'],
      ['dispatch-one', 'world', 'true'],
      ['dispatch-two', 'world', 'true'],
    ] as const;
    config = editorialConfigSchema.parse({
      ...stock,
      triggers: stories.map(([id, subject, when]) => ({ id, subject, when, tier: 'routine' })),
      templates: stories.map(([id]) => ({
        id, triggers: [id], tags: ['economy'], weight: { base: 1 },
        variants: [{ id, headline: id, body: ['A report for the front page.'], weight: { base: 1 } }],
      })),
    });
  });

  afterEach(() => { vi.restoreAllMocks(); });

  // These checks share one worker; the lifecycle checks below each start their own.
  describe('editorial outcomes', () => {
    beforeAll(() => { runner = createWorkerCheckRunner(); });
    afterAll(() => runner.close());

    it('should return the same published issue and checkpoint as an in-process check', async () => {
      const input = job();
      const local = await runLiveCheck(input, config);
      expect(local.issue).toBeDefined();
      expect(local.state.reportingThroughTurn).toBe(input.cutoffTurn);
      expect(await runner.run(input, config)).toStrictEqual(local);
    });

    it('should return the same skipped checkpoint and leave the reporting window open', async () => {
      const input = job(0);
      const local = await runLiveCheck(input, config);
      expect(local.issue).toBeUndefined();
      expect(local.state.lastCheckTurn).toBe(input.cutoffTurn);
      expect(local.state.reportingThroughTurn).toBe(input.state.reportingThroughTurn);
      expect(await runner.run(input, config)).toStrictEqual(local);
    });

    it('should use a new catalogue when the caller supplies a different config object', async () => {
      const input = job();
      const first = await runner.run(input, config);
      expect(first.issue).toBeDefined();
      const revised = { ...config, designs: config.designs.map(design => ({ ...design, when: 'false' })) };
      const second = await runner.run(input, revised);
      expect(second.issue).toBeUndefined();
    });
  });

  describe('worker lifecycle', () => {
    beforeEach(() => { runner = createWorkerCheckRunner(); });
    afterEach(() => runner.close());

    it('should reject an interrupted job and run the next job in a fresh worker', async () => {
      const posted = nextWorkerJob();
      const input = job();
      const failed = expect(runner.run(input, config)).rejects.toBeInstanceOf(Error);
      const worker = await posted;
      await worker.terminate();
      await failed;

      const recovered = await runner.run(input, config);
      expect(recovered.issue).toBeDefined();
      expect(recovered.state.lastCheckTurn).toBe(input.cutoffTurn);
    });

    it('should reject a pending job and wait for the worker to exit on close', async () => {
      const posted = nextWorkerJob();
      const failed = expect(runner.run(job(), config)).rejects.toBeInstanceOf(Error);
      const worker = await posted;
      let exited = false;
      worker.once('exit', () => { exited = true; });
      await runner.close();
      expect(exited).toBe(true);
      await failed;
    });
  });
});
