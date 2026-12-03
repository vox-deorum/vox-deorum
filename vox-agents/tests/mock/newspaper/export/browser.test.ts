/** Verify browser ownership without depending on an installed browser. */
import { describe, it, expect, vi } from 'vitest';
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
  it('should reuse a page, then replace it on settings changes or failed assets', async () => {
    const { browser, createdContexts } = fakeBrowser();
    const worker = new NewspaperBrowser(async () => browser);
    try {
      const first = await worker.runPage(host, profile, pageIdentity);
      expect(await worker.runPage(host, { ...profile }, pageIdentity)).toBe(first);
      const second = await worker.runPage(host, { ...profile, rasterScale: 1 }, pageIdentity);
      expect(second).not.toBe(first);
      const third = await worker.runPage(host, profile, pageIdentity);
      expect(third).not.toBe(second);
      const resized = await worker.runPage(host, { ...profile, viewportWidth: 800 }, pageIdentity);
      expect(resized).not.toBe(third);
      const otherHost = 'http://localhost:5601';
      const moved = await worker.runPage(otherHost, { ...profile, viewportWidth: 800 }, pageIdentity);
      expect(moved).not.toBe(resized);
      await expect(worker.runPage(otherHost, { ...profile, viewportWidth: 800 }, async () => {
        createdContexts.at(-1)!.page.emit('requestfailed', { url: () => `${otherHost}/missing-image` });
      })).rejects.toThrow();
      expect(await worker.runPage(otherHost, { ...profile, viewportWidth: 800 }, pageIdentity)).not.toBe(moved);
    } finally {
      await worker.close();
    }
    for (const context of createdContexts.slice(0, -1)) expect(context.close).toHaveBeenCalledOnce();
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it('should keep a healthy page during warmup and replace a crashed page before reuse', async () => {
    const { browser, createdContexts } = fakeBrowser();
    const worker = new NewspaperBrowser(async () => browser);
    try {
      const first = await worker.runPage(host, profile, pageIdentity);
      await worker.warm(host, { ...profile, rasterScale: 1 });
      expect(await worker.runPage(host, profile, pageIdentity)).toBe(first);
      createdContexts[0].page.emit('crash');
      const second = await worker.runPage(host, profile, pageIdentity);
      expect(second).not.toBe(first);
      createdContexts[1].page.emit('crash');
      await worker.warm(host, profile);
      expect(createdContexts).toHaveLength(3);
      expect(await worker.runPage(host, profile, pageIdentity)).toBe(createdContexts[2].page);
    } finally {
      await worker.close();
    }
  });

  it('should share a process within a batch and wait for accepted work during shutdown', async () => {
    const { browser, goto } = fakeBrowser();
    const launch = vi.fn(async () => browser);
    const worker = new NewspaperBrowser(launch);
    const navigation = deferred();
    goto.mockReturnValueOnce(navigation.promise);
    const order: number[] = [];
    const warming = worker.warm(host, profile);
    const first = worker.runPage(host, profile, async () => { order.push(1); return 1; });
    const second = worker.runPage(host, profile, async () => { order.push(2); return 2; });
    const shutdown = worker.close();
    try {
      await vi.waitFor(() => expect(goto).toHaveBeenCalledOnce());
      expect(order).toEqual([]);
      expect(browser.close).not.toHaveBeenCalled();
    } finally {
      navigation.resolve();
      await shutdown;
    }
    expect(await Promise.all([warming, first, second])).toEqual([undefined, 1, 2]);
    expect(order).toEqual([1, 2]);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(browser.close).toHaveBeenCalledTimes(1);
    await expect(worker.runPage(host, profile, pageIdentity)).rejects.toThrow();
  });

  it('should allow a later request after browser absence or an export failure', async () => {
    const { browser } = fakeBrowser();
    const launch = vi.fn().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(browser);
    const worker = new NewspaperBrowser(launch);
    await expect(worker.runPage(host, profile, pageIdentity)).rejects.toThrow();
    await expect(worker.runPage(host, profile, async () => { throw new Error('Bad layout'); })).rejects.toThrow();
    expect(await worker.runPage(host, profile, pageIdentity)).toBeDefined();
    await worker.close();
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it('should release idle processes and launch again on the next batch', async () => {
    vi.useFakeTimers();
    const { browser } = fakeBrowser();
    const launch = vi.fn(async () => browser);
    const worker = new NewspaperBrowser(launch, 20);
    try {
      await worker.runPage(host, profile, pageIdentity);
      await vi.advanceTimersByTimeAsync(25);
      expect(browser.close).toHaveBeenCalledTimes(1);
      await worker.runPage(host, profile, pageIdentity);
      expect(launch).toHaveBeenCalledTimes(2);
    } finally {
      await worker.close();
      vi.useRealTimers();
    }
  });

  it('should recover after an idle browser close fails', async () => {
    vi.useFakeTimers();
    const { browser } = fakeBrowser();
    vi.mocked(browser.close).mockRejectedValueOnce(new Error('Browser disconnected'));
    const worker = new NewspaperBrowser(async () => browser, 20);
    try {
      await worker.runPage(host, profile, pageIdentity);
      await vi.advanceTimersByTimeAsync(25);
      expect(await worker.runPage(host, profile, pageIdentity)).toBeDefined();
    } finally {
      await worker.close();
      vi.useRealTimers();
    }
  });
});
