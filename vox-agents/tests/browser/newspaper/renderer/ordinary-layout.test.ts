/** Check ordinary page geometry for varied story counts and lengths in the real browser reader. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import type { IssueDocument, IssueItem } from '../../../../src/newspaper/contracts/issue.js';
import type { RendererFamily } from '../../../../src/newspaper/contracts/design.js';
import { defaultRenderProfile } from '../../../../src/newspaper/renderer/layout.js';
import { launchInstalledBrowser } from '../../../../src/newspaper/export/browser.js';
import { startNewspaperHost, readerDirectory } from '../../../../src/newspaper/export/http.js';
import { createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

/** One rendered story, relative to its story list. */
interface StoryBox {
  id: string;
  left: number;
  right: number;
  top: number;
  contentBottom: number;
}

/** Story geometry for the visible page. */
interface StoryLayout {
  width: number;
  overflow: boolean;
  stories: StoryBox[];
}

/** Largest gap allowed between one story's end and the next story below it: the separator margin plus rounding. */
const separatorAllowance = 32;

/** Build one story whose body repeats a sentence the requested number of times. */
function createStory(id: string, sentences: number): IssueItem {
  const sentence = ' Recorded figures moved between the two observations, and the provincial account notes the change.';
  return {
    id, tags: [], seriesKeys: [],
    headline: [{ type: 'text', text: `Report ${id}` }],
    body: [[
      { type: 'text', text: 'Reports from ' },
      { type: 'link', text: 'Babylon', target: { type: 'civilization', civilizationId: '6' } },
      { type: 'text', text: sentence.repeat(sentences) },
    ]],
  };
}

/** Design ids that carry each renderer family. The one stock broadsheet sets its own columns, so a custom id shows the family's layout. */
const designIds: Record<RendererFamily, string> = { inscription: 'forum-bronze', broadsheet: 'civic-chronicle', feed: 'endless-scroll', folio: 'winged-sun-papyrus' };

/** Historical formats that use paired rows in ordinary editions. */
const pairedDesigns = ['hawkers-handbill', 'quayside-ledger', 'telegram-form', 'cuneiform-tablet', 'bound-palm-leaves', 'courier-slips'] as const;

/** Build a one-page ordinary issue whose stories have the given lengths. */
function createOrdinaryIssue(sentences: number[], family: RendererFamily = 'broadsheet'): IssueDocument {
  const issue = createNewspaperIssue();
  issue.publication = { title: 'The Civic Chronicle', designId: designIds[family], designVersion: '1', presentation: { schemaVersion: 1, rendererFamily: family } };
  issue.items = sentences.map((count, index) => createStory(`story-${index + 1}`, count));
  issue.pages = [{ id: 'front', label: 'Front Page', layout: 'ordinary', hasLead: true, itemIds: issue.items.map(item => item.id) }];
  return issue;
}

/** Use the stock paper and fonts and include an illustration in the lead and a paired brief. */
async function createPairedIssue(designId: typeof pairedDesigns[number], sentences: number[]): Promise<IssueDocument> {
  const issue = createOrdinaryIssue(sentences, 'folio');
  const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === designId)!;
  issue.publication = { title: design.title, designId, designVersion: design.version, presentation: design.presentation };
  for (const item of issue.items.slice(0, 2)) {
    item.image = { assetId: 'steam-press-broadsheet.harbour', altText: 'Harbour illustration' };
  }
  return issue;
}

/** Read every story box on the visible page relative to the inside of its story list. */
function readStories(page: Page): Promise<StoryLayout> {
  return page.locator('[data-vd-region=page]:not([hidden]) .vd-storylist').evaluate(list => {
    const origin = list.getBoundingClientRect();
    const style = getComputedStyle(list);
    const left = origin.left + parseFloat(style.borderLeftWidth);
    const right = origin.right - parseFloat(style.borderRightWidth);
    const region = list.closest<HTMLElement>('[data-vd-region=page]')!;
    return {
      width: right - left,
      overflow: region.scrollWidth > region.clientWidth,
      // Grouped designs wrap the article in a leaf or strip, so read every story inside the list.
      stories: Array.from(list.querySelectorAll<HTMLElement>('article'), article => {
        const box = article.getBoundingClientRect();
        const content = article.querySelector('.vd-story-content')!.getBoundingClientRect();
        return {
          id: article.dataset.itemId!,
          left: box.left - left,
          right: box.right - left,
          top: box.top - origin.top,
          contentBottom: content.bottom - origin.top,
        };
      }),
    };
  });
}

