/** Exercise the single issue that the portal embeds, inside a frame in an installed browser. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Frame, Page } from 'playwright-core';
import type { IssueDocument } from '../../../../src/newspaper/contracts/issue.js';
import { launchInstalledBrowser } from '../../../../src/newspaper/export/browser.js';
import { readerDirectory, startNewspaperHost } from '../../../../src/newspaper/export/http.js';
import { createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

const paper = '/api/newspaper/game/papers/0?gameID=campaign-1&reveal=true';

/** Build two issues of one paper: the later links to a city, to the earlier issue, and to a missing one. */
function createPaper(): Map<string, IssueDocument> {
  const earlier = { ...createNewspaperIssue(), issueId: 'campaign-1/live/issue/7' };
  const later = { ...createNewspaperIssue(), issueId: 'campaign-1/live/issue/15' };
  const [front, ...others] = later.items;
  later.items = [{
    ...front,
    body: [[{ type: 'link', text: 'Corinth', isName: true, target: { type: 'city', cityId: '1' } }]],
    earlierReport: {
      label: 'Earlier report', summary: [[{ type: 'text', text: 'Before' }]],
      target: { type: 'article', issueId: earlier.issueId, itemId: 'analysis-item' },
    },
  }, ...others];
  return new Map([earlier, later].map(issue => [issue.issueId, issue]));
}

describe.skipIf(!existsSync(path.join(readerDirectory, 'issue.html')))('embedded newspaper issue', () => {
  let browser: Browser | undefined;
  let unavailable: string | undefined;
  let host: Awaited<ReturnType<typeof startNewspaperHost>>;
  const asked: string[] = [];
  beforeAll(async () => {
    try { browser = await launchInstalledBrowser(); }
    catch (error) { unavailable = String(error); }
    const issues = createPaper();
    host = await startNewspaperHost({ mountApplicationRoutes: app => {
      app.get('/portal', (_req, res) => { res.send('<!doctype html><body></body>'); });
      app.get('/api/newspaper/game/papers/0/issues/:issueId', (req, res) => {
        asked.push(req.originalUrl);
        const issue = issues.get(req.params.issueId);
        if (issue) res.json(issue);
        else res.status(404).json({ error: 'The issue was not found.' });
      });
    } });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await host?.close();
  });

  /** Put the issue page in a frame of a portal page and wait until it reports back. */
  async function embed(page: Page, query: Record<string, string>): Promise<Frame> {
    if (page.url() === 'about:blank') await page.goto(`${host.url}/portal`);
    await page.evaluate(address => new Promise<void>(resolve => {
      const messages: unknown[] = Object.assign(window, { messages: [] }).messages;
      window.addEventListener('message', event => { messages.push(event.data); resolve(); });
      document.body.innerHTML = `<iframe src="${address}" width="1000" height="600"></iframe>`;
    }), `/newspaper/issue.html?${new URLSearchParams({ paper, ...query })}`);
    return page.frames()[1];
  }

  /** Read what the portal page has heard. */
  const heard = (page: Page) => page.evaluate(() => (window as unknown as { messages: unknown[] }).messages);

  it('should keep votes and the open page, drop game links, and close on Escape', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      const issue = { issue: 'campaign-1/live/issue/15' };
      let frame = await embed(page, issue);
      expect(await heard(page)).toEqual([{ type: 'newspaper-ready' }]);
      expect(asked.at(-1)).toMatch(/\?gameID=campaign-1&reveal=true$/);
      expect(await frame.getByText('Corinth').first().evaluate(node => node.closest('a'))).toBeNull();
      await frame.locator('.vd-vote[data-vd-vote-value="up"]:visible').first().click();
      await frame.getByRole('tab', { name: 'Analysis' }).click();
      await page.keyboard.press('Escape');
      await expect.poll(() => heard(page)).toContainEqual({ type: 'newspaper-close' });

      frame = await embed(page, issue);
      expect(await frame.getByRole('tab', { name: 'Analysis' }).getAttribute('aria-selected')).toBe('true');
      await frame.getByRole('tab', { name: 'Front' }).click();
      expect(await frame.locator('.vd-vote[data-vd-vote-value="up"]:visible').first().getAttribute('aria-pressed')).toBe('true');
    } finally { await page.close(); }
  });

  it('should open an earlier report in its own issue', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      const frame = await embed(page, { issue: 'campaign-1/live/issue/15' });
      await frame.getByRole('link', { name: 'Earlier report' }).first().click();
      await frame.locator('#issue[data-issue-id="campaign-1/live/issue/7"] [data-item-id="analysis-item"] .vd-headline:focus').waitFor();
    } finally { await page.close(); }
  });

  it('should show a cover that cannot be used', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      const frame = await embed(page, { issue: 'campaign-1/live/issue/15', still: '' });
      for (let press = 0; press < 3; press++) await page.keyboard.press('Tab');
      expect(await frame.evaluate(() => document.activeElement === document.body)).toBe(true);
      await page.mouse.click(500, 80);
      expect(await frame.evaluate(() => sessionStorage.length)).toBe(0);
    } finally { await page.close(); }
  });

  it('should explain an issue that cannot be shown', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    try {
      let frame = await embed(page, { issue: 'missing' });
      expect(await heard(page)).toEqual([{ type: 'newspaper-error', message: 'The issue was not found.' }]);
      expect(await frame.getByRole('alert').innerText()).toBe('The issue was not found.');
      frame = await embed(page, { paper: 'https://example.com/api/newspaper/game/papers/0', issue: 'x' });
      expect(await frame.getByRole('alert').isVisible()).toBe(true);
    } finally { await page.close(); }
  });
});
