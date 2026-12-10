/** Check stored presentation values against the real browser reader. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Locator, Page } from 'playwright-core';
import type { IssueDocument } from '../../../../src/newspaper/contracts/issue.js';
import { launchInstalledBrowser } from '../../../../src/newspaper/export/browser.js';
import { startNewspaperHost, readerDirectory } from '../../../../src/newspaper/export/http.js';
import { defaultRenderProfile } from '../../../../src/newspaper/renderer/layout.js';
import { createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

/** Mount a saved issue in the same export page, as when reopening an issue. */
async function mount(page: Page, issue: IssueDocument): Promise<void> {
  await page.evaluate(({ issue, profile }) => window.voxDeorumNewspaperExport!.mount(issue, profile),
    { issue, profile: { ...defaultRenderProfile, rasterScale: 1 } });
}

/** Observe the font stack and whether its preferred face loaded in the browser. */
function renderedFont(locator: Locator) {
  return locator.evaluate(element => {
    const stack = getComputedStyle(element).fontFamily;
    const first = stack.split(',')[0].replaceAll('"', '').trim();
    const loaded = [...document.fonts].some(face => face.family.replaceAll('"', '') === first && face.status === 'loaded');
    return { stack, loaded };
  });
}

describe.skipIf(!existsSync(`${readerDirectory}/export.html`))('stored newspaper presentation', () => {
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

  it('should reopen with saved colors, fonts and ornament and use family defaults for omitted overrides', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createNewspaperIssue();
    issue.publication.designId = 'early-account';
    issue.publication.presentation = {
      schemaVersion: 1, rendererFamily: 'broadsheet',
      tokens: { paperColor: '#f0e0c0', inkColor: '#202020', accentColor: '#554433', bodyFontAssetId: 'font-libre-caslon-400', headingFontAssetId: 'font-bodoni-moda-700', mastheadFontAssetId: 'font-unifrakturmaguntia-400' },
      assets: { ornamentAssetId: 'steam-press-broadsheet.scrollwork' },
    };
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      const masthead = page.locator('.vd-title');
      const headline = page.locator('.vd-headline').first();
      const broadsheet = { schemaVersion: 1, rendererFamily: 'broadsheet' } as const;
      await mount(page, { ...issue, publication: { ...issue.publication, presentation: broadsheet } });
      const defaultMasthead = (await renderedFont(masthead)).stack;
      const defaultHeadline = (await renderedFont(headline)).stack;

      await mount(page, issue);
      const styles = await page.locator('#newspaper-export-root').evaluate(root => {
        const style = getComputedStyle(root);
        return {
          paper: getComputedStyle(root.querySelector('.vd-publication')!).backgroundColor,
          ink: style.color,
          accent: style.getPropertyValue('--vd-accent').trim(),
        };
      });
      expect(styles).toEqual({ paper: 'rgb(240, 224, 192)', ink: 'rgb(32, 32, 32)', accent: '#554433' });
      const fonts = await Promise.all([page.locator('.vd-prose').first(), headline, masthead].map(renderedFont));
      expect(fonts.map(font => font.loaded)).toEqual([true, true, true]);
      expect(new Set(fonts.map(font => font.stack)).size).toBe(3);
      expect(fonts[2].stack).not.toBe(defaultMasthead);
      const ornament = page.locator('.vd-masthead .vd-ornament');
      expect(await ornament.isVisible()).toBe(true);
      expect(await ornament.getAttribute('src')).toContain('assets/designs/steam-press-broadsheet/scrollwork.svg');
      expect(await ornament.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

      issue.publication.presentation = { ...broadsheet, tokens: { headingFontAssetId: 'font-bodoni-moda-700' } };
      await mount(page, issue);
      expect((await renderedFont(masthead)).stack).toBe(defaultMasthead);
      const headingOnly = await renderedFont(headline);
      expect(headingOnly.loaded).toBe(true);
      expect(headingOnly.stack).not.toBe(defaultHeadline);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('should underline inline links and keep the surrounding text color in the exported paper', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createNewspaperIssue();
    issue.items[0].body = [[
      { type: 'text', text: 'Napoleon', isName: true },
      { type: 'text', text: ' visits ' },
      { type: 'link', text: 'Paris', isName: true, target: { type: 'city', cityId: '1' } },
      { type: 'text', text: ' to discuss ' },
      { type: 'link', text: 'Mining', target: { type: 'pedia', entry: 'Mining' } },
      { type: 'text', text: ' on turn 12.' },
    ]];
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      await mount(page, issue);
      const paragraph = page.locator('.vd-prose p').first();
      expect(await paragraph.innerText()).toBe('Napoleon visits Paris to discuss Mining on turn 12.');
      expect(await paragraph.locator('.vd-number').textContent()).toBe('12');
      expect(await paragraph.getByRole('link', { name: 'Paris', exact: true }).isVisible()).toBe(true);
      expect(await paragraph.getByRole('link', { name: 'Mining', exact: true }).isVisible()).toBe(true);
      const color = await paragraph.evaluate(element => getComputedStyle(element).color);
      expect(await paragraph.locator('span.vd-name').evaluate(element => getComputedStyle(element).textDecorationLine))
        .toBe('none');
      expect(await paragraph.locator('a').evaluateAll(links => links.map(link => {
        const style = getComputedStyle(link);
        return { color: style.color, decoration: style.textDecorationLine };
      }))).toEqual([
        { color, decoration: 'underline' },
        { color, decoration: 'underline' },
      ]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('should put bylines before the prose and close each section with the saved motto', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createNewspaperIssue();
    issue.publication.motto = 'All power to the Party';
    issue.items[0].byline = [{ type: 'text', text: 'By the provincial desk' }];
    const page = await browser.newPage();
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      await mount(page, issue);
      expect(await page.locator('.vd-header .vd-motto').count()).toBe(0);
      for (const section of issue.pages) {
        await page.evaluate(pageId => window.voxDeorumNewspaperExport!.selectPage(pageId), section.id);
        const active = page.locator('.vd-page:not([hidden])');
        const motto = active.locator('.vd-motto');
        expect(await motto.textContent()).toBe(issue.publication.motto);
        const stories = await active.locator('.vd-storylist').boundingBox();
        expect((await motto.boundingBox())!.y).toBeGreaterThanOrEqual(stories!.y + stories!.height);
        if (section === issue.pages[0]) {
          const lead = active.locator('.vd-story--lead');
          const byline = (await lead.locator('.vd-byline').boundingBox())!;
          const prose = (await lead.locator('.vd-prose').boundingBox())!;
          expect(byline.y + byline.height).toBeLessThanOrEqual(prose.y);
        }
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  it('should measure readable fallback copy after a font failure and reopen another issue cleanly', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createNewspaperIssue();
    issue.publication.presentation = {
      schemaVersion: 1, rendererFamily: 'feed',
      tokens: { inkColor: '#314253', bodyFontAssetId: 'font-inter-400', headingFontAssetId: 'font-inter-800' },
    };
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    let blockedFont = false;
    await page.route('**/assets/fonts/inter-*.ttf', route => {
      blockedFont = true;
      return route.abort();
    });
    try {
      await page.goto(`${host.url}/newspaper/export.html`);
      await mount(page, issue);
      expect(blockedFont).toBe(true);
      const root = page.locator('#newspaper-export-root');
      const headline = page.getByText('Front page report', { exact: true });
      const body = page.locator('.vd-prose p').first();
      expect(await headline.isVisible()).toBe(true);
      expect(await body.innerText()).toBe('Body');
      for (const text of [headline, body]) {
        const font = await renderedFont(text);
        expect(font.stack).toContain('Arial, sans-serif');
        expect(font.loaded).toBe(false);
      }
      expect(await root.evaluate(element => getComputedStyle(element).color)).toBe('rgb(49, 66, 83)');
      const { capture, region } = await page.evaluate(() => window.voxDeorumNewspaperExport!.measurePage());
      expect(region.pageId).toBe('front');
      expect(capture.strips[0].clip.width).toBe(1200);
      expect(capture.strips[0].clip.height).toBeGreaterThan(0);

      const next = createNewspaperIssue();
      next.issueId = 'next-issue';
      next.publication = {
        title: 'The Morning Report', designId: 'steam-press-broadsheet', designVersion: '1',
        presentation: { schemaVersion: 1, rendererFamily: 'broadsheet' },
      };
      await mount(page, next);
      expect(await page.getByText('The Morning Report', { exact: true }).isVisible()).toBe(true);
      expect((await renderedFont(headline)).stack).toContain('Georgia, serif');
      expect((await renderedFont(body)).stack).toContain('Georgia, serif');
      expect(await root.evaluate(element => getComputedStyle(element).color)).not.toBe('rgb(49, 66, 83)');
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

});
