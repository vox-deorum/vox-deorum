/** Check how stock designs reflow across editions in the export reader. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import ordinary from '../../../../newspaper/fixtures/steam-press-broadsheet-ordinary.json';
import breaking from '../../../../newspaper/fixtures/steam-press-broadsheet-breaking.json';
import analysis from '../../../../newspaper/fixtures/steam-press-broadsheet-analysis.json';
import { issueDocumentSchema, type IssueDocument } from '../../../../src/newspaper/contracts/issue.js';
import type { EditorialDesign } from '../../../../src/newspaper/editorial/config/schema.js';
import { launchInstalledBrowser } from '../../../../src/newspaper/export/browser.js';
import { startNewspaperHost, readerDirectory } from '../../../../src/newspaper/export/http.js';
import { defaultRenderProfile } from '../../../../src/newspaper/renderer/layout.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

/** Use a fixture's lead and briefs to test a design's front page at a given size. */
function designIssue(design: EditorialDesign, sample: unknown, count?: number): IssueDocument {
  const issue = issueDocumentSchema.parse(sample);
  const front = issue.pages[0];
  issue.publication = { title: design.title, designId: design.id, designVersion: design.version, presentation: design.presentation };
  const itemIds = front.itemIds.slice(0, count);
  issue.items = issue.items.filter(item => itemIds.includes(item.id));
  issue.pages = [{
    ...front,
    id: 'front',
    label: design.pageLabels.front ?? 'The Record',
    itemIds,
  }];
  return issue;
}

/** Set the physical paper width before reading the rendered layout. */
async function mount(page: Page, issue: IssueDocument, paperWidth: number): Promise<void> {
  await page.evaluate(async ({ issue, profile }) => {
    await window.voxDeorumNewspaperExport!.mount(issue, profile);
  }, { issue, profile: { ...defaultRenderProfile, paperWidth } });
}

/** Measure story placement and how evidence sits relative to the lead's copy. */
function measureEdition(page: Page) {
  return page.locator('.vd-page:not([hidden])').evaluate(region => {
    const stories = Array.from(region.querySelectorAll<HTMLElement>('.vd-story'), story => {
      const { left, right, top, bottom, width } = story.getBoundingClientRect();
      return { id: story.dataset.itemId, left, right, top, bottom, width };
    });
    const evidenceBlock = region.querySelector('.vd-evidence');
    const prose = evidenceBlock?.closest('.vd-story')?.querySelector('.vd-prose')?.getBoundingClientRect();
    const evidence = evidenceBlock?.getBoundingClientRect();
    return {
      stories,
      overflow: region.scrollWidth > region.clientWidth,
      evidenceBesideProse: Boolean(evidence && prose && evidence.left >= prose.right),
      evidenceBelowProse: Boolean(evidence && prose && evidence.top >= prose.bottom),
    };
  });
}

