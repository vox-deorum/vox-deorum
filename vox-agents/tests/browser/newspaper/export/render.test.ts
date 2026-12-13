/** Exercise real layout, scrolling, votes, and bounded DDS capture with installed browsers. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, copyFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, CDPSession, Page } from 'playwright-core';
import type { IssueDocument } from '../../../../src/newspaper/contracts/issue.js';
import type { Rect, RenderProfile, Size } from '../../../../src/newspaper/contracts/render.js';
import { launchInstalledBrowser, NewspaperBrowser } from '../../../../src/newspaper/export/browser.js';
import { startNewspaperHost, readerDirectory } from '../../../../src/newspaper/export/http.js';
import { hashReaderAssets } from '../../../../src/newspaper/export/cache.js';
import { renderIssue } from '../../../../src/newspaper/export/render.js';
import { defaultRenderProfile } from '../../../../src/newspaper/renderer/layout.js';
import { convertBc1Dds, encodeBgraDds, texconvExecutablePath, validateDds } from '../../../../src/newspaper/export/dds.js';
import { bundleTextures } from '../../../../src/newspaper/export/bundle-assets.js';
import { parseIssueDocument } from '../../../../src/newspaper/renderer/validation.js';
import { ReplaySession } from '../../../../src/newspaper/replay/session.js';
import { mountReplayRoutes } from '../../../../src/newspaper/replay/http.js';
import { createReplayRecording } from '../../../helpers/newspaper-replay.js';
import { deferred } from '../../../helpers/deferred.js';

const fixtures = fileURLToPath(new URL('../../../../newspaper/fixtures/', import.meta.url));
const activeSection = '[data-vd-region=page]:not([hidden])';

/** Wait for one mounted paper and its fonts and illustrations to settle before measuring. */
async function waitForPaper(page: Page, issueId: string): Promise<void> {
  await page.locator(`#reader-root[data-issue-id="${issueId}"]`).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('#reader-root img'))
    .every(image => image.complete && image.naturalWidth > 0));
}

/** Capture one strip clip at raster size exactly as the exporter does. */
async function captureVisibleStrip(cdp: CDPSession, origin: { x: number; y: number }, start: number,
  pixelWidth: number, visibleHeight: number, profile: RenderProfile): Promise<Buffer> {
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png', optimizeForSpeed: true, captureBeyondViewport: true,
    clip: { x: origin.x, y: origin.y + start, width: pixelWidth / profile.rasterScale, height: visibleHeight, scale: profile.rasterScale },
  });
  return (await encodeBgraDds(Buffer.from(data, 'base64'), pixelWidth, Math.round(visibleHeight * profile.rasterScale))).subarray(128);
}

/** Keep each click target inside the captured region. */
function expectInside(rect: Rect, { width, height }: Size): void {
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(width);
  expect(rect.y + rect.height).toBeLessThanOrEqual(height);
}

/** Compare the export hit map against the browser's visible section at the same paper width. */
async function expectExportGeometry(page: Page, hostUrl: string, issue: IssueDocument) {
  const section = page.locator(activeSection);
  const reader = await section.evaluate(region => {
    const origin = region.getBoundingClientRect();
    return {
      width: origin.width,
      overflow: region.scrollWidth > region.clientWidth,
      actions: Array.from(region.querySelectorAll('[data-vd-action-id]'), element => Array.from(element.getClientRects())
        .filter(rect => rect.width > 0 && rect.height > 0)
        .map(rect => ({ x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height })))
        .filter(rects => rects.length > 0),
    };
  });
  expect(reader.overflow).toBe(false);
  expect(reader.actions.length).toBeGreaterThan(0);
  await page.goto(`${hostUrl}/newspaper/export.html`);
  const { mounted, ready, measured } = await page.evaluate(async ({ issue, profile }) => {
    const bridge = window.voxDeorumNewspaperExport!;
    const mounted = await bridge.mount(issue, profile);
    return { mounted: mounted === undefined, ready: document.documentElement.dataset.newspaperExport, measured: await bridge.measurePage() };
  }, { issue, profile: { ...defaultRenderProfile, paperWidth: reader.width } });
  // Mounting only signals readiness; it returns no issue metadata.
  expect(mounted).toBe(true);
  expect(ready).toBe('ready');
  expect(measured.capture.size.width).toBe(reader.width);
  expect(measured.actions.map(action => action.rects)).toEqual(reader.actions);
  expect(measured.voteSlots.length).toBeGreaterThan(0);
  expect(await section.evaluate(region => region.scrollWidth > region.clientWidth)).toBe(false);
  for (const { rects } of measured.actions) for (const rect of rects) expectInside(rect, measured.capture.size);
  for (const { rect } of measured.voteSlots) expectInside(rect, measured.capture.size);
  return measured;
}