/** Mount an issue through the export bridge at one paper width and read its story boxes. */
async function exportStories(page: Page, issue: IssueDocument, paperWidth: number): Promise<StoryLayout> {
  await page.evaluate(async ({ issue, profile }) => {
    await window.voxDeorumNewspaperExport!.mount(issue, profile);
  }, { issue, profile: { ...defaultRenderProfile, paperWidth } });
  return readStories(page);
}

/**
 * Return the largest empty space under any story that the stories beside it do not explain.
 * Stories that start together form a row; the next story below may start only after the tallest of them.
 */
function strandedSpace(stories: StoryBox[]): number {
  let worst = 0;
  for (const story of stories) {
    const below = stories.filter(other => other.top > story.top + 1
      && other.left < story.right - 1 && other.right > story.left + 1);
    if (below.length === 0) continue;
    const next = Math.min(...below.map(other => other.top));
    const rowBottom = Math.max(...stories.filter(other => Math.abs(other.top - story.top) <= 1).map(other => other.contentBottom));
    worst = Math.max(worst, next - rowBottom);
  }
  return worst;
}

/** Return story ids in visual reading order: top to bottom, then left to right within a row. */
function visualOrder(stories: StoryBox[]): string[] {
  return [...stories].sort((a, b) => Math.abs(a.top - b.top) <= 1 ? a.left - b.left : a.top - b.top).map(story => story.id);
}