describe.skipIf(!existsSync(`${readerDirectory}/export.html`))('newspaper design editions', () => {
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

  it('should use a distinct Papyrus icon for each story topic and a decorative mark for unclassified stories', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === 'winged-sun-papyrus')!;
    const issue = designIssue(design, ordinary, 4);
    const [lead, domestic, foreign, unknown] = issue.pages[0].itemIds.map(id => issue.items.find(item => item.id === id)!);
    lead.tags = ['international', 'economy', 'trade'];
    domestic.tags = ['domestic'];
    foreign.tags = ['foreign'];
    unknown.tags = ['unclassified'];
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const width of [360, 1200]) {
        await mount(page, issue, width);
        const region = page.locator('.vd-page:not([hidden])');
        const marks = region.locator('.vd-story-topic');
        expect(await marks.count()).toBe(4);
        for (const [item, label] of [[lead, 'Trade'], [domestic, 'Domestic'], [foreign, 'International']] as const) {
          const story = region.locator(`[data-item-id="${item.id}"]`);
          expect(await story.getByRole('img', { name: label, exact: true }).isVisible()).toBe(true);
        }
        expect(await marks.last().getAttribute('aria-hidden')).toBe('true');
        expect(await marks.last().isVisible()).toBe(true);
        const art = await marks.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundImage));
        expect(art).not.toContain('none');
        expect(new Set(art).size).toBe(4);
        expect((await measureEdition(page)).overflow).toBe(false);
      }
    } finally { await page.close(); }
  });

  it('should export each folio’s drawn vote marks in both states', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const { designs } = await stockEditorialConfig();
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      const seen = new Set<string>();
      for (const id of ['potsherd-dispatches', 'handprint-shelter', 'scribes-roll', 'cut-and-paste-zine']) {
        await mount(page, designIssue(designs.find(design => design.id === id)!, ordinary, 4), 360);
        const icons = await page.evaluate(async () => {
          const bridge = window.voxDeorumNewspaperExport!;
          const { voteSlots } = await bridge.measurePage();
          const ids = new Set(voteSlots.flatMap(slot => [slot.neutralAssetId, slot.selectedAssetId]));
          for (const asset of ids) await bridge.mountVoteIcon(asset);
          return [...ids];
        });
        expect(icons, id).toHaveLength(id === 'cut-and-paste-zine' ? 12 : 4);
        for (const icon of icons) {
          expect(seen.has(icon), id).toBe(false);
          seen.add(icon);
        }
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should show each dispatch slip’s own observation turn', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === 'courier-slips')!;
    const issue = designIssue(design, ordinary, 3);
    issue.items.find(item => item.id === issue.pages[0].itemIds[0])!.observedTurn = 0;
    issue.items.find(item => item.id === issue.pages[0].itemIds[1])!.observedTurn = issue.cutoff.turn - 4;
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      await mount(page, issue, 1000);
      expect(await page.locator('.vd-dispatch-docket').allTextContents())
        .toEqual(['Turn 0', `Turn ${issue.cutoff.turn - 4}`, 'Undated']);
    } finally { await page.close(); }
  });

  it('should place story dates in their design’s date position on narrow and wide editions', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const { designs } = await stockEditorialConfig();
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const id of ['endless-scroll', 'telegram-form', 'quayside-ledger', 'teletext-screen', 'potsherd-dispatches']) {
        const issue = designIssue(designs.find(design => design.id === id)!, ordinary, 3);
        const { itemIds } = issue.pages[0];
        const [lead, brief, undated] = itemIds.map(itemId => issue.items.find(item => item.id === itemId)!);
        lead.observedTurn = issue.cutoff.turn - 4;
        lead.byline = [{ type: 'link', text: 'Bristol', target: { type: 'city', cityId: 'CITY_BRISTOL' } }];
        brief.observedTurn = 0;
        brief.body = Array.from({ length: 4 }, () => brief.body[0]);
        delete brief.byline;
        delete undated.observedTurn;
        for (const width of [360, 1200]) {
          await mount(page, issue, width);
          const label = `${id} at ${width}px`;
          const rendered = await measureEdition(page);
          expect(rendered.overflow, label).toBe(false);
          expect(rendered.stories.map(story => story.id), label).toEqual(itemIds);
          if (id === 'telegram-form') {
            // The cable office and each dispatch print the turn as a filed value, not a story date.
            const filing = await page.locator('.vd-cable-filing .vd-cable-field').evaluateAll(fields => fields.map(field => {
              const box = field.getBoundingClientRect();
              const check = (field as Element & {
                checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
              }).checkVisibility;
              return {
                label: field.querySelector('.vd-cable-label')?.textContent,
                value: field.querySelector('b')?.textContent,
                visible: box.width > 0 && box.height > 0 && getComputedStyle(field).visibility === 'visible'
                  && (check ? check.call(field, { checkOpacity: true, checkVisibilityCSS: true }) : true),
              };
            }));
            expect(filing.map(({ label, value }) => ({ label, value })), label).toEqual([
              { label: 'Issue', value: issue.cutoff.label },
              { label: 'Msgs.', value: String(itemIds.length) },
            ]);
            expect(filing.every(field => field.visible), label).toBe(true);
            expect(await page.locator('.vd-cable-stamp').textContent(), label).toContain('Received');
            const turns = await page.locator('.vd-page:not([hidden]) .vd-cable-fields').evaluateAll(fields => fields.map(field => {
              const box = field.getBoundingClientRect();
              const check = (field as Element & {
                checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
              }).checkVisibility;
              return {
                text: field.querySelector('b')?.textContent,
                visible: box.width > 0 && box.height > 0 && getComputedStyle(field).visibility === 'visible'
                  && (check ? check.call(field, { checkOpacity: true, checkVisibilityCSS: true }) : true),
              };
            }));
            expect(turns.map(turn => turn.text), label).toEqual([String(lead.observedTurn), '0', 'Undated']);
            expect(turns.every(turn => turn.visible), label).toBe(true);
            const placed = await page.locator('.vd-page:not([hidden]) .vd-story').evaluateAll(stories => stories.map(story => {
              const cable = story.querySelector('.vd-cable-fields')!.getBoundingClientRect();
              const headline = story.querySelector('.vd-headline')!.getBoundingClientRect();
              return { above: cable.bottom <= headline.top + 1, aligned: Math.abs(cable.left - headline.left) <= 1 };
            }));
            expect(placed.every(place => place.above && place.aligned), label).toBe(true);
            continue;
          }
          const dates = await page.locator('.vd-story-turn').evaluateAll(nodes => nodes.map(node => {
            const story = node.closest('.vd-story')!;
            const text = document.createRange();
            text.selectNodeContents(story.querySelector('.vd-headline')!);
            const heading = text.getBoundingClientRect();
            text.selectNodeContents(node);
            const date = text.getBoundingClientRect();
            const paper = story.closest('.vd-page')!.getBoundingClientRect();
            const check = (node as Element & {
              checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean;
            }).checkVisibility;
            return {
              itemId: story.getAttribute('data-item-id'),
              text: node.textContent,
              above: date.bottom <= heading.top + 1,
              directlyBelow: date.top >= heading.bottom - 1 && date.top - heading.bottom <= 24,
              inFeedIdentity: node.closest('.vd-feed-identity') !== null,
              inFooter: node.closest('.vd-story-footer') !== null,
              fits: date.left >= paper.left && date.right <= paper.right,
              visible: date.width > 0 && date.height > 0
                && (check ? check.call(node, { checkOpacity: true, checkVisibilityCSS: true })
                  : getComputedStyle(node).visibility === 'visible'),
            };
          }));
          const prefix = id === 'potsherd-dispatches' ? 'Observed on turn' : 'Turn';
          const expectedDates = [[lead.id, `${prefix} ${lead.observedTurn}`], [brief.id, `${prefix} 0`]];
          // The feed fills a missing observation turn from the issue; the dateline labels its fallback.
          if (id === 'endless-scroll') expectedDates.push([undated.id, `Turn ${issue.cutoff.turn}`]);
          if (id === 'quayside-ledger') expectedDates.push([undated.id, `Issue turn ${issue.cutoff.turn}`]);
          expect(dates.map(date => [date.itemId, date.text]), label).toEqual(expectedDates);
          expect(dates.every(date => date.visible), label).toBe(true);
          if (id === 'potsherd-dispatches') {
            expect(dates.every(date => date.fits && date.inFooter), label).toBe(true);
          } else if (id === 'teletext-screen') {
            expect(dates.every(date => date.fits && date.directlyBelow && !date.inFeedIdentity), label).toBe(true);
          } else if (id === 'endless-scroll') {
            expect(dates.every(date => date.fits && date.above && date.inFeedIdentity), label).toBe(true);
          } else {
            expect(dates.every(date => date.fits && date.above && !date.inFeedIdentity), label).toBe(true);
          }
          if (id === 'endless-scroll') {
            const byline = page.locator('.vd-story--lead .vd-byline');
            expect(await byline.locator('a').textContent(), label).toBe('Bristol');
          }
        }
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should keep wide Telegram briefs aligned with their headlines when dated', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === 'telegram-form')!;
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      const brief = page.locator('.vd-story--brief').first();
      /** Read the dispatch fields and the first printed lines, regardless of their box sizes. */
      const readBrief = () => brief.evaluate(story => {
        const line = document.createRange();
        line.selectNodeContents(story.querySelector('.vd-headline')!);
        const headline = line.getBoundingClientRect();
        line.selectNodeContents(story.querySelector('.vd-prose > p')!);
        const prose = line.getBoundingClientRect();
        const cable = story.querySelector('.vd-cable-fields')!.getBoundingClientRect();
        return {
          delta: prose.top - headline.top,
          turn: story.querySelector('.vd-cable-fields b')!.textContent,
          cableAbove: cable.bottom <= headline.top + 1,
          aligned: Math.abs(cable.left - headline.left) <= 1,
        };
      });
      for (const sample of [breaking, analysis]) {
        const issue = designIssue(design, sample, 2);
        const item = issue.items.find(candidate => candidate.id === issue.pages[0].itemIds[1])!;
        delete item.observedTurn;
        await mount(page, issue, 1200);
        const undated = await readBrief();
        expect(undated.turn, issue.pages[0].layout).toBe('Undated');
        expect(undated.cableAbove && undated.aligned, issue.pages[0].layout).toBe(true);
        item.observedTurn = issue.cutoff.turn - 3;
        await mount(page, issue, 1200);
        const dated = await readBrief();
        expect(dated.turn, issue.pages[0].layout).toBe(String(item.observedTurn));
        expect(dated.delta, issue.pages[0].layout).toBeCloseTo(undated.delta, 0);
        expect(dated.cableAbove && dated.aligned, issue.pages[0].layout).toBe(true);
      }
    } finally { await page.close(); }
  });

  it.for([
    { id: 'quayside-ledger', fronts: [[ordinary, 360, 'stack'], [ordinary, 1200, 'beside lead'], [breaking, 1200, 'lead first']] },
    { id: 'telegram-form', fronts: [[analysis, 360, 'stack'], [analysis, 1200, 'lead first']] },
    { id: 'bound-palm-leaves', fronts: [[ordinary, 1200, 'lead first']] },
    { id: 'courier-slips', fronts: [[breaking, 1200, 'lead first']] },
    { id: 'evening-extra', fronts: [[ordinary, 360, 'stack'], [ordinary, 1200, 'two stacks']] },
    { id: 'asymmetric-grid', fronts: [[ordinary, 360, 'stack'], [ordinary, 1200, 'two stacks'], [analysis, 1200, 'lead first']] },
  ] as const)(
    'should preserve reading order and reflow $id fronts', async ({ id, fronts }, context) => {
      if (!browser) { context.skip(unavailable); return; }
      const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === id)!;
      const page = await browser.newPage();
      try {
        await page.goto(`${host.url}/newspaper/export.html`);
        for (const [sample, paperWidth, arrangement] of fronts) {
          const issue = designIssue(design, sample);
          const front = issue.pages[0];
          await mount(page, issue, paperWidth);
          const rendered = await measureEdition(page);
          const label = `${id} ${front.layout} at ${paperWidth}px`;
          const [lead, firstBrief, secondBrief] = rendered.stories;
          expect(rendered.overflow, label).toBe(false);
          expect(rendered.stories.map(story => story.id), label).toEqual(front.itemIds);
          if (arrangement === 'stack') {
            for (let i = 1; i < rendered.stories.length; i++) {
              expect(rendered.stories[i].top, label).toBeGreaterThanOrEqual(rendered.stories[i - 1].bottom);
            }
          } else if (arrangement === 'beside lead') {
            expect(firstBrief.top, label).toBeCloseTo(lead.top, 1);
            expect(firstBrief.left, label).toBeGreaterThan(lead.right);
            expect(secondBrief.top, label).toBeGreaterThanOrEqual(Math.max(lead.bottom, firstBrief.bottom));
          } else if (arrangement === 'two stacks') {
            expect(rendered.stories, label).toHaveLength(5);
            expect(firstBrief.top, label).toBeGreaterThanOrEqual(lead.bottom);
            expect(firstBrief.left, label).toBeCloseTo(lead.left, 1);
            expect(secondBrief.top, label).toBeCloseTo(lead.top, 1);
            expect(secondBrief.left, label).toBeGreaterThanOrEqual(Math.max(lead.right, firstBrief.right));
            expect(secondBrief.width, label).toBeLessThan(lead.width);
            for (let i = 3; i < rendered.stories.length; i++) {
              expect(rendered.stories[i].left, label).toBeCloseTo(secondBrief.left, 1);
              expect(rendered.stories[i].top, label).toBeGreaterThanOrEqual(rendered.stories[i - 1].bottom);
            }
          } else {
            expect(firstBrief.top, label).toBeGreaterThanOrEqual(lead.bottom);
          }
          if (front.layout === 'analysis') {
            expect(arrangement === 'stack' ? rendered.evidenceBelowProse : rendered.evidenceBesideProse, label).toBe(true);
          }
        }
      } finally { await page.close(); }
    }, 60_000,
  );

  it('should pair Asymmetric Grid section stories and keep secondary analysis evidence under its prose', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === 'asymmetric-grid')!;
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const [layout, sample] of [['ordinary', ordinary], ['analysis', analysis]] as const) {
        const issue = designIssue(design, sample);
        const sectionItems = issueDocumentSchema.parse(sample).items.slice(-2);
        if (layout === 'analysis') sectionItems[0].evidenceTable = issue.items[0].evidenceTable;
        issue.items.push(...sectionItems);
        const section = { id: 'home', label: design.pageLabels.home, layout, hasLead: false, itemIds: sectionItems.map(item => item.id) };
        issue.pages.push(section);
        for (const paperWidth of [360, 1200]) {
          await mount(page, issue, paperWidth);
          await page.evaluate(pageId => window.voxDeorumNewspaperExport!.selectPage(pageId), section.id);
          const rendered = await measureEdition(page);
          const label = `${layout} section at ${paperWidth}px`;
          const [lead, brief] = rendered.stories;
          expect(rendered.overflow, label).toBe(false);
          expect(rendered.stories.map(story => story.id), label).toEqual(section.itemIds);
          if (paperWidth === 360) {
            expect(brief.top, label).toBeGreaterThanOrEqual(lead.bottom);
          } else {
            expect(brief.top, label).toBeCloseTo(lead.top, 1);
            expect(brief.left, label).toBeGreaterThanOrEqual(lead.right);
          }
          if (layout === 'analysis') expect(rendered.evidenceBelowProse, label).toBe(true);
        }
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should keep the stock section tabs in aligned rows on narrow paper', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      const { designs } = await stockEditorialConfig();
      for (const [id, width] of [
        ['steam-press-broadsheet', 360], ['tendril-monthly', 360], ['cracked-oracle-shell', 360],
        ['teletext-screen', 360], ['forum-bronze', 360], ['forum-bronze', 1000],
      ] as const) {
        const design = designs.find(candidate => candidate.id === id)!;
        const issue = designIssue(design, ordinary);
        issue.items.push(...issueDocumentSchema.parse(ordinary).items.slice(-3));
        for (const [index, [pageId, label]] of [
          ['home', 'At Home'], ['economy', 'Trade and Livelihood'], ['abroad', 'Beyond Our Borders'],
        ].entries()) {
          issue.pages.push({
            id: pageId, label: design.pageLabels[pageId] ?? label, layout: 'ordinary', hasLead: false,
            itemIds: [issue.items[issue.items.length - 3 + index].id],
          });
        }
        if (id === 'teletext-screen') issue.publication.title = 'The International Teletext Bulletin for Constantinople';
        await mount(page, issue, width);
        if (id === 'teletext-screen') {
          expect(await page.locator('.vd-title').evaluate(title => title.scrollWidth <= title.clientWidth)).toBe(true);
        }
        const tabs = await page.locator('.vd-tabs').evaluate(list => {
          const origin = list.getBoundingClientRect();
          return Array.from(list.querySelectorAll<HTMLElement>('.vd-tab'), node => {
            const box = node.getBoundingClientRect();
            const range = document.createRange();
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            const wholeWords: boolean[] = [];
            for (let text = walker.nextNode(); text; text = walker.nextNode()) {
              for (const word of (text.textContent ?? '').matchAll(/\S+/g)) {
                range.setStart(text, word.index!);
                range.setEnd(text, word.index! + word[0].length);
                wholeWords.push(range.getClientRects().length === 1);
              }
            }
            return {
              pageId: node.dataset.vdPageId,
              left: box.left - origin.left,
              right: box.right - origin.left,
              top: box.top - origin.top,
              bottom: box.bottom - origin.top,
              width: box.width,
              listWidth: origin.width,
              wholeWords: wholeWords.every(Boolean),
              fits: node.scrollWidth <= node.clientWidth,
            };
          });
        });
        const label = `${id} at ${width}px`;
        expect(tabs, label).toHaveLength(4);
        expect(tabs.every(tab => tab.fits && tab.wholeWords
          && tab.left >= -0.5 && tab.right <= tabs[0].listWidth + 0.5), label).toBe(true);
        // The labels stay in section order when they wrap, and no two boxes may touch.
        const visualTabs = [...tabs].sort((a, b) => Math.abs(a.top - b.top) <= 1 ? a.left - b.left : a.top - b.top);
        expect(visualTabs.map(tab => tab.pageId), label).toEqual(issue.pages.map(page => page.id));
        const overlaps = tabs.some((tab, index) => tabs.slice(index + 1).some(other =>
          Math.min(tab.right, other.right) - Math.max(tab.left, other.left) > 0.5
          && Math.min(tab.bottom, other.bottom) - Math.max(tab.top, other.top) > 0.5));
        expect(overlaps, label).toBe(false);
        // The stock tab bar wraps by whole label; a narrow paper may need more than two rows.
        const rows = [...new Set(tabs.map(tab => tab.top))].sort((a, b) => a - b);
        if (width === 1000) expect(rows.length, label).toBe(1);
        else expect(rows.length, label).toBeGreaterThanOrEqual(2);
        for (const top of rows) {
          const row = tabs.filter(tab => tab.top === top).sort((a, b) => a.left - b.left);
          for (let i = 1; i < row.length; i++) expect(row[i].left, label).toBeGreaterThanOrEqual(row[i - 1].right - 0.5);
        }
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should keep each story in one text column and pair print briefs on wide pages', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const { designs } = await stockEditorialConfig();
    // Fronts with their own arrangement, such as feeds, stacks, card shelves, columns, and overlapping letters.
    const customBriefs = new Set([
      'endless-scroll', 'asymmetric-grid', 'teletext-screen', 'rotogravure-illustrated-weekly', 'story-card-stack',
      'winter-count-hide', 'potsherd-dispatches', 'embroidered-frieze', 'scented-court-letters', 'voyagers-chart',
      'steam-press-broadsheet', 'sunday-funnies', 'evening-extra', 'central-daily-press', 'constructivist-journal',
      'mission-console', 'cut-and-paste-zine', 'knotted-cord-account',
    ]);
    // Stock fronts whose first row already holds the lead and the first brief.
    const topRowFronts = new Set([
      'illuminated-town-book', 'woodcut-tidings', 'quayside-ledger', 'coffeehouse-half-sheet', 'stargazers-almanack',
    ]);
    const ordinaryTopRowFronts = new Set(['serpent-runestone', 'stamped-bark-cloth']);
    const page = await browser.newPage();
    const violations: string[] = [];
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const design of designs) {
        const { id } = design;
        for (const sample of [ordinary, breaking, analysis]) {
          const issue = designIssue(design, sample);
          const front = issue.pages[0];
          if (id === 'stargazers-almanack') {
            front.itemIds.forEach((itemId, index) => {
              issue.items.find(item => item.id === itemId)!.observedTurn = front.itemIds.length - index;
            });
          }
          for (const item of issue.items) {
            item.body = [[{ type: 'text', text: 'The report compares the observations and records how the accounts changed. '.repeat(8).trim() }]];
          }
          for (const width of [360, 1200]) {
            await mount(page, issue, width);
            const { stories, paper } = await page.locator('.vd-page:not([hidden]) .vd-storylist').evaluate(list => {
              const origin = list.getBoundingClientRect();
              const sheet = list.closest('.vd-publication')!.getBoundingClientRect();
              return {
                // Some designs run past their story list into the page margins, but never off the paper.
                paper: { left: sheet.left - origin.left, right: sheet.right - origin.left },
                stories: Array.from(list.querySelectorAll<HTMLElement>('.vd-story'), node => {
                  const { left, right, top, bottom } = node.getBoundingClientRect();
                  const prose = node.querySelector('.vd-prose')!;
                  const style = getComputedStyle(prose);
                  const copy = Array.from(node.querySelectorAll('.vd-headline, .vd-prose, .vd-votes'), part => {
                    const range = document.createRange();
                    range.selectNodeContents(part);
                    const box = range.getBoundingClientRect();
                    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
                  });
                  return {
                    copy,
                    id: node.getAttribute('data-item-id'),
                    left: left - origin.left, right: right - origin.left,
                    top: top - origin.top, bottom: bottom - origin.top,
                    split: Number(style.columnCount) > 1 || style.columnWidth !== 'auto',
                  };
                }),
              };
            });
            const label = `${id} ${front.layout} at ${width}px`;
            if (stories.some(story => story.split)) violations.push(`${label}: split story prose`);
            const readingOrder = id === 'stargazers-almanack'
              ? [front.itemIds[0], ...front.itemIds.slice(1).reverse()]
              : front.itemIds;
            if (stories.length !== readingOrder.length
              || stories.some((story, index) => story.id !== readingOrder[index])) violations.push(`${label}: story order`);
            // Story boxes may lie over each other as sheets or frames, but their copy never does.
            const overlap = stories.some((story, index) => stories.slice(index + 1).some(other =>
              story.copy.some(part => other.copy.some(rival =>
                Math.min(part.right, rival.right) - Math.max(part.left, rival.left) > 1
                && Math.min(part.bottom, rival.bottom) - Math.max(part.top, rival.top) > 6))));
            if (overlap) violations.push(`${label}: story copy overlaps`);
            // The next story starts below the last one or to its right.
            if (stories.some((story, index) => {
              const [next] = stories[index + 1]?.copy ?? [];
              const [heading] = story.copy;
              return next && next.top < heading.top - 1 && next.left <= heading.left;
            })) violations.push(`${label}: a story starts above and before the one it follows`);
            if (width < 760) {
              for (let i = 1; i < stories.length; i++) {
                if (stories[i].top < stories[i - 1].bottom - 1) {
                  violations.push(`${label}: narrow stories should stack`);
                  break;
                }
              }
              continue;
            }
            if (stories.some(story => story.left < paper.left - 1 || story.right > paper.right + 1)) {
              violations.push(`${label}: story outside the paper`);
            }
            if (customBriefs.has(id)) continue;
            // The ordinary poster stands two briefs in a stack beside its lead.
            if (id === 'silkscreen-poster-sheet' && front.layout === 'ordinary') continue;
            const briefs = stories.slice(1);
            // Only this front deliberately starts its right brief a little lower.
            const staggered = id === 'brocade-picture-news';
            let nextTop = stories[0].bottom;
            if (front.layout === 'ordinary' && (topRowFronts.has(id) || ordinaryTopRowFronts.has(id))) {
              const first = briefs.shift()!;
              if (Math.abs(first.top - stories[0].top) > 1 || first.left < stories[0].right - 1) {
                violations.push(`${label}: the lead should share the first row with a brief`);
              }
              nextTop = Math.max(nextTop, first.bottom);
            }
            for (let i = 0; i < briefs.length; i += 2) {
              const left = briefs[i];
              const right = briefs[i + 1];
              if (left.top < nextTop - 1) violations.push(`${label}: a brief starts before the row above ends`);
              if (!right) break;
              // Both members clear the row above, and the right brief never starts above its partner.
              if (right.top < nextTop - 1 || right.top < left.top - 1) {
                violations.push(`${label}: the right brief should start within its own row`);
              }
              // Paired briefs share a vertical band; a staggered clipping may start lower than its partner.
              if (right.left < left.right - 1 || right.top >= left.bottom - 1) {
                violations.push(`${label}: briefs should pair below the lead`);
              }
              // Rows stay level except where the design deliberately staggers its clipping.
              if (!staggered && Math.abs(right.top - left.top) > 1) {
                violations.push(`${label}: paired briefs should align`);
              }
              nextTop = Math.max(left.bottom, right.bottom);
            }
          }
        }
      }
      expect(violations).toEqual([]);
    } finally { await page.close(); }
  }, 120_000);

  it('should export every stock design at the measured page width', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const { designs } = await stockEditorialConfig();
    const page = await browser.newPage();
    const failures: string[] = [];
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const design of designs) {
        for (const count of [1, 5]) {
          // The narrowest and widest paper the game asks for.
          for (const width of [960, 1200]) {
            const issue = designIssue(design, breaking, count);
            // Every headline starts with a link, which can reach past the top of the page.
            for (const item of issue.items) {
              item.headline = [
                { type: 'link', text: 'Greece', isName: true, target: { type: 'pedia', entry: 'Greece' } },
                { type: 'text', text: ' declares war' },
              ];
            }
            await mount(page, issue, width);
            // The bridge rejects a page whose content differs from the width the game asked for.
            const failure = await page.evaluate(async () => {
              const bridge = window.voxDeorumNewspaperExport!;
              const [header, story] = [await bridge.measureHeader(), await bridge.measurePage()];
              if (story.voteSlots.length === 0) return 'no votes';
              // The game refuses a click area that starts outside its picture.
              const links = [...header.actions, ...story.actions].flatMap(action => action.rects);
              if (links.length === 0) return 'no links';
              return links.some(({ x, y }) => x < 0 || y < 0) ? 'a link starts outside the page' : null;
            }).catch(error => String(error));
            if (failure) failures.push(`${design.id}, ${count} stories at ${width}px: ${failure}`);
          }
        }
      }
      expect(failures).toEqual([]);
    } finally { await page.close(); }
  }, 120_000);

  it('should keep every word and link of the Evening Extra opener when it steps down in size', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === 'evening-extra')!;
    const issue = designIssue(design, ordinary, 4);
    const [opener] = issue.items;
    const link = { type: 'link' as const, isName: true, target: { type: 'pedia' as const, entry: 'Fishing' } };
    opener.body = [
      // The first sentence ends inside a linked name.
      [{ type: 'text', text: 'Our engineers have finally mastered ' }, { ...link, text: 'Fishing. The Art' }, { type: 'text', text: ' and its boats now reach every harbour of the coast.' }],
      [{ type: 'text', text: 'A second paragraph follows. It stays body text.' }],
    ];
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const width of [360, 1200]) {
        await mount(page, issue, width);
        const printed = await page.locator('.vd-page:not([hidden]) .vd-story').first().evaluate(story => ({
          paragraphs: Array.from(story.querySelectorAll('.vd-prose > p'), paragraph => paragraph.textContent),
          links: Array.from(story.querySelectorAll('.vd-prose a'), anchor => anchor.textContent),
          decks: Array.from(story.querySelectorAll('.vd-opener-deck'), deck => deck.textContent),
        }));
        expect(printed.paragraphs).toEqual(opener.body.map(paragraph => paragraph.map(node => node.text).join('')));
        expect(printed.links).toEqual(['Fishing. The Art']);
        expect(printed.decks).toEqual(['Our engineers have finally mastered Fishing. The Art']);
      }
    } finally { await page.close(); }
  }, 60_000);

  it('should lay out a headline with linked names like the same headline in plain text', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const { designs } = await stockEditorialConfig();
    const page = await browser.newPage();
    const changed: string[] = [];
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      for (const design of designs) {
        for (const sample of [ordinary, breaking, analysis]) {
          const issue = designIssue(design, sample);
          for (const item of issue.items) {
            item.headline = [
              { type: 'link', text: 'Greece', isName: true, target: { type: 'pedia', entry: 'Greece' } },
              { type: 'text', text: ' declares war on ' },
              { type: 'link', text: 'Carthage', isName: true, target: { type: 'pedia', entry: 'Carthage' } },
            ];
          }
          for (const width of [360, 1200]) {
            await mount(page, issue, width);
            const { linked, plain, lines } = await page.locator('.vd-page:not([hidden])').evaluate(region => {
              const headlines = Array.from(region.querySelectorAll<HTMLElement>('.vd-headline'));
              /** Read every headline's height. */
              const heights = () => headlines.map(headline => Math.round(headline.getBoundingClientRect().height));
              const linked = heights();
              const lines = headlines.map(headline => parseFloat(getComputedStyle(headline).lineHeight));
              // Print the names as ordinary words, joined with the text around them.
              for (const headline of headlines) {
                for (const link of headline.querySelectorAll('a')) link.replaceWith(link.textContent!);
                headline.normalize();
              }
              return { linked, plain: heights(), lines };
            });
            // Some designs set names in italics, so a tight headline may wrap one line differently.
            if (linked.length === 0 || linked.some((height, index) => !(Math.abs(height - plain[index]) <= lines[index] + 4))) {
              changed.push(`${design.id} ${issue.pages[0].layout} at ${width}px: ${plain} became ${linked}`);
            }
          }
        }
      }
      expect(changed).toEqual([]);
    } finally { await page.close(); }
  }, 120_000);

  it('should fill the print with the copy of any story alone on its strip on the Darkroom Contact Sheet', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      const design = (await stockEditorialConfig()).designs.find(candidate => candidate.id === 'darkroom-contact-sheet')!;
      const articles = page.locator('.vd-page:not([hidden]) .vd-story');
      /** Read each story's frame, print and copy geometry, and whether it is alone on its strip. */
      const measure = () => articles.evaluateAll(nodes => nodes.map(node => {
        const print = node.querySelector<HTMLElement>('.vd-proof-print')!;
        const style = getComputedStyle(print);
        const prose = node.querySelector<HTMLElement>('.vd-prose')!.getBoundingClientRect();
        const artBox = node.querySelector('.vd-story-art')?.getBoundingClientRect();
        // Each part's width, if the story has it.
        const [headline, footer] = ['.vd-headline', '.vd-story-footer']
          .map(selector => node.querySelector(selector)?.getBoundingClientRect().width);
        return {
          width: node.getBoundingClientRect().width,
          printContent: print.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
          copyWidth: prose.width,
          headline: headline!,
          footer,
          art: artBox?.width,
          artBesideCopy: Boolean(artBox && artBox.left >= prose.right),
          artBelowCopy: Boolean(artBox && artBox.top >= prose.bottom),
          alone: node.parentElement!.childElementCount === 1,
        };
      }));

      // The lone fourth brief gets art so every part of the print is present.
      const ordinaryIssue = designIssue(design, ordinary, 4);
      const [lead, , , lone] = ordinaryIssue.pages[0].itemIds.map(id => ordinaryIssue.items.find(item => item.id === id)!);
      lone.image = lead.image;
      for (const width of [760, 1200]) {
        await mount(page, ordinaryIssue, width);
        const front = await measure();
        if (width === 1200) expect(front.map(story => story.alone)).toEqual([true, false, false, true]);
        // Every print's copy, footer and art span its content box, as wide as the headline.
        for (const [index, story] of front.entries()) {
          for (const part of [story.copyWidth, story.footer, story.art]) {
            if (part !== undefined) expect(part, `story ${index} at ${width}px`).toBeCloseTo(story.printContent, 0);
          }
          expect(story.headline).toBeCloseTo(story.printContent, 0);
        }
        if (width === 1200) {
          // The lone brief's frame matches the lead's, and paired briefs share the strip.
          expect(front[3].width).toBeCloseTo(front[0].width, 1);
          expect(front[1].width).toBeLessThan(front[0].width * .6);
        }
      }

      for (const sample of [breaking, analysis]) {
        const issue = designIssue(design, sample, 2);
        for (const width of [760, 761, 1200]) {
          await mount(page, issue, width);
          const boxes = await measure();
          const label = `${issue.pages[0].layout} at ${width}px`;
          expect(boxes, label).toHaveLength(2);
          expect(boxes[1].width, label).toBeCloseTo(boxes[0].width, 1);
          expect(boxes[1].copyWidth, label).toBeCloseTo(boxes[1].printContent, 0);
          if (sample === analysis) {
            // The Analysis lead's copy fills its own print, with the evidence print below on narrow paper and beside it on wide paper.
            expect(boxes[0].copyWidth, label).toBeCloseTo(boxes[0].printContent, 0);
            const placement = await measureEdition(page);
            expect(width === 760 ? placement.evidenceBelowProse : placement.evidenceBesideProse, label).toBe(true);
          } else {
            // The Breaking lead's photo stacks below the copy on narrow paper and sits beside it on wide paper.
            expect(width === 760 ? boxes[0].artBelowCopy : boxes[0].artBesideCopy, label).toBe(true);
          }
        }
      }
    } finally { await page.close(); }
  }, 60_000);
});