describe.skipIf(!existsSync(path.join(readerDirectory, 'index.html')))('newspaper browser integration', () => {
  let browser: Browser | undefined;
  let worker: NewspaperBrowser;
  let unavailable: string | undefined;
  let host: Awaited<ReturnType<typeof startNewspaperHost>>;
  let directory: string;
  let assetsHash: string;

  beforeAll(async () => {
    try {
      const launched = await launchInstalledBrowser();
      browser = launched;
      worker = new NewspaperBrowser(async () => launched);
    } catch (error) { unavailable = String(error); }
    host = await startNewspaperHost({ fixtureDirectory: fixtures });
    directory = await mkdtemp(path.join(tmpdir(), 'vd-newspaper-render-'));
    assetsHash = await hashReaderAssets(readerDirectory);
  }, 60_000);

  afterAll(async () => {
    await worker?.close();
    if (browser?.isConnected()) await browser.close();
    await host?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('should inspect recording evidence and source references when fixture loading fails and no issue exists', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const recording = await createReplayRecording();
    const session = new ReplaySession();
    await session.configure({
      databasePath: recording.filename, receiverPlayerID: 0, fromTurn: 10, toTurn: 18,
      publicationInterval: 5, comparisonTurns: 5, publicationEnabled: false,
    });
    const replayHost = await startNewspaperHost({
      /** Host the real replay parser and session alongside the compiled application shell. */
      mountApplicationRoutes: app => mountReplayRoutes(app, () => session),
    });
    const page = await browser.newPage();
    try {
      await page.route('**/newspaper/fixtures/*.json', route => route.fulfill({ status: 404, body: '{}' }));
      /** Show lifecycle flags returned by the evidence API alongside the recorded rows. */
      await page.route('**/api/newspaper/replay/evidence', async route => {
        const response = await route.fetch();
        const result = await response.json();
        result.evidence.limitations = ['cityLifecycleUnresolved', 'cityLifecycleOrderUnknown'];
        await route.fulfill({ response, json: result });
      });
      await page.goto(`${replayHost.url}/newspaper/?fixture=steam-press-broadsheet-ordinary`);
      await page.locator('#preview-error:visible').waitFor();
      await page.getByRole('button', { name: 'Recorded', exact: true }).click();
      await page.locator('#replay-diagnostics > summary').click();
      await page.locator('[data-replay=inspect]:enabled').waitFor();
      await page.locator('[data-replay=inspect]').click();
      const players = page.locator('#evidence-view details').filter({ hasText: /^Players \(/ });
      await players.locator('summary').click();
      const observations = JSON.parse((await players.locator('pre').textContent())!);
      const inspected = observations.find((observation: { source: { id: number } }) => observation.source.id === 3);
      expect(await page.locator('[data-evidence-limitations] li').allTextContents()).toEqual([
        'cityLifecycleUnresolved', 'cityLifecycleOrderUnknown'
      ]);
      expect(inspected.source).toEqual({ table: 'PlayerSummaries', id: 3, turn: 10, createdAt: 1010 });
      expect(inspected.values.OutgoingTradeRoutes).toEqual({ 'Home => Port (Civ1)': { FromGold: 0, ToFood: -1 } });
      expect((await session.getState()).cursor.cutoffTurn).toBeNull();
      await page.locator('#replay-continue').click();
      await page.locator('#replay-generate:enabled').waitFor();
      expect((await session.getState()).cursor.cutoffTurn).toBe(18);
      expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
    } finally {
      await page.close();
      await session.close();
      await replayHost.close();
      await recording.cleanup();
    }
  }, 60_000);

  it('should retain reading state from delayed media through section changes and resizing', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-ordinary.json'), 'utf8')));
    issue.items[0].body.push([{
      type: 'link',
      text: 'Inspect the overseas harbour returns and the merchants trading between our cities. '.repeat(8),
      target: { type: 'screen', screen: 'trade' },
    }]);
    const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
    const fontRequested = deferred();
    const releaseFonts = deferred();
    try {
      await page.route('**/*.ttf', async route => {
        fontRequested.resolve();
        await releaseFonts.promise;
        await route.continue();
      });
      await page.route('**/newspaper/fixtures/steam-press-broadsheet-ordinary.json', route => route.fulfill({ json: issue }));
      await page.goto(`${host.url}/newspaper/?fixture=steam-press-broadsheet-ordinary`, { waitUntil: 'domcontentloaded' });
      const frontTab = page.getByRole('tab', { name: 'Headlines' });
      const abroadTab = page.getByRole('tab', { name: 'Foreign Correspondence' });
      const section = page.locator(activeSection);
      const up = section.locator('[data-vd-vote-value=up]').first();
      const down = section.locator('[data-vd-vote-value=down]').first();
      await fontRequested.promise;
      await up.evaluate((button: HTMLButtonElement) => button.click());
      releaseFonts.resolve();
      await waitForPaper(page, issue.issueId);
      expect(await up.getAttribute('aria-pressed')).toBe('true');

      const viewport = page.locator('.vd-reader-viewport');
      const parts = page.locator('.vd-masthead, .vd-tabs, .vd-page:not([hidden]) .vd-headline');
      /** Read vertical positions to check the masthead, tabs, and stories scroll together. */
      const positions = () => parts.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
      /** Read the current whole-paper scroll offset. */
      const scrollTop = () => viewport.evaluate(element => element.scrollTop);
      await page.locator('.vd-masthead').hover();
      const before = await positions();
      await page.mouse.wheel(0, 120);
      await expect.poll(scrollTop).toBe(120);
      expect(await positions()).toEqual(before.map(top => top - 120));

      // Switch sections without Playwright scrolling the tab bar into view first.
      await abroadTab.evaluate((tab: HTMLButtonElement) => tab.click());
      expect(await scrollTop()).toBe(0);
      expect(await up.getAttribute('aria-pressed')).toBe('false');
      await up.click();
      await viewport.evaluate(element => { element.scrollTop = 80; });
      await frontTab.evaluate((tab: HTMLButtonElement) => tab.click());
      expect(await scrollTop()).toBe(120);
      expect(await up.getAttribute('aria-pressed')).toBe('true');
      await down.click();
      expect(await up.getAttribute('aria-pressed')).toBe('false');
      expect(await down.getAttribute('aria-pressed')).toBe('true');
      await down.click();
      expect(await down.getAttribute('aria-pressed')).toBe('false');

      await abroadTab.evaluate((tab: HTMLButtonElement) => tab.click());
      expect(await scrollTop()).toBe(80);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
      await page.setViewportSize({ width: 1400, height: 720 });
      await expect.poll(async () => (await page.locator('.vd-publication').boundingBox())!.width).toBe(1200);
      expect(await abroadTab.getAttribute('aria-selected')).toBe('true');
      expect(await section.getAttribute('data-vd-page-id')).toBe('abroad');
      expect(await up.getAttribute('aria-pressed')).toBe('true');
      await frontTab.click();
      const measured = await expectExportGeometry(page, host.url, issue);
      expect(measured.actions.some(({ action, rects }) => action.type === 'follow-link'
        && action.target.type === 'screen' && action.target.screen === 'trade' && rects.length > 1)).toBe(true);
      expect(measured.capture.size.height).toBeGreaterThan(720);
      const exportVote = page.locator(activeSection).locator('.vd-vote-icon').first();
      expect(await exportVote.isVisible()).toBe(false);
      await page.evaluate(async ({ issue, profile }) => {
        document.getElementById('newspaper-export-root')!.setAttribute('data-preview-screenshot', '');
        await window.voxDeorumNewspaperExport!.mount(issue, profile);
      }, { issue, profile: defaultRenderProfile });
      expect(await exportVote.isVisible()).toBe(true);
      expect(await exportVote.evaluate((icon: HTMLImageElement) => icon.naturalWidth)).toBeGreaterThan(0);
      const preview = await page.evaluate(() => window.voxDeorumNewspaperExport!.measurePage());
      expect(preview.capture).toEqual(measured.capture);
      expect(preview.voteSlots).toEqual(measured.voteSlots);
      expect(preview.actions.map(({ action, rects }) => ({ action, rects })))
        .toEqual(measured.actions.map(({ action, rects }) => ({ action, rects })));
    } finally { releaseFonts.resolve(); await page.close(); }
  }, 60_000);

  it('should fit the default feed at phone width and export its link hit areas', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'endless-scroll-ordinary.json'), 'utf8')));
    const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
    try {
      await page.goto(`${host.url}/newspaper/?fixture=endless-scroll-ordinary`);
      await waitForPaper(page, issue.issueId);
      const stories = await page.locator(activeSection).locator('.vd-story').evaluateAll(nodes =>
        nodes.map(node => ({ id: node.getAttribute('data-item-id'), top: node.getBoundingClientRect().top }))
      );
      expect(stories.map(story => story.id)).toEqual(['trade', 'paris', 'york', 'reservoir']);
      for (const [index, story] of stories.slice(1).entries()) expect(story.top).toBeGreaterThan(stories[index].top);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
      expect(await page.locator(activeSection).evaluate(region => region.getBoundingClientRect().right)).toBeLessThanOrEqual(360);
      await expectExportGeometry(page, host.url, issue);
    } finally { await page.close(); }
  }, 60_000);

  it('should let mockups select concrete layouts and show full pages with distinct articles', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    try {
      await page.goto(`${host.url}/newspaper/`);
      for (const [design, layout, variant, counts, leads] of [
        ['steam-press-broadsheet', 'broadsheet', 'ordinary', [4, 2], 0],
        ['steam-press-broadsheet', 'war-edition', 'breaking', [5, 3], 2],
        ['steam-press-broadsheet', 'review', 'analysis', [5, 3], 2],
        ['endless-scroll', 'feed', 'ordinary', [4, 2], 0],
      ] as const) {
        await page.locator('#preview-design').selectOption(design);
        await page.locator('#preview-layout').selectOption(layout);
        await waitForPaper(page, `preview-${design}-${layout}`);
        expect(await page.locator('#reader-root').getAttribute('data-publication-design')).toBe(design);
        expect(await page.locator(activeSection).getAttribute('data-layout')).toBe(variant);
        const sections = await page.locator('[data-vd-region=page]').evaluateAll(nodes =>
          nodes.map(node => Array.from(node.querySelectorAll('.vd-story'), story => story.getAttribute('data-item-id')))
        );
        expect(sections.map(items => items.length)).toEqual(counts);
        expect(new Set(sections.flat()).size).toBe(counts[0] + counts[1]);
        expect(await page.locator('.vd-story--lead').count()).toBe(leads);
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should retain canonical capture geometry for each display zoom', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-analysis.json'), 'utf8')));
      await page.goto(`${host.url}/newspaper/export.html`);
      let baseline: unknown;
      for (const displayScale of [1, 2]) {
        const measured = await page.evaluate(async ({ issue, profile }) => {
          const bridge = window.voxDeorumNewspaperExport!;
          await bridge.mount(issue, profile);
          const result = await bridge.measurePage();
          return { capture: result.capture, actions: result.actions.map(({ action, rects }) => ({ action, rects })), voteSlots: result.voteSlots };
        }, { issue, profile: { ...defaultRenderProfile, paperWidth: 600.5, displayScale } });
        baseline ??= measured;
        expect(measured).toEqual(baseline);
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should keep long tabs inside the captured header and preserve the reader when mounting vote icons', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
    try {
      const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-ordinary.json'), 'utf8')));
      issue.pages = Array.from({ length: 6 }, (_, index) => ({
        ...issue.pages[0], id: `section-${index}`, label: `Section ${index} with a lengthy descriptive label`,
        itemIds: issue.items.slice(index, index < 5 ? index + 1 : undefined).map(item => item.id),
      }));
      issue.pages[0].label = 'Unbroken'.repeat(30);
      await page.goto(`${host.url}/newspaper/export.html`);
      const header = await page.evaluate(async ({ issue, profile }) => {
        const bridge = window.voxDeorumNewspaperExport!;
        await bridge.mount(issue, profile);
        return bridge.measureHeader();
      }, { issue, profile: { ...defaultRenderProfile, paperWidth: 360 } });
      expect(header.tabs.map(tab => tab.pageId)).toEqual([
        'section-0', 'section-1', 'section-2', 'section-3', 'section-4', 'section-5',
      ]);
      expect(header.capture.size.width).toBe(360);
      for (const { rect } of header.tabs) expectInside(rect, header.capture.size);
      await page.getByRole('tab').first().press('End');
      const selected = page.locator(activeSection);
      expect(await selected.getAttribute('data-vd-page-id')).toBe('section-5');
      const before = await page.evaluate(() => window.voxDeorumNewspaperExport!.measurePage());
      for (const icon of ['vote-broadsheet-up-neutral', 'vote-broadsheet-up-selected']) {
        await page.evaluate(id => window.voxDeorumNewspaperExport!.mountVoteIcon(id), icon);
      }
      expect(await selected.getAttribute('data-vd-page-id')).toBe('section-5');
      expect(await page.evaluate(() => window.voxDeorumNewspaperExport!.measurePage())).toEqual(before);
      expect(await page.evaluate(() => window.voxDeorumNewspaperExport!.measureHeader())).toEqual(header);
    } finally { await page.close(); }
  }, 60_000);

  it('should preserve visible rows across fractional-width strips', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-ordinary.json'), 'utf8')));
    const profile = { ...defaultRenderProfile, paperWidth: 600.5, rasterScale: 2, maxTextureHeight: 512 };
    const worker = new NewspaperBrowser();
    const started = performance.now();
    const bundle = await renderIssue(worker, host.url, issue, profile, directory, { assetsHash }).finally(() => worker.close());
    expect(bundle.pages.some(page => page.strips.length > 1)).toBe(true);
    const durationMs = performance.now() - started;
    const artifactDirectory = path.resolve('../.tmp/newspaper-responsive');
    await mkdir(artifactDirectory, { recursive: true });
    const page = await browser.newPage({ viewport: { width: profile.viewportWidth, height: profile.viewportHeight }, deviceScaleFactor: profile.rasterScale });
    const cdp = await page.context().newCDPSession(page);
    let totalBytes = 0;
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      await page.evaluate(async ({ issue, profile }) => (window as any).voxDeorumNewspaperExport.mount(issue, profile), { issue, profile });
      for (const region of [bundle.header, ...bundle.pages]) {
        const measured = await page.evaluate(async pageId => {
          const bridge = (window as any).voxDeorumNewspaperExport;
          if (pageId) { await bridge.selectPage(pageId); return bridge.measurePage(); }
          return bridge.measureHeader();
        }, 'pageId' in region ? region.pageId : null);
        // Derive the strip bounds from the measured region and profile, not from the bundle.
        const pixelWidth = Math.ceil(measured.capture.size.width * profile.rasterScale / 4) * 4;
        const maxStripHeight = Math.floor(profile.maxTextureHeight / 4) * 4 / profile.rasterScale;
        const bounds: { start: number; visibleHeight: number }[] = [];
        for (let start = 0; start < measured.capture.size.height; start += maxStripHeight) {
          bounds.push({ start, visibleHeight: Math.min(maxStripHeight, measured.capture.size.height - start) });
        }
        expect(region.strips.map(strip => strip.index)).toEqual(bounds.map((_, index) => index));
        let visibleRows = 0;
        for (const [index, bound] of bounds.entries()) {
          const strip = region.strips[index];
          expect(strip.clip).toEqual({ x: 0, y: bound.start, width: measured.capture.size.width, height: bound.visibleHeight });
          const bytes = await readFile(path.join(directory, strip.fileName));
          totalBytes += bytes.length;
          expect(validateDds(bytes, strip.pixelWidth, strip.pixelHeight).format).toBe('B8G8R8A8_UNORM');
          const rows = Math.round(bound.visibleHeight * profile.rasterScale);
          // A strip clip and a one-shot capture paint the paper grain differently, so recapture
          // the same clip for the reference and require its visible bytes to match exactly.
          const reference = await captureVisibleStrip(cdp, measured.capture.origin, bound.start, pixelWidth, bound.visibleHeight, profile);
          expect(bytes.subarray(128, 128 + pixelWidth * rows * 4)).toEqual(reference);
          visibleRows += rows;
          await copyFile(path.join(directory, strip.fileName), path.join(artifactDirectory, strip.fileName));
        }
        expect(visibleRows).toBe(Math.round(measured.capture.size.height * profile.rasterScale));
      }
      await page.evaluate(async pageId => (window as any).voxDeorumNewspaperExport.selectPage(pageId), issue.pages[0].id);
      const firstPage = await page.evaluate(() => (window as any).voxDeorumNewspaperExport.measurePage());
      await page.screenshot({ path: path.join(artifactDirectory, 'reader-600.png'), type: 'png', fullPage: true, clip: {
        x: 0, y: 0, width: profile.paperWidth, height: firstPage.capture.origin.y + firstPage.capture.size.height,
      } });
      await writeFile(path.join(artifactDirectory, 'baseline.json'), JSON.stringify({ profile, durationMs: Math.round(durationMs), regionDdsBytes: totalBytes, bundle }, null, 2));
    } finally { await page.close(); }
  }, 120_000);

  it.skipIf(!existsSync(texconvExecutablePath))('should match texconv BGRA output and write usable BC1', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const profile = { ...defaultRenderProfile, paperWidth: 600, rasterScale: 2 };
    const issue = JSON.parse(await readFile(path.join(readerDirectory, 'sample.json'), 'utf8'));
    const page = await browser.newPage({ viewport: { width: profile.viewportWidth, height: profile.viewportHeight }, deviceScaleFactor: profile.rasterScale });
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      await page.evaluate(({ issue, profile }) => window.voxDeorumNewspaperExport!.mount(issue, profile), { issue, profile });
      const cdp = await page.context().newCDPSession(page);
      const capture = await cdp.send('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 600, height: 256, scale: 2 },
      });
      const png = Buffer.from(capture.data, 'base64');
      const pngPath = path.join(directory, 'texconv-reference.png');
      await writeFile(pngPath, png);
      await promisify(execFile)(texconvExecutablePath, ['-nologo', '-y', '-dx9', '-m', '1', '-f', 'B8G8R8A8_UNORM', '-o', directory, pngPath]);
      const reference = await readFile(path.join(directory, 'texconv-reference.dds'));
      expect(validateDds(reference, 1200, 512).format).toBe('B8G8R8A8_UNORM');
      expect(await encodeBgraDds(png, 1200, 512)).toEqual(reference);

      const bc1Path = path.join(directory, 'compressed-strip.dds');
      const bc1 = await convertBc1Dds(png, bc1Path, 1200, 512);
      expect(validateDds(bc1, 1200, 512).format).toBe('BC1_UNORM');
      expect(await readFile(bc1Path)).toEqual(bc1);
      expect(await readdir(directory)).not.toContain('compressed-strip.png');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('should reuse vote icons in a second bundle and capture them again when the paper color changes', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const profile = { ...defaultRenderProfile, paperWidth: 600, rasterScale: 1 };
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(readerDirectory, 'sample.json'), 'utf8')));
    const cdp = await worker.runPage(host.url, profile, async ({ cdp }) => cdp);
    const send = vi.spyOn(cdp, 'send');
    /** Count screenshots of the standalone 24-pixel icons, excluding the full-width page strips. */
    const iconCaptures = () => send.mock.calls.filter(([method, params]) => {
      const clip = (params as { clip?: { width: number; height: number } } | undefined)?.clip;
      return method === 'Page.captureScreenshot' && clip?.width === 24 && clip.height === 24;
    }).length;
    try {
      const first = path.join(directory, 'icons-first');
      const second = path.join(directory, 'icons-second');
      const recolored = path.join(directory, 'icons-recolored');
      const icons = [
        'vote-broadsheet-up-neutral.dds', 'vote-broadsheet-up-selected.dds',
        'vote-broadsheet-down-neutral.dds', 'vote-broadsheet-down-selected.dds',
      ];
      await renderIssue(worker, host.url, issue, profile, first, { assetsHash });
      expect(iconCaptures()).toBe(4);
      send.mockClear();
      await renderIssue(worker, host.url, { ...issue, issueId: 'next-issue' }, profile, second, { assetsHash });
      for (const icon of icons) {
        expect(await readFile(path.join(second, icon))).toEqual(await readFile(path.join(first, icon)));
      }
      expect(iconCaptures()).toBe(0);
      issue.publication.presentation.tokens = { paperColor: '#bbbbff' };
      await renderIssue(worker, host.url, issue, profile, recolored, { assetsHash });
      expect(iconCaptures()).toBe(4);
      expect(await readFile(path.join(recolored, icons[0]))).not.toEqual(await readFile(path.join(first, icons[0])));
    } finally {
      send.mockRestore();
    }
  }, 60_000);

  it('should export bounded complete textures at both raster scales', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-ordinary.json'), 'utf8')));
    for (const [rasterScale, paperPixels] of [[1, 600], [2, 1200]]) {
      const output = path.join(directory, `scale-${rasterScale}`);
      const profile = { ...defaultRenderProfile, paperWidth: 600, rasterScale, maxTextureHeight: 512 };
      const bundle = await renderIssue(worker, host.url, issue, profile, output, { assetsHash });
      expect(bundle.pages.map(section => section.pageId)).toEqual(['headlines', 'abroad']);
      expect(bundle.header.strips[0].fileName).toBe('header-0.dds');
      expect(bundle.pages[0].strips.length).toBeGreaterThan(1);
      for (const region of [bundle.header, ...bundle.pages]) {
        let y = 0;
        for (const [index, strip] of region.strips.entries()) {
          expect(strip.index).toBe(index);
          expect(strip.clip).toEqual({ x: 0, y, width: 600, height: strip.visibleHeight });
          expect(strip.pixelWidth).toBe(paperPixels);
          y += strip.visibleHeight;
        }
        expect(y).toBe(region.height);
      }
      const textures = bundleTextures(bundle);
      expect((await readdir(output)).sort()).toEqual([...textures.keys()].sort());
      for (const [name, { width, height }] of textures) {
        const bytes = await readFile(path.join(output, name));
        expect(validateDds(bytes, width, height).format).toBe('B8G8R8A8_UNORM');
        expect(width).toBeLessThanOrEqual(paperPixels);
        expect(height).toBeLessThanOrEqual(512);
      }
    }
  }, 120_000);
});
