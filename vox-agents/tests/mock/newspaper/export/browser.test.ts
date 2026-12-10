/** Verify browser ownership without depending on an installed browser. */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Browser } from 'playwright-core';
import { NewspaperBrowser } from '../../../../src/newspaper/export/browser.js';
import { deferred } from '../../../helpers/deferred.js';

/** Create only the browser lifecycle methods used by the worker. */
function fakeBrowser() {
  const createdContexts: { close: ReturnType<typeof vi.fn>; page: EventEmitter }[] = [];
  const goto = vi.fn();
  const browser = {
    isConnected: () => true,
    close: vi.fn(async () => undefined),
    version: () => 'test',
    /** Give each context a distinct page and asset events without launching a browser. */
    newContext: async () => {
      const page = Object.assign(new EventEmitter(), { goto, isClosed: () => false });
      const context = { page, close: vi.fn(), route: vi.fn(), newPage: async () => page, newCDPSession: vi.fn() };
      createdContexts.push(context);
      return context;
    },
  } as unknown as Browser;
  return { browser, createdContexts, goto };
}

const host = 'http://localhost:5600';
const profile = { viewportWidth: 1000, viewportHeight: 700, rasterScale: 2 };

/** Return the page identity as an observable measure of reuse. */
const pageIdentity = async ({ page }: { page: unknown }) => page;

describe('newspaper browser lifecycle', () => {
  let worker: NewspaperBrowser;

  afterEach(async () => {
    await worker.close();
    vi.useRealTimers();
  });

  it('should reuse a page, then replace it on settings changes or failed assets', async () => {
    const { browser, createdContexts } = fakeBrowser();
    worker = new NewspaperBrowser(async () => browser);
    const first = await worker.runPage(host, profile, pageIdentity);
    expect(await worker.runPage(host, { ...profile }, pageIdentity)).toBe(first);
    const scaleOne = { ...profile, rasterScale: 1 };
    const resizedProfile = { ...scaleOne, viewportWidth: 800 };
    const otherHost = 'http://localhost:5601';
    let previous = first;
    for (const [url, settings] of [[host, scaleOne], [host, resizedProfile], [otherHost, resizedProfile]] as const) {
      const retired = createdContexts.at(-1)!;
      const current = await worker.runPage(url, settings, pageIdentity);
      expect(current).not.toBe(previous);
      expect(retired.close).toHaveBeenCalled();
      previous = current;
    }
    const failed = createdContexts.at(-1)!;
    await expect(worker.runPage(otherHost, resizedProfile, async () => {
      failed.page.emit('requestfailed', { url: () => `${otherHost}/missing-image` });
    })).rejects.toThrow();
    expect(failed.close).toHaveBeenCalled();
    expect(await worker.runPage(otherHost, resizedProfile, pageIdentity)).not.toBe(previous);
  });

  it('should keep a healthy page during warmup and replace a crashed page before reuse', async () => {
    const { browser, createdContexts } = fakeBrowser();
    worker = new NewspaperBrowser(async () => browser);
    const first = await worker.runPage(host, profile, pageIdentity);
    await worker.warm(host, { ...profile, rasterScale: 1 });
    expect(await worker.runPage(host, profile, pageIdentity)).toBe(first);
    createdContexts[0].page.emit('crash');
    const second = await worker.runPage(host, profile, pageIdentity);
    expect(second).not.toBe(first);
    createdContexts[1].page.emit('crash');
    await worker.warm(host, profile);
    const warmed = createdContexts.at(-1)!.page;
    expect(warmed).not.toBe(second);
    expect(await worker.runPage(host, profile, pageIdentity)).toBe(warmed);
  });

  it('should share a process within a batch and wait for accepted work during shutdown', async () => {
    const { browser, goto } = fakeBrowser();
    const launch = vi.fn(async () => browser);
    worker = new NewspaperBrowser(launch);
    const navigating = deferred();
    const navigation = deferred();
    const exporting = deferred();
    const finishFront = deferred();
    let frontDone = false;
    goto.mockImplementationOnce(() => { navigating.resolve(); return navigation.promise; });
    const front = vi.fn(async () => {
      exporting.resolve();
      await finishFront.promise;
      frontDone = true;
      return 'front';
    });
    const economy = vi.fn(async () => {
      expect(frontDone).toBe(true);
      expect(browser.close).not.toHaveBeenCalled();
      return 'economy';
    });
    const warming = worker.warm(host, profile);
    const first = worker.runPage(host, profile, front);
    const second = worker.runPage(host, profile, economy);
    const shutdown = worker.close();
    try {
      await navigating.promise;
      expect(front).not.toHaveBeenCalled();
      navigation.resolve();
      await exporting.promise;
      expect(economy).not.toHaveBeenCalled();
      expect(browser.close).not.toHaveBeenCalled();
      finishFront.resolve();
      expect(await Promise.all([warming, first, second])).toEqual([undefined, 'front', 'economy']);
    } finally {
      navigation.resolve();
      finishFront.resolve();
      await shutdown;
    }
    expect(launch).toHaveBeenCalledOnce();
    expect(browser.close).toHaveBeenCalled();
    await expect(worker.runPage(host, profile, pageIdentity)).rejects.toThrow();
  });

  it('should allow a later request after browser absence', async () => {
    const { browser, createdContexts } = fakeBrowser();
    const launch = vi.fn().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(browser);
    worker = new NewspaperBrowser(launch);
    await expect(worker.runPage(host, profile, pageIdentity)).rejects.toThrow();
    expect(await worker.runPage(host, profile, pageIdentity)).toBe(createdContexts[0].page);
  });

  it('should release idle processes and launch again on the next batch', async () => {
    vi.useFakeTimers();
    const first = fakeBrowser();
    const next = fakeBrowser();
    worker = new NewspaperBrowser(vi.fn().mockResolvedValueOnce(first.browser).mockResolvedValue(next.browser));
    await worker.runPage(host, profile, pageIdentity);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(first.browser.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(first.browser.close).toHaveBeenCalled();
    expect(await worker.runPage(host, profile, pageIdentity)).toBe(next.createdContexts[0].page);
  });

  it('should recover after an idle browser close fails', async () => {
    vi.useFakeTimers();
    const first = fakeBrowser();
    const next = fakeBrowser();
    vi.mocked(first.browser.close).mockRejectedValueOnce(new Error('Browser disconnected'));
    worker = new NewspaperBrowser(vi.fn().mockResolvedValueOnce(first.browser).mockResolvedValue(next.browser));
    await worker.runPage(host, profile, pageIdentity);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await worker.runPage(host, profile, pageIdentity)).toBe(next.createdContexts[0].page);
  });
});
