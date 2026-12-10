/** Verify shared lazy initialization, request ownership, and draining lifecycle. */
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { NewspaperApplication, type NewspaperRenderer } from '../../../../src/newspaper/application.js';
import type { NewspaperDelivery, NewspaperExportService } from '../../../../src/newspaper/export/service.js';
import { createNewspaperBundle, createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';
import { deferred } from '../../../helpers/deferred.js';
import type { PreparedNewspaper } from '../../../../src/newspaper/game-delivery.js';

const view = { width: 1140, height: 558, zoom: 1.25 };

/** Provide a renderer double that executes the request's delivery callback against known data. */
function fixture() {
  const sample = createNewspaperIssue();
  const cacheRoot = resolve('cache');
  const cached = { key: 'a'.repeat(64), directory: resolve(cacheRoot, 'bundle'), bundle: createNewspaperBundle() };
  const exportIssue = vi.fn(async (input: unknown, deliver?: NewspaperDelivery) => {
    if (deliver) await deliver(input as typeof sample, cached);
    return cached;
  });
  const close = vi.fn().mockResolvedValue(undefined);
  const renderer = { service: { exportIssue, close } as unknown as NewspaperExportService, cacheRoot };
  const createRenderer = vi.fn().mockResolvedValue(renderer);
  const game = {
    prepare: vi.fn().mockResolvedValue({ requestId: 'request', receiver: 3, view }),
    deliver: vi.fn().mockResolvedValue(undefined),
  };
  const app = new NewspaperApplication({ url: () => 'http://127.0.0.1:7865', createRenderer,
    readSample: async () => sample, game });
  return { app, sample, cached, renderer, createRenderer, exportIssue, close, game };
}

describe('newspaper application', () => {
  it('should initialize lazily once for concurrent requests and retry an initialization failure', async () => {
    const { app, sample, cached, renderer, createRenderer } = fixture();
    expect(createRenderer).not.toHaveBeenCalled();
    createRenderer.mockRejectedValueOnce(new Error('Reader missing'));
    await expect(app.exportIssue(sample)).rejects.toThrow('Reader missing');
    const started = deferred();
    const initialization = deferred<NewspaperRenderer>();
    createRenderer.mockImplementationOnce(() => {
      started.resolve();
      return initialization.promise;
    });
    const exports = Promise.all([app.exportIssue(sample), app.exportIssue(sample)]);
    await started.promise;
    initialization.resolve(renderer);
    await expect(exports).resolves.toEqual([cached, cached]);
    expect(createRenderer).toHaveBeenCalledTimes(2);
  });

  it('should deliver the sample for the prepared seat and report seat refusals', async () => {
    const { app, sample, cached, game, createRenderer, exportIssue } = fixture();
    game.prepare.mockRejectedValueOnce(new Error('Observer has no player seat'));
    await expect(app.showSample()).rejects.toThrow(/observer.*seat/i);
    expect(createRenderer).not.toHaveBeenCalled();

    await expect(app.showSample()).resolves.toEqual({ success: true, issueId: sample.issueId, key: cached.key });
    expect(exportIssue).toHaveBeenCalledWith(expect.objectContaining({ issueId: sample.issueId }), expect.any(Function),
      expect.objectContaining({ paperWidth: 912, displayScale: 1.25 }));
    expect(game.deliver).toHaveBeenCalledWith({ requestId: 'request', receiver: 3, view }, expect.objectContaining({
      issue: expect.objectContaining({ receiver: expect.objectContaining({ playerId: 3 }) }),
      bundle: cached.bundle,
      assets: expect.objectContaining({ 'page-0.dds': expect.stringMatching(/\/cache\/bundle\/page-0\.dds$/) }),
      state: expect.objectContaining({ activePageId: 'front' }),
    }));
    expect(sample.receiver.playerId).toBe(0);
    game.deliver.mockRejectedValueOnce(new Error('Seat changed'));
    await expect(app.showSample()).rejects.toThrow(/seat.*changed/i);
  });

  it('should export a generic issue without an active game', async () => {
    const { app, sample, cached, game } = fixture();
    const noGame = new Error('No active game');
    game.prepare.mockRejectedValue(noGame);
    game.deliver.mockRejectedValue(noGame);
    await expect(app.exportIssue(sample)).resolves.toEqual(cached);
    expect(game.prepare).not.toHaveBeenCalled();
    expect(game.deliver).not.toHaveBeenCalled();
  });

  it('should drain requests already preparing before closing and reject later requests', async () => {
    const { app, sample, cached, game, close } = fixture();
    const preparing = deferred();
    const preparation = deferred<PreparedNewspaper>();
    game.prepare.mockImplementationOnce(() => {
      preparing.resolve();
      return preparation.promise;
    });
    const steps: string[] = [];
    game.deliver.mockImplementation(async () => { steps.push('delivery'); });
    close.mockImplementation(async () => { steps.push('renderer shutdown'); });

    const show = app.showSample();
    await preparing.promise;
    const shutdown = app.close();
    await expect(app.showSample()).rejects.toThrow(/shutting down/i);
    preparation.resolve({ requestId: 'accepted', receiver: 2, view });
    await expect(show).resolves.toEqual({ success: true, issueId: sample.issueId, key: cached.key });
    await shutdown;
    expect(steps).toEqual(['delivery', 'renderer shutdown']);
  });
});