describe.skipIf(!existsSync(path.join(readerDirectory, 'export.html')) || !existsSync(path.join(readerDirectory, 'index.html')))('ordinary newspaper layout', () => {
  let browser: Browser | undefined;
  let unavailable: string | undefined;
  let host: Awaited<ReturnType<typeof startNewspaperHost>>;
  beforeAll(async () => {
    try { browser = await launchInstalledBrowser(); }
    catch (error) { unavailable = String(error); }
    host = await startNewspaperHost();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await host?.close();
  });

  it('should pair wide briefs and stack narrow stories without clipping or stranded space', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const { name, sentences, hasLead, widths } of [
        { name: 'four equal briefs', sentences: [2, 2, 2, 2], hasLead: false, widths: [760, 1000] },
        { name: 'five stories with a long brief', sentences: [2, 6, 1, 3, 1], hasLead: true, widths: [600, 1200] },
        { name: 'a short lead', sentences: [1, 6, 2, 3], hasLead: true, widths: [600, 1000] },
      ]) {
        const issue = createOrdinaryIssue(sentences);
        issue.pages[0].hasLead = hasLead;
        const ids = issue.pages[0].itemIds;
        for (const width of widths) {
          const layout = await exportStories(page, issue, width);
          const label = `${name} at ${width}`;
          expect(await page.locator('.vd-story--lead').count(), label).toBe(hasLead ? 1 : 0);
          expect(layout.stories.map(story => story.id), label).toEqual(ids);
          expect(visualOrder(layout.stories), label).toEqual(ids);
          expect(layout.overflow, label).toBe(false);
          expect(strandedSpace(layout.stories), label).toBeLessThanOrEqual(separatorAllowance);
          for (const story of layout.stories) {
            expect(story.left, label).toBeGreaterThanOrEqual(0);
            expect(story.right, label).toBeLessThanOrEqual(layout.width + 0.01);
          }
          if (width <= 760) {
            for (const [index, story] of layout.stories.entries()) {
              expect(story.left, label).toBeCloseTo(0, 1);
              expect(story.right, label).toBeCloseTo(layout.width, 1);
              if (index > 0) expect(story.top, label).toBeGreaterThan(layout.stories[index - 1].contentBottom);
            }
          } else {
            // The wide broadsheet front puts the lead beside the first brief.
            let previousBottom = 0;
            for (let i = 0; i < layout.stories.length; i += 2) {
              const left = layout.stories[i];
              const right = layout.stories[i + 1];
              expect(left.top, label).toBeGreaterThanOrEqual(previousBottom);
              if (!right) break;
              expect(right.top, label).toBeCloseTo(left.top, 1);
              expect(right.left, label).toBeGreaterThanOrEqual(left.right);
              previousBottom = Math.max(left.contentBottom, right.contentBottom);
            }
          }
        }
      }
    } finally { await page.close(); }
  }, 120_000);

  it.for(pairedDesigns)('should pair %s briefs only when there is room on an ordinary page', async (designId, context) => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      // Reduce only the passing designs; vd-39 tracks the rest.
      const reduced = designId === 'quayside-ledger' || designId === 'cuneiform-tablet' || designId === 'courier-slips';
      for (const count of reduced ? [4, designId === 'quayside-ledger' ? 5 : 3] : [1, 2, 4, 6]) {
        const issue = await createPairedIssue(designId, [5, 6, 2, 3, 4, 1].slice(0, count));
        const ids = issue.pages[0].itemIds;
        const widths = !reduced || (designId === 'courier-slips' && count === 4) ? [760, 761, 1200]
          : count === 4 ? [760, 761] : [761];
        for (const width of widths) {
          const layout = await exportStories(page, issue, width);
          const [lead, ...briefs] = layout.stories;
          const label = `${designId}, ${count} stories at ${width}px`;
          expect(layout.overflow, label).toBe(false);
          expect(visualOrder(layout.stories), label).toEqual(ids);
          const wholePagePairs = designId === 'quayside-ledger';
          const paired = wholePagePairs ? layout.stories : briefs;
          const first = wholePagePairs ? 0 : lead.contentBottom;
          const inset = layout.width * 0.1;
          if (!wholePagePairs) {
            expect(lead.left, label).toBeLessThanOrEqual(inset);
            expect(lead.right, label).toBeGreaterThanOrEqual(layout.width - inset);
          }
          let previousBottom = first;
          let leftTrack: { left: number; right: number } | undefined;
          for (let i = 0; i < paired.length;) {
            const left = paired[i++];
            expect(left.left, label).toBeLessThanOrEqual(inset);
            expect(left.top, label).toBeGreaterThanOrEqual(previousBottom);
            if (width > 760 && i < paired.length) {
              const right = paired[i++];
              expect(right.top, label).toBeCloseTo(left.top, 1);
              expect(right.left, label).toBeGreaterThanOrEqual(left.right);
              expect(right.right, label).toBeGreaterThanOrEqual(layout.width - inset);
              leftTrack = { left: left.left, right: left.right };
              previousBottom = Math.max(left.contentBottom, right.contentBottom);
            } else {
              // A lone brief keeps the same left track as the paired briefs above it.
              if (width > 760) {
                if (leftTrack) {
                  expect(left.left, label).toBeCloseTo(leftTrack.left, 1);
                  expect(left.right, label).toBeCloseTo(leftTrack.right, 1);
                } else {
                  expect(left.right, label).toBeLessThan(layout.width - inset);
                }
              } else {
                expect(left.right, label).toBeGreaterThanOrEqual(layout.width - inset);
              }
              previousBottom = left.contentBottom;
            }
          }
          if (designId === 'telegram-form' && width > 760) {
            // Each pair meets on one shared seam; the divider sits on it and the copy clears it.
            const seams = await page.locator('.vd-page:not([hidden]) .vd-story--brief').evaluateAll(nodes => nodes.map(node => {
              const box = node.getBoundingClientRect();
              const style = getComputedStyle(node);
              const copy = node.querySelector('.vd-headline')!.getBoundingClientRect();
              return {
                left: box.left,
                right: box.right,
                divider: `${style.borderLeftWidth} ${style.borderLeftStyle}`,
                copyLeft: copy.left,
                copyRight: copy.right,
              };
            }));
            for (let i = 0; i + 1 < seams.length; i += 2) {
              const left = seams[i];
              const right = seams[i + 1];
              expect(right.left, label).toBeCloseTo(left.right, 1);
              expect(right.divider, label).toBe('1px solid');
              expect(left.copyRight, label).toBeLessThanOrEqual(left.right - 8);
              expect(right.copyLeft, label).toBeGreaterThanOrEqual(right.left + 8);
            }
          }
          if (designId === 'bound-palm-leaves') {
            // Every paper width groups the reports into leaves; the lead opens the first leaf alone.
            const leaves = await page.locator('.vd-page:not([hidden]) .vd-palm-leaf').evaluateAll(nodes => nodes.map(node => ({
              lead: node.classList.contains('vd-palm-leaf--lead'),
              ids: Array.from(node.querySelectorAll<HTMLElement>('.vd-story'), story => story.dataset.itemId!),
            })));
            expect(leaves.length, label).toBeGreaterThan(0);
            expect(leaves[0], label).toEqual({ lead: true, ids: [ids[0]] });
            expect(leaves.slice(1).every(leaf => !leaf.lead), label).toBe(true);
            expect(leaves.every(leaf => leaf.ids.length > 0), label).toBe(true);
            expect(leaves.flatMap(leaf => leaf.ids), label).toEqual(ids);
          }
          if (designId === 'courier-slips' && count === 4 && width === 1200) {
            const leadStory = page.locator('.vd-story--lead');
            const prose = (await leadStory.locator('.vd-prose').boundingBox())!;
            const art = (await leadStory.locator('.vd-story-art').boundingBox())!;
            expect(art.x, label).toBeGreaterThan(prose.x + prose.width);
          }
        }
      }
    } finally { await page.close(); }
  }, 60_000);

  it.for(['steam-press-broadsheet', 'quayside-ledger'] as const)('should give the %s reader the same story geometry as export', async (designId, context) => {
    if (!browser) { context.skip(unavailable); return; }
    const lengths = [1, 6, 2, 3];
    const issue = designId === 'steam-press-broadsheet' ? createOrdinaryIssue(lengths) : await createPairedIssue(designId, lengths);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await page.route('**/newspaper/fixtures/steam-press-broadsheet-ordinary.json', route => route.fulfill({ json: issue }));
      for (const width of [1200, 760]) {
        await page.goto(`${host.url}/newspaper/?fixture=steam-press-broadsheet-ordinary`);
        await page.locator(`#reader-root[data-issue-id="${issue.issueId}"]`).waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.locator('#reader-root').evaluate((root, width) => {
          root.style.flex = '0 0 auto';
          root.style.width = `${width}px`;
          root.style.padding = '0';
        }, width);
        await page.waitForFunction(width => Math.abs(document.querySelector('.vd-publication')!.getBoundingClientRect().width - width) < 0.01, width);
        const interactive = await readStories(page);
        await page.goto(`${host.url}/newspaper/export.html`);
        expect(await exportStories(page, issue, width), `at ${width}`).toEqual(interactive);
      }
    } finally { await page.close(); }
  }, 60_000);

  it.for(['inscription', 'broadsheet'] as const)('should keep an unpaired brief in the left %s slot', async (family, context) => {
    if (!browser) { context.skip(unavailable); return; }
    // A broadsheet lead leaves one slot in its first row; an inscription lead spans the page.
    const issue = createOrdinaryIssue(family === 'broadsheet' ? [1, 1, 1, 1, 1] : [1, 1, 1, 1, 1, 1], family);
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      const { stories } = await exportStories(page, issue, 1200);
      const lone = stories.at(-1)!;
      const leftColumn = stories.at(-3)!;
      expect(lone.top).toBeGreaterThanOrEqual(leftColumn.contentBottom);
      expect(lone.left).toBeCloseTo(leftColumn.left, 1);
      expect(lone.right).toBeCloseTo(leftColumn.right, 1);
    } finally { await page.close(); }
  });

  it('should keep the opening letter inside a short lead', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createOrdinaryIssue([1, 6, 2, 3]);
    issue.items[0].body = [[{ type: 'text', text: 'Our civilization and India concluded a deal at turn 116. Review the exchange in the diplomatic overview as you consider the next step in this relationship.' }]];
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      await exportStories(page, issue, 1000);
      const position = await page.locator('.vd-story--lead .vd-prose').evaluate(prose => {
        const text = prose.querySelector('p')!.firstChild!;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const initial = range.getBoundingClientRect();
        const column = prose.getBoundingClientRect();
        return { right: initial.right - column.left, width: column.width };
      });
      expect(position.right).toBeGreaterThan(0);
      expect(position.right).toBeLessThan(position.width / 2);
    } finally { await page.close(); }
  }, 60_000);

  it('should retain most of a registered illustration in full-width stories without changing brief or narrow image sizes', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createOrdinaryIssue([1, 3, 2, 3]);
    for (const item of issue.items) item.image = { assetId: 'steam-press-broadsheet.harbour', altText: 'Harbour illustration' };
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const width of [1000, 1200, 600]) {
        await exportStories(page, issue, width);
        await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('.vd-story-art img'))
          .every(image => image.complete && image.naturalWidth > 0));
        const images = await page.locator('[data-vd-region=page]:not([hidden])').evaluate(region => {
          const origin = region.getBoundingClientRect();
          return Array.from(region.querySelectorAll<HTMLImageElement>('.vd-story-art img'), image => {
            const box = image.getBoundingClientRect();
            const naturalRatio = image.naturalWidth / image.naturalHeight;
            const displayedRatio = box.width / box.height;
            const style = getComputedStyle(image);
            return {
              id: image.closest<HTMLElement>('article')!.dataset.itemId,
              width: box.width, height: box.height,
              left: box.left - origin.left, right: box.right - origin.left,
              bottom: box.bottom - origin.top,
              pageWidth: region.clientWidth, pageHeight: region.scrollHeight,
              naturalRatio, displayedRatio,
              borderWidths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
              borderStyles: [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle],
              objectFit: style.objectFit,
              retainedArea: Math.min(naturalRatio / displayedRatio, displayedRatio / naturalRatio),
            };
          });
        });
        expect(images).toHaveLength(4);
        for (const image of images) {
          const label = `${image.id} at ${width}`;
          expect(image.left, label).toBeGreaterThanOrEqual(0);
          expect(image.right, label).toBeLessThanOrEqual(image.pageWidth + 0.01);
          expect(image.bottom, label).toBeLessThanOrEqual(image.pageHeight + 0.01);
          expect(image.width, label).toBeGreaterThan(0);
          expect(image.height, label).toBeGreaterThan(0);
          expect(image.height, label).toBeLessThanOrEqual(210.01);
          // The ordinary front caps every registered illustration at 210px without cropping it.
          expect(image.displayedRatio, label).toBeCloseTo(image.naturalRatio, 1);
          expect(image.retainedArea, label).toBeGreaterThanOrEqual(0.7);
          // The image is contained in its frame, and the double rule surrounds all four edges.
          expect(image.objectFit, label).toBe('contain');
          expect(image.borderWidths, label).toEqual(['3px', '3px', '3px', '3px']);
          expect(image.borderStyles, label).toEqual(['double', 'double', 'double', 'double']);
        }
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should keep the feed as one full-width column', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createOrdinaryIssue([1, 6, 2, 3], 'feed');
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const width of [1200, 600]) {
        const layout = await exportStories(page, issue, width);
        expect(layout.stories.map(story => story.id)).toEqual(issue.pages[0].itemIds);
        for (const [index, story] of layout.stories.entries()) {
          expect(story.left).toBeCloseTo(0, 1);
          expect(story.right).toBeCloseTo(layout.width, 1);
          if (index > 0) {
            const gap = story.top - layout.stories[index - 1].contentBottom;
            expect(gap, `feed gap at ${width}px`).toBeGreaterThanOrEqual(0);
            expect(gap, `feed gap at ${width}px`).toBeLessThanOrEqual(separatorAllowance);
          }
        }
        expect(layout.overflow).toBe(false);
      }
    } finally { await page.close(); }
  }, 60_000);
});
