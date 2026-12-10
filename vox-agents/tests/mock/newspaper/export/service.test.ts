/** Check serialized delivery, error recovery, and draining shutdown without launching a browser. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chromium, type Browser } from 'playwright-core';
import { NewspaperExportService, type NewspaperExportOptions } from '../../../../src/newspaper/export/service.js';
import { NewspaperCache, type CachedBundle } from '../../../../src/newspaper/export/cache.js';
import { NewspaperBrowser } from '../../../../src/newspaper/export/browser.js';
import * as renderer from '../../../../src/newspaper/export/render.js';
import { createNewspaperBundle, createNewspaperIssue, newspaperTestProfile } from '../../../helpers/newspaper-fixtures.js';
import { deferred } from '../../../helpers/deferred.js';

/** Stand in for readable bundles and persisted pins without using a disk or browser. */
function createService(options: Partial<Pick<NewspaperExportOptions, 'format' | 'assetsHash'>> = {}) {
  const cache = new NewspaperCache('unused-test-cache');
  let retained: string | undefined;
  const lookup = vi.spyOn(cache, 'getOrCreate').mockImplementation(async (key, _render, identity) => ({
    key, directory: 'unused-test-cache/bundle', bundle: { ...createNewspaperBundle(), ...identity },
  }));
  vi.spyOn(cache, 'pin').mockImplementation(async key => { retained = key; });
  const service = new NewspaperExportService({
    url: () => 'http://127.0.0.1:8788', profile: newspaperTestProfile, format: 'BC1_UNORM',
    cache, assetsHash: 'test-assets', ...options,
  });
  return { service, lookup, retained: () => retained };
}

afterEach(() => vi.restoreAllMocks());

