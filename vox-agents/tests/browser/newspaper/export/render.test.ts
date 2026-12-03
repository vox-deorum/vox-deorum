/** Exercise real layout, scrolling, votes, and bounded DDS capture with installed browsers. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, copyFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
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

const fixtures = fileURLToPath(new URL('../../../../newspaper/fixtures/', import.meta.url));

/** Wait for one mounted paper and its fonts and illustrations to settle before measuring. */
async function waitForPaper(page: Page, issueId?: string): Promise<void> {
  await page.locator(issueId ? `#reader-root[data-issue-id="${issueId}"]` : '#reader-root[data-issue-id]').waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('#reader-root img'))
    .every(image => image.complete && image.naturalWidth > 0));
}

describe.skipIf(!existsSync(path.join(readerDirectory, 'index.html')))('newspaper browser integration', () => {
  let browser: Browser | undefined;
  let unavailable: string | undefined;
  let host: Awaited<ReturnType<typeof startNewspaperHost>>;
  let directory: string;
  let assetsHash: string;

  beforeAll(async () => {
    try { browser = await launchInstalledBrowser(); }
    catch (error) { unavailable = String(error); }
    host = await startNewspaperHost({ fixtureDirectory: fixtures });
    directory = await mkdtemp(path.join(tmpdir(), 'vd-newspaper-render-'));
    assetsHash = await hashReaderAssets(readerDirectory);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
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

  it('should scroll the whole paper together, retain votes and scroll, and preserve export geometry', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-ordinary.json'), 'utf8')));
    issue.items[0].body.push([{
      type: 'link',
      text: 'Inspect the overseas harbour returns and the merchants trading between our cities. '.repeat(8),
      target: { type: 'screen', screen: 'trade' },
    }]);
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.route('**/newspaper/fixtures/steam-press-broadsheet-ordinary.json', route => route.fulfill({ json: issue }));
      await page.goto(`${host.url}/newspaper/?fixture=steam-press-broadsheet-ordinary`);
      await waitForPaper(page, issue.issueId);
      const firstTab = page.locator('[role=tab]').first();
      const secondTab = page.locator('[role=tab]').nth(1);
      const votes = page.locator('[data-vd-region=page]:not([hidden]) [data-vd-vote-value=up]');
      const item = await votes.first().getAttribute('data-vd-vote-item');
      await votes.first().click();
      expect(await votes.first().getAttribute('aria-pressed')).toBe('true');
      await secondTab.click();
      const sectionVote = votes.first();
      expect(await sectionVote.getAttribute('data-vd-vote-item')).not.toBe(item);
      expect(await sectionVote.getAttribute('aria-pressed')).toBe('false');
      await sectionVote.click();
      await firstTab.click();
      expect(await votes.first().getAttribute('aria-pressed')).toBe('true');
      const paper = page.locator('[data-publication-design]');
      const newspaperParts = paper.locator('.vd-masthead, .vd-tabs, .vd-page:not([hidden]) .vd-headline');
      /** Read their vertical positions relative to the browser window. */
      const positions = () => newspaperParts.evaluateAll(parts => parts.map(part => part.getBoundingClientRect().top));
      const viewport = paper.locator('.vd-reader-viewport');
      await viewport.evaluate(element => { element.scrollTop = 0; });
      await paper.locator('.vd-masthead').hover();
      const before = await positions();
      await page.mouse.wheel(0, 120);
      await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBe(120);
      expect(await positions()).toEqual(before.map(top => top - 120));
      // Click without Playwright scrolling the tabs back into view first.
      await secondTab.evaluate((tab: HTMLButtonElement) => tab.click());
      await firstTab.evaluate((tab: HTMLButtonElement) => tab.click());
      expect(await viewport.evaluate(element => element.scrollTop)).toBe(120);
      const interactive = await page.locator('[data-vd-region=page]:not([hidden]) .vd-inline-link').evaluateAll(elements => elements.map(element => Array.from(element.getClientRects(), rect => ({ width: rect.width, height: rect.height }))));
      expect(interactive.some(rects => rects.length > 1)).toBe(true);
      await page.goto(`${host.url}/newspaper/export.html`);
      await page.evaluate(async ({ issue, profile }) => {
        await (window as any).voxDeorumNewspaperExport.mount(issue, profile);
      }, { issue, profile: defaultRenderProfile });
      const exported = await page.locator('[data-vd-region=page]:not([hidden]) .vd-inline-link').evaluateAll(elements => elements.map(element => Array.from(element.getClientRects(), rect => ({ width: rect.width, height: rect.height }))));
      expect(exported).toEqual(interactive);
      const measurement = await page.evaluate(() => window.voxDeorumNewspaperExport!.measurePage());
      expect(measurement.actions.some(action => action.rects.length > 1)).toBe(true);
      expect(measurement.capture.size.height).toBeGreaterThan(defaultRenderProfile.viewportHeight);
      expect(measurement.voteSlots.length).toBeGreaterThan(0);
      const exportVote = page.locator('[data-vd-region=page]:not([hidden]) .vd-vote-icon').first();
      expect(await exportVote.isVisible()).toBe(false);
      await page.evaluate(async ({ issue, profile }) => {
        document.getElementById('newspaper-export-root')!.setAttribute('data-preview-screenshot', '');
        await window.voxDeorumNewspaperExport!.mount(issue, profile);
      }, { issue, profile: defaultRenderProfile });
      expect(await exportVote.isVisible()).toBe(true);
      expect(await exportVote.evaluate((icon: HTMLImageElement) => icon.naturalWidth)).toBeGreaterThan(0);
      const previewMeasurement = await page.evaluate(() => window.voxDeorumNewspaperExport!.measurePage());
      expect(previewMeasurement.capture).toEqual(measurement.capture);
      expect(previewMeasurement.voteSlots).toEqual(measurement.voteSlots);
      expect(previewMeasurement.actions.map(({ action, rects }) => ({ action, rects })))
        .toEqual(measurement.actions.map(({ action, rects }) => ({ action, rects })));
    } finally { await page.close(); }
  }, 60_000);

  it('should reflow every fixture without overflow and keep export links at the reader positions', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      for (const width of [360, 600, 900, 1200, 600.5]) {
        for (const fixture of ['steam-press-broadsheet-ordinary', 'steam-press-broadsheet-breaking', 'steam-press-broadsheet-analysis', 'endless-scroll-ordinary']) {
          const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, `${fixture}.json`), 'utf8')));
          await page.goto(`${host.url}/newspaper/?fixture=${fixture}`);
          await waitForPaper(page, issue.issueId);
          await page.locator('#reader-root').evaluate((root, width) => {
            root.style.cssText = `flex:0 0 auto;width:${width}px;padding:0;`;
          }, width);
          await page.waitForFunction(width => Math.abs(document.querySelector('.vd-publication')!.getBoundingClientRect().width - width) < 0.01, width);
          const interactive = [];
          for (const section of issue.pages) {
            await page.locator(`[role=tab][data-vd-page-id="${section.id}"]`).click();
            const measured = await page.locator('[data-vd-region=page]:not([hidden])').evaluate(region => {
              const origin = region.getBoundingClientRect();
              return { overflow: region.scrollWidth > region.clientWidth, links: Array.from(region.querySelectorAll('.vd-inline-link'), element => Array.from(element.getClientRects(), rect => ({
                x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height,
              }))) };
            });
            expect(measured.overflow, `${fixture}/${section.id} at ${width}`).toBe(false);
            interactive.push(measured.links);
          }
          await page.goto(`${host.url}/newspaper/export.html`);
          await page.evaluate(async ({ issue, profile }) => (window as any).voxDeorumNewspaperExport.mount(issue, profile), {
            issue, profile: { ...defaultRenderProfile, paperWidth: width },
          });
          for (const [index, section] of issue.pages.entries()) {
            const measured = await page.evaluate(async pageId => {
              const bridge = (window as any).voxDeorumNewspaperExport;
              await bridge.selectPage(pageId);
              return bridge.measurePage();
            }, section.id);
            const exported = await page.locator('[data-vd-region=page]:not([hidden])').evaluate(region => {
              const origin = region.getBoundingClientRect();
              return Array.from(region.querySelectorAll('.vd-inline-link'), element => Array.from(element.getClientRects(), rect => ({
                x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height,
              })));
            });
            expect(exported, `${fixture}/${section.id} at ${width}`).toEqual(interactive[index]);
            expect(measured.capture.size.width).toBe(width);
            for (const rect of [...measured.actions.flatMap((action: any) => action.rects), ...measured.voteSlots.map((slot: any) => slot.rect)]) {
              expect(rect.x).toBeGreaterThanOrEqual(0);
              expect(rect.y).toBeGreaterThanOrEqual(0);
              expect(rect.x + rect.width).toBeLessThanOrEqual(width + 0.01);
              expect(rect.y + rect.height).toBeLessThanOrEqual(measured.capture.size.height + 0.01);
            }
            const overflow = await page.locator('[data-vd-region=page]:not([hidden])').evaluate(region => region.scrollWidth > region.clientWidth);
            expect(overflow, `export ${fixture}/${section.id} at ${width}`).toBe(false);
          }
          const header = await page.evaluate(() => (window as any).voxDeorumNewspaperExport.measureHeader());
          for (const tab of header.tabs) expect(tab.rect.x + tab.rect.width).toBeLessThanOrEqual(width + 0.01);
        }
      }
    } finally { await page.close(); }
  }, 180_000);

  it('should let mockups select concrete layouts and show full pages with distinct articles', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    try {
      await page.goto(`${host.url}/newspaper/`);
      for (const [design, layout, frontCount, sectionCount] of [
        ['steam-press-broadsheet', 'broadsheet', 4, 2],
        ['steam-press-broadsheet', 'war-edition', 5, 3],
        ['steam-press-broadsheet', 'dispatch', 5, 3],
        ['endless-scroll', 'feed', 4, 2],
      ] as const) {
        await page.locator('#preview-design').selectOption(design);
        await page.locator('#preview-layout').selectOption(layout);
        await waitForPaper(page, `preview-${design}-${layout}`);
        const sections = await page.locator('[data-vd-region=page]').evaluateAll(nodes =>
          nodes.map(node => Array.from(node.querySelectorAll('.vd-story'), story => story.getAttribute('data-item-id')))
        );
        expect(sections.map(items => items.length)).toEqual([frontCount, sectionCount]);
        expect(new Set(sections.flat()).size).toBe(frontCount + sectionCount);
        expect(await page.locator('.vd-story--lead').count()).toBe(frontCount === 5 ? 2 : 0);
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should resize the default reader in place while retaining votes and the selected page', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    try {
      await page.goto(`${host.url}/newspaper/?fixture=steam-press-broadsheet-ordinary`);
      await waitForPaper(page);
      const secondTab = page.locator('[role=tab]').nth(1);
      await secondTab.click();
      const pageId = await secondTab.getAttribute('data-vd-page-id');
      const vote = page.locator('[data-vd-region=page]:not([hidden]) [data-vd-vote-value=up]').first();
      await vote.click();
      for (const width of [360, 361, 600, 900, 1400]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction(width => {
          const root = document.querySelector('#reader-root')!;
          const publication = document.querySelector('.vd-publication')!;
          const style = getComputedStyle(root);
          const available = root.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return Math.abs(publication.getBoundingClientRect().width - Math.min(1200, available)) < 0.01;
        }, width);
        expect(await secondTab.getAttribute('aria-selected')).toBe('true');
        expect(await vote.getAttribute('aria-pressed')).toBe('true');
        expect(await page.locator('[data-vd-region=page]:not([hidden])').getAttribute('data-vd-page-id')).toBe(pageId);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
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
      for (const displayScale of [1, 1.2, 1.5, 2]) {
        const measured = await page.evaluate(async ({ issue, profile }) => {
          const bridge = (window as any).voxDeorumNewspaperExport;
          await bridge.mount(issue, profile);
          const result = await bridge.measurePage();
          return { capture: result.capture, actions: result.actions.map(({ actionId, ...action }: any) => action), voteSlots: result.voteSlots };
        }, { issue, profile: { ...defaultRenderProfile, paperWidth: 600.5, displayScale } });
        baseline ??= measured;
        expect(measured).toEqual(baseline);
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should retain votes cast while fixture media is still loading', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    let releaseFonts!: () => void;
    const fontsReady = new Promise<void>(resolve => { releaseFonts = resolve; });
    try {
      await page.route('**/*.ttf', async route => { await fontsReady; await route.continue(); });
      await page.goto(`${host.url}/newspaper/?fixture=steam-press-broadsheet-ordinary`, { waitUntil: 'domcontentloaded' });
      const vote = page.locator('[data-vd-region=page]:not([hidden]) [data-vd-vote-value=up]').first();
      await vote.waitFor({ state: 'attached' });
      const itemId = await vote.getAttribute('data-vd-vote-item');
      await vote.evaluate(element => (element as HTMLElement).click());
      releaseFonts();
      await page.waitForLoadState('networkidle');
      const mounted = page.locator(`#reader-root[data-issue-id] [data-vd-vote-item="${itemId}"][data-vd-vote-value=up]`);
      expect(await mounted.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-pressed'))))
        .toEqual(['true']);
    } finally { releaseFonts(); await page.close(); }
  }, 60_000);

  it('should keep long tabs inside the captured header and preserve the reader through icon captures', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-ordinary.json'), 'utf8')));
      issue.pages = Array.from({ length: 6 }, (_, index) => ({
        ...issue.pages[0], id: `section-${index}`, label: `Section ${index} with a lengthy descriptive label`,
        itemIds: issue.items.slice(index, index < 5 ? index + 1 : undefined).map(item => item.id),
      }));
      issue.pages[0].label = 'Unbroken'.repeat(30);
      await page.goto(`${host.url}/newspaper/export.html`);
      const result = await page.evaluate(async ({ issue, profile }) => {
        const bridge = (window as any).voxDeorumNewspaperExport;
        await bridge.mount(issue, profile);
        const header = await bridge.measureHeader();
        await bridge.mountVoteIcon('vote-broadsheet-up-neutral');
        await bridge.mountVoteIcon('vote-broadsheet-up-selected');
        await bridge.selectPage(issue.pages[1].id);
        const measured = await bridge.measurePage();
        const afterIcons = await bridge.measureHeader();
        bridge.dispose();
        const root = document.getElementById('newspaper-export-root')!;
        return { header, afterIcons, activePageId: measured.region.pageId, empty: root.childElementCount === 0,
          mounted: root.classList.contains('vd-newspaper') };
      }, { issue, profile: { ...defaultRenderProfile, textScale: 3 } });
      expect(result.header.tabs).toHaveLength(6);
      for (const tab of result.header.tabs) {
        expect(tab.rect.x).toBeGreaterThanOrEqual(0);
        expect(tab.rect.x + tab.rect.width).toBeLessThanOrEqual(result.header.capture.size.width);
        expect(tab.rect.y + tab.rect.height).toBeLessThanOrEqual(result.header.capture.size.height);
      }
      expect(result.afterIcons.capture).toEqual(result.header.capture);
      expect(result.activePageId).toBe(issue.pages[1].id);
      expect(result.empty).toBe(true);
      expect(result.mounted).toBe(false);
    } finally { await page.close(); }
  }, 60_000);

  it('should reproduce the lossless browser pixels across fractional-width strips', async context => {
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
        const source = await page.screenshot({ type: 'png', fullPage: true, clip: {
          x: measured.capture.origin.x, y: measured.capture.origin.y,
          width: region.strips[0].pixelWidth / profile.rasterScale, height: measured.capture.size.height,
        } });
        const stitched: Buffer[] = [];
        for (const strip of region.strips) {
          const bytes = await readFile(path.join(directory, strip.fileName));
          totalBytes += bytes.length;
          expect(validateDds(bytes, strip.pixelWidth, strip.pixelHeight).format).toBe('B8G8R8A8_UNORM');
          const visibleRows = Math.round(strip.visibleHeight * profile.rasterScale);
          stitched.push(bytes.subarray(128, 128 + strip.pixelWidth * visibleRows * 4));
          await copyFile(path.join(directory, strip.fileName), path.join(artifactDirectory, strip.fileName));
        }
        const expectedPixels = (await encodeBgraDds(source, region.strips[0].pixelWidth,
          Math.round(measured.capture.size.height * profile.rasterScale))).subarray(128);
        const actualPixels = Buffer.concat(stitched);
        expect(actualPixels.length).toBe(expectedPixels.length);
        // Independent Chromium paints can vary image interpolation by one channel value.
        let maxDifference = 0;
        for (let index = 0; index < actualPixels.length; index++) maxDifference = Math.max(maxDifference, Math.abs(actualPixels[index] - expectedPixels[index]));
        expect(maxDifference).toBeLessThanOrEqual(1);
      }
      await page.evaluate(async pageId => (window as any).voxDeorumNewspaperExport.selectPage(pageId), issue.pages[0].id);
      const firstPage = await page.evaluate(() => (window as any).voxDeorumNewspaperExport.measurePage());
      await page.screenshot({ path: path.join(artifactDirectory, 'reader-600.png'), type: 'png', fullPage: true, clip: {
        x: 0, y: 0, width: profile.paperWidth, height: firstPage.capture.origin.y + firstPage.capture.size.height,
      } });
      await writeFile(path.join(artifactDirectory, 'baseline.json'), JSON.stringify({ profile, durationMs: Math.round(durationMs), regionDdsBytes: totalBytes, bundle }, null, 2));
    } finally { await page.close(); }
  }, 120_000);

  it.skipIf(!existsSync(texconvExecutablePath))('should match Playwright capture pixels and the texconv BGRA file', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const profile = defaultRenderProfile;
    const issue = JSON.parse(await readFile(path.join(readerDirectory, 'sample.json'), 'utf8'));
    const page = await browser.newPage({ viewport: { width: profile.viewportWidth, height: profile.viewportHeight }, deviceScaleFactor: profile.rasterScale });
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      const clip = await page.evaluate(async ({ issue, profile }) => {
        const bridge = (window as any).voxDeorumNewspaperExport;
        await bridge.mount(issue, profile);
        const { capture } = await bridge.measurePage();
        const { clip } = capture.strips[0];
        return { x: capture.origin.x + clip.x, y: capture.origin.y + clip.y, width: clip.width, height: clip.height };
      }, { issue, profile });
      const cdp = await page.context().newCDPSession(page);
      const css = await cdp.send('Page.captureScreenshot', {
        format: 'png', optimizeForSpeed: true, captureBeyondViewport: true, clip: { ...clip, scale: 1 },
      });
      const cssPng = Buffer.from(css.data, 'base64');
      expect([cssPng.readUInt32BE(16), cssPng.readUInt32BE(20)]).toEqual([Math.round(clip.width), Math.round(clip.height)]);
      const capture = await cdp.send('Page.captureScreenshot', {
        format: 'png', optimizeForSpeed: true, captureBeyondViewport: true, clip: { ...clip, scale: profile.rasterScale },
      });
      const png = Buffer.from(capture.data, 'base64');
      const expected = await page.screenshot({ type: 'png', fullPage: true, clip });
      const width = Math.round(clip.width * profile.rasterScale);
      const height = Math.round(clip.height * profile.rasterScale);
      const dds = await encodeBgraDds(png, width, height);
      expect(dds.equals(await encodeBgraDds(expected, width, height))).toBe(true);

      const pngPath = path.join(directory, 'texconv-reference.png');
      await writeFile(pngPath, png);
      await promisify(execFile)(texconvExecutablePath, ['-nologo', '-y', '-dx9', '-m', '1', '-f', 'B8G8R8A8_UNORM', '-o', directory, pngPath]);
      expect(dds.equals(await readFile(path.join(directory, 'texconv-reference.dds')))).toBe(true);

      const bc1Path = path.join(directory, 'compressed-strip.dds');
      const bc1 = await convertBc1Dds(png, bc1Path, width, height);
      expect(validateDds(bc1, width, height).format).toBe('BC1_UNORM');
      expect(await readFile(bc1Path)).toEqual(bc1);
      expect(await readdir(directory)).not.toContain('compressed-strip.png');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('should reuse vote icons in a second bundle and capture them again when the paper color changes', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const profile = { ...defaultRenderProfile, rasterScale: 1 };
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(readerDirectory, 'sample.json'), 'utf8')));
    const worker = new NewspaperBrowser();
    try {
      const page = await worker.runPage(host.url, profile, async ({ page }) => page);
      await page.evaluate(() => {
        const bridge = (window as any).voxDeorumNewspaperExport;
        const mountVoteIcon = bridge.mountVoteIcon;
        bridge.iconCaptures = 0;
        /** Count standalone icon mounts without changing captured pixels. */
        bridge.mountVoteIcon = (id: string) => { bridge.iconCaptures++; return mountVoteIcon(id); };
      });
      const first = path.join(directory, 'icons-first');
      const second = path.join(directory, 'icons-second');
      const recolored = path.join(directory, 'icons-recolored');
      const bundle = await renderIssue(worker, host.url, issue, profile, first, { assetsHash });
      await renderIssue(worker, host.url, { ...issue, issueId: 'next-issue' }, profile, second, { assetsHash });
      const icons = [...bundleTextures(bundle).keys()].filter(name => name.startsWith('vote-'));
      expect(icons.length).toBeGreaterThan(0);
      for (const icon of icons) {
        expect((await readFile(path.join(second, icon))).equals(await readFile(path.join(first, icon)))).toBe(true);
      }
      expect(await page.evaluate(() => (window as any).voxDeorumNewspaperExport.iconCaptures)).toBe(icons.length);
      issue.publication.presentation.tokens = { paperColor: '#bbbbff' };
      await renderIssue(worker, host.url, issue, profile, recolored, { assetsHash });
      expect(await page.evaluate(() => (window as any).voxDeorumNewspaperExport.iconCaptures)).toBe(2 * icons.length);
      expect((await readFile(path.join(recolored, icons[0]))).equals(await readFile(path.join(first, icons[0])))).toBe(false);
    } finally {
      await worker.close();
    }
  }, 60_000);

  it('should export bounded complete textures at both raster scales', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = parseIssueDocument(JSON.parse(await readFile(path.join(fixtures, 'steam-press-broadsheet-ordinary.json'), 'utf8')));
    const worker = new NewspaperBrowser();
    try {
      for (const rasterScale of [1, 2]) {
        const output = path.join(directory, `scale-${rasterScale}`);
        const bundle = await renderIssue(worker, host.url, issue, { ...defaultRenderProfile, rasterScale, maxTextureHeight: 512 }, output, { assetsHash });
        expect(bundle.pages).toHaveLength(issue.pages.length);
        const textures = bundleTextures(bundle);
        expect((await readdir(output)).sort()).toEqual([...textures.keys()].sort());
        for (const [name, { width, height }] of textures) {
          const bytes = await readFile(path.join(output, name));
          expect(validateDds(bytes, width, height).format).toBe('B8G8R8A8_UNORM');
          expect(width).toBeLessThanOrEqual(bundle.profile.maxTextureWidth);
          expect(height).toBeLessThanOrEqual(bundle.profile.maxTextureHeight);
        }
      }
    } finally {
      await worker.close();
    }
  }, 120_000);
});
