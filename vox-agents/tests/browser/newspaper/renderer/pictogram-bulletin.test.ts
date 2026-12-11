/** Verify that the Pictogram Bulletin reads evidence first and distinguishes missing returns from zero. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Locator } from 'playwright-core';
import { launchInstalledBrowser } from '../../../../src/newspaper/export/browser.js';
import { readerDirectory, startNewspaperHost } from '../../../../src/newspaper/export/http.js';
import { defaultRenderProfile } from '../../../../src/newspaper/renderer/layout.js';
import { createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

/** One evidence cell's printed value and its drawn crates, measured in the browser. */
interface EvidenceCell {
  text: string;
  marked: boolean;
  crates: Array<{ width: number; height: number; fill: string; clip: string }>;
}

/** Read each body cell's value and the crates the reader drew for it. */
function readCells(cells: Locator): Promise<EvidenceCell[]> {
  return cells.evaluateAll(entries => entries.map(cell => ({
    text: cell.textContent ?? '',
    marked: cell.querySelector('.vd-evidence-symbols') !== null,
    crates: Array.from(cell.querySelectorAll<HTMLElement>('.vd-evidence-crate'), crate => ({
      width: crate.getBoundingClientRect().width,
      height: crate.getBoundingClientRect().height,
      fill: crate.style.getPropertyValue('--vd-crate-fill'),
      clip: getComputedStyle(crate).clipPath,
    })),
  })));
}

/** Read the painted share from a crate's computed inset clip path. */
function paintedShare(clip: string): number {
  const inset = clip.match(/inset\(([^)]*)\)/);
  if (!inset) return 100;
  const right = inset[1].split(/\s+/).find(part => part.endsWith('%')) ?? '0%';
  return 100 - Number.parseFloat(right);
}

describe.skipIf(!existsSync(`${readerDirectory}/export.html`))('Pictogram Bulletin evidence', () => {
  let browser: Browser | undefined;
  let host: Awaited<ReturnType<typeof startNewspaperHost>>;
  let unavailable: string | undefined;

  beforeAll(async () => {
    try { browser = await launchInstalledBrowser(); }
    catch (error) { unavailable = String(error); }
    host = await startNewspaperHost();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await host?.close();
  });

  it('should show comparable percentages before the prose and leave missing or mixed values uncharted', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const issue = createNewspaperIssue();
    issue.publication.designId = 'pictogram-bulletin';
    issue.publication.presentation.rendererFamily = 'folio';
    issue.pages = issue.pages.filter(page => page.layout === 'analysis');
    issue.items = issue.items.filter(item => issue.pages[0].itemIds.includes(item.id));
    const evidence = {
      title: 'Trade share',
      description: 'Largest partner share of foreign trade income',
      columns: ['Turn', 'Share'],
      rows: [
        { label: 'First', values: ['30%'] },
        { label: 'Second', values: ['No record'], hasMissingValues: true },
        { label: 'Third', values: ['0%'] },
        { label: 'Fourth', values: ['60%'] },
      ],
    };
    issue.items[0].evidenceTable = evidence;
    const browserContext = await browser.newContext({ serviceWorkers: 'block' });
    const origin = new URL(host.url).origin;
    const outsideRequests: string[] = [];
    try {
      await browserContext.route('**/*', route => {
        const url = route.request().url();
        if (new URL(url).origin === origin) return route.continue();
        outsideRequests.push(url);
        return route.abort();
      });
      const page = await browserContext.newPage();
      await page.goto(`${host.url}/newspaper/export.html`);
      const mount = (paperWidth: number) => page.evaluate(({ issue, profile }) =>
        window.voxDeorumNewspaperExport!.mount(issue, profile), {
        issue, profile: { ...defaultRenderProfile, paperWidth },
      });
      /** Mount one case and read the plate, the prose below it, and every cell. */
      const readPlate = async (paperWidth: number) => {
        await mount(paperWidth);
        const label = `at ${paperWidth}px`;
        const plateBox = (await page.locator('.vd-evidence').boundingBox())!;
        const proseBox = (await page.locator('.vd-prose').first().boundingBox())!;
        // The whole plate, including its key, prints before the prose.
        expect(plateBox.y + plateBox.height, label).toBeLessThanOrEqual(proseBox.y);
        const cells = await readCells(page.getByRole('table', { name: /Trade share/ }).locator('tbody td'));
        return { label, cells };
      };

      for (const paperWidth of [320, 1100]) {
        const { label, cells } = await readPlate(paperWidth);
        expect(cells.map(cell => cell.text), label).toEqual(evidence.rows.map(row => row.values[0]));
        expect(cells.map(cell => cell.crates.length), label).toEqual([3, 0, 0, 6]);
        expect(cells[1].marked, label).toBe(false);
        expect(cells[2].marked, label).toBe(true);
        const crates = cells.flatMap(cell => cell.crates);
        expect(crates.every(crate => crate.width > 0 && crate.height > 0), label).toBe(true);
        // Every crate uses the same unit size.
        expect(Math.max(...crates.map(crate => crate.width)) - Math.min(...crates.map(crate => crate.width)), label)
          .toBeLessThanOrEqual(0.5);
        expect(Math.max(...crates.map(crate => crate.height)) - Math.min(...crates.map(crate => crate.height)), label)
          .toBeLessThanOrEqual(0.5);
        // Whole values paint every crate in full.
        expect(crates.map(crate => paintedShare(crate.clip)), label).toEqual(crates.map(() => 100));
        expect(await page.locator('.vd-evidence-key').textContent(), label).toContain('partial crate');
      }

      evidence.rows[3].values = ['35%'];
      for (const paperWidth of [320, 1100]) {
        const { label, cells } = await readPlate(paperWidth);
        expect(cells.map(cell => cell.text), label).toEqual(['30%', 'No record', '0%', '35%']);
        expect(cells.map(cell => cell.crates.length), label).toEqual([3, 0, 0, 4]);
        const partial = cells[3].crates;
        expect(partial.map(crate => paintedShare(crate.clip)), label).toEqual([100, 100, 100, 50]);
        expect(Math.max(...partial.map(crate => crate.width)) - Math.min(...partial.map(crate => crate.width)), label)
          .toBeLessThanOrEqual(0.5);
      }

      evidence.rows[2].values = ['4 routes'];
      for (const paperWidth of [320, 1100]) {
        const { label, cells } = await readPlate(paperWidth);
        expect(cells.map(cell => cell.text), label).toEqual(['30%', 'No record', '4 routes', '35%']);
        // A non-percentage value leaves the table plain, with no crates or key.
        expect(cells.every(cell => !cell.marked && cell.crates.length === 0), label).toBe(true);
        expect(await page.locator('.vd-evidence-reading').count(), label).toBe(0);
        expect(await page.locator('.vd-evidence-key').count(), label).toBe(0);
      }
      expect(outsideRequests).toEqual([]);
    } finally {
      await browserContext.close();
    }
  }, 60_000);
});