describe('newspaper export service', () => {
  it('should deliver a cache hit during warmup and render a miss on the warmed page', async () => {
    const { service, lookup } = createService();
    const navigationStarted = deferred();
    const finishNavigation = deferred();
    let ready = false;
    const page = {
      /** Hold navigation until the disk hit has been delivered and the miss has queued its render. */
      async goto() { navigationStarted.resolve(); await finishNavigation.promise; ready = true; },
      isClosed: () => false, on: vi.fn(),
    };
    const context = {
      route: vi.fn(), close: vi.fn(),
      newPage: vi.fn().mockResolvedValueOnce(page).mockImplementation(async () => ({ ...page })),
      newCDPSession: vi.fn(),
    };
    vi.spyOn(chromium, 'launch').mockResolvedValue({
      isConnected: () => true, close: vi.fn(), newContext: vi.fn().mockResolvedValue(context), version: () => 'test',
    } as unknown as Browser);

    const issue = createNewspaperIssue();
    const warming = service.warm();
    try {
      await navigationStarted.promise;
      let delivered: CachedBundle | undefined;
      const hit = await service.exportIssue(issue, async (_issue, cached) => { delivered = cached; });
      expect(hit).toBe(delivered);

      const renderStarted = deferred();
      vi.spyOn(renderer, 'renderIssue').mockImplementationOnce((worker, url, uncached, profile) => {
        renderStarted.resolve();
        return worker.runPage(url, profile, async capture => {
          expect(ready).toBe(true);
          expect(capture.page).toBe(page);
          return { ...createNewspaperBundle(), issueId: uncached.issueId };
        });
      });
      lookup.mockImplementationOnce(async (key, render) => ({
        key, directory: hit.directory, bundle: await render(hit.directory),
      }));
      const miss = service.exportIssue({ ...issue, issueId: 'uncached-issue' });
      await renderStarted.promise;
      finishNavigation.resolve();
      expect((await miss).bundle.issueId).toBe('uncached-issue');
    } finally {
      finishNavigation.resolve();
      await warming;
      await service.close();
    }
  });

  it('should use the stored renderer family and separate keys for content, assets, and format', async () => {
    const base = createService();
    const rebuilt = createService({ assetsHash: 'updated-assets' });
    const uncompressed = createService({ format: 'B8G8R8A8_UNORM' });
    const issue = createNewspaperIssue();
    issue.publication.designId = 'early-account';
    issue.publication.presentation = { schemaVersion: 1, rendererFamily: 'feed', tokens: { paperColor: '#ffffff' } };

    const first = await base.service.exportIssue(issue);
    expect(first.bundle.designId).toBe('feed');
    expect((await base.service.exportIssue(structuredClone(issue))).key).toBe(first.key);
    const newAssets = await rebuilt.service.exportIssue(issue);
    const newFormat = await uncompressed.service.exportIssue(issue);
    issue.publication.presentation.tokens!.paperColor = '#ffeed0';
    const newContent = await base.service.exportIssue(issue);
    expect(new Set([first.key, newAssets.key, newFormat.key, newContent.key]).size).toBe(4);
    await Promise.all([base.service.close(), rebuilt.service.close(), uncompressed.service.close()]);
  });

  it('should retain the last acknowledged bundle and drain queued work before closing', async () => {
    const { service, lookup, retained } = createService();
    const issue = createNewspaperIssue();
    const previous = await service.exportIssue(issue, async () => {});
    const failure = new Error('Delivery failed');
    await expect(service.exportIssue({ ...issue, issueId: 'failed' }, async () => { throw failure; }))
      .rejects.toBe(failure);
    expect(retained()).toBe(previous.key);

    const started = deferred<CachedBundle>();
    const acknowledge = deferred();
    const next = service.exportIssue({ ...issue, issueId: 'next' }, async (_issue, cached) => {
      started.resolve(cached);
      await acknowledge.promise;
    });
    const candidate = await started.promise;
    try {
      lookup.mockImplementationOnce(async (key, _render, identity) => {
        expect(retained()).toBe(candidate.key);
        return { ...candidate, key, bundle: { ...candidate.bundle, ...identity } };
      });
      const order: string[] = [];
      const queued = service.exportIssue({ ...issue, issueId: 'queued' })
        .then(result => { order.push(result.bundle.issueId); });
      vi.spyOn(NewspaperBrowser.prototype, 'close').mockImplementation(async () => { order.push('closed'); });
      const shutdown = service.close();
      expect(service.close()).toBe(shutdown);
      await expect(service.exportIssue(issue)).rejects.toThrow();
      expect(retained()).toBe(previous.key);
      acknowledge.resolve();
      await Promise.all([queued, shutdown]);
      expect(await next).toBe(candidate);
      expect(retained()).toBe(candidate.key);
      expect(order).toEqual(['queued', 'closed']);
    } finally {
      acknowledge.resolve();
      await service.close();
    }
  });

  it('should reject an invalid issue or profile and continue accepting valid exports', async () => {
    const { service, lookup } = createService();
    const valid = { key: 'a'.repeat(64), directory: 'unused-test-cache/bundle', bundle: createNewspaperBundle() };
    lookup.mockResolvedValueOnce(valid);
    const issue = createNewspaperIssue();
    await expect(service.exportIssue({})).rejects.toThrow();
    await expect(service.exportIssue(issue, undefined, { ...newspaperTestProfile, paperWidth: 40 })).rejects.toThrow();
    expect(await service.exportIssue(issue)).toBe(valid);
    await service.close();
  });

  it('should leave the retained delivery alone when exporting without a callback', async () => {
    const { service, retained } = createService();
    const issue = createNewspaperIssue();
    let delivering = true;
    const delivered = await service.exportIssue(issue, async () => { expect(delivering).toBe(true); });
    delivering = false;
    const generic = await service.exportIssue({ ...issue, issueId: 'generic' });
    expect(generic.key).not.toBe(delivered.key);
    expect(retained()).toBe(delivered.key);
    await service.close();
  });

  it('should snapshot a queued profile override without changing the default for other exports', async () => {
    const { service } = createService();
    const started = deferred();
    const finish = deferred();
    const issue = createNewspaperIssue();
    const first = service.exportIssue(issue, async () => { started.resolve(); await finish.promise; });
    await started.promise;
    const override = { ...newspaperTestProfile, paperWidth: 200.015625, displayScale: 1.5, rasterScale: 2 };
    const second = service.exportIssue(issue, undefined, override);
    override.paperWidth = 320;
    override.displayScale = 2;
    override.rasterScale = 1;
    const third = service.exportIssue(issue);
    finish.resolve();
    const [initial, overridden, generic] = await Promise.all([first, second, third]);
    expect(overridden.bundle.profile).toMatchObject({ paperWidth: 200.015625, displayScale: 1.5, rasterScale: 2 });
    expect(generic.bundle.profile).toMatchObject({ paperWidth: 144, displayScale: 1, rasterScale: 1 });
    expect(overridden.key).not.toBe(initial.key);
    expect(generic.key).toBe(initial.key);
    await service.close();
  });
});
