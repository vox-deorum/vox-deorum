/** Exercise shared newspaper reading and recording generation in an installed browser. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page, Route } from 'playwright-core';
import { createNewspaperPreview } from '../../../../src/newspaper/cli/preview.js';
import type { ArchiveIssue } from '../../../../src/newspaper/contracts/archive.js';
import type { CandidateCoverage, CheckCoverage, RunCoverage, TemplateCoverage } from '../../../../src/newspaper/contracts/coverage.js';
import type { ReplayState } from '../../../../src/newspaper/contracts/replay.js';
import { launchInstalledBrowser } from '../../../../src/newspaper/export/browser.js';
import { readerDirectory, startNewspaperHost } from '../../../../src/newspaper/export/http.js';
import { mountReplayRoutes } from '../../../../src/newspaper/replay/http.js';
import { ReplaySession } from '../../../../src/newspaper/replay/session.js';
import { createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';
import { createReplayRecording, writeReplayPublicationCatalogue } from '../../../helpers/newspaper-replay.js';

/** Make an unfinished run ready to check its next cutoff. */
function session(): ReplayState {
  return {
    settings: { databasePath: 'controlled.db', receiverPlayerID: 0, fromTurn: 10, toTurn: 15, publicationInterval: 5, durationUnit: 'recordedTurns', comparisonTurns: 0 },
    runId: 'run-1', outputPath: 'controlled-output.db', preferences: { frequencyStandardTurns: 5, llmEnabled: false },
    speed: { multiplier: 1, source: 'assumedStandard', recordedName: null, label: 'Controlled pace' },
    publicationIntervalTurns: 5, comparisonTurns: 0, cursor: { cutoffTurn: 10, previousCheckTurn: 9, finished: false },
  };
}

/** Create an edition with independent article provenance for the browser to display. */
function savedIssue(issueId = 'issue-1', turn = 12): ArchiveIssue {
  const issue = { ...createNewspaperIssue(), issueId, cutoff: { turn, label: `Turn ${turn}` } };
  return {
    issue,
    index: {
      issueId: issue.issueId, runId: 'run-1', receiverPlayerID: 0, cutoffTurn: turn,
      title: issue.publication.title, itemCount: issue.items.length, leadHeadline: null,
    },
    votes: {},
    articles: issue.items.map(item => ({
      id: item.id, issueId: issue.issueId, turn, tags: item.tags, seriesKeys: item.seriesKeys, templateIds: ['controlled-template'], triggerIds: ['controlled-trigger'],
      importance: 5, headline: item.headline, evidenceSummary: 'Controlled evidence summary', sources: [{ table: 'PlayerSummaries', id: 3, turn: 12, createdAt: 123 }], fingerprint: `controlled/${turn}/${item.id}`,
    })),
  };
}

/** Build a funnel with the given counts and zeros elsewhere. */
function funnel(counts: Partial<TemplateCoverage['funnel']> = {}): TemplateCoverage['funnel'] {
  return { partial: 0, matched: 0, unprintable: 0, ineligible: 0, zeroWeight: 0, noVariants: 0, candidates: 0, ...counts };
}

/** Build one template's run coverage with empty defaults. */
function template(id: string, desk: string, tags: string[], rules: string[], stage: TemplateCoverage['stage'], extra: Partial<TemplateCoverage> = {}): TemplateCoverage {
  return { id, desk, tags, rules, stage, printed: 0, funnel: funnel(), outcomes: {}, scoreTurn: null, bestScore: null, floor: null, printedTurns: [], ...extra };
}

/** Build run coverage with templates spread over three desks and several stages. */
function runCoverage(): RunCoverage {
  return {
    checks: 3, published: 2, turns: { from: 10, to: 20 }, uncoveredIssues: 1,
    templates: [
      template('trade-report', 'economy', ['economy'], ['trade-change'], 'printed', { printed: 2, printedTurns: [20, 12] }),
      template('war-front', 'war', ['military'], ['front-shift'], 'passed-over', {
        funnel: funnel({ matched: 6, candidates: 6 }), outcomes: { outranked: 5, conflict: 1 }, scoreTurn: 15, bestScore: 41, floor: 58,
      }),
      template('city-riot', 'cities-conflict', ['cities'], ['city-unrest', 'city-starving'], 'not-together', { funnel: funnel({ partial: 4 }) }),
      template('siege-report', 'cities-conflict', ['cities', 'military'], ['city-under-siege'], 'not-fired'),
    ],
    rules: [
      { id: 'trade-change', subject: 'player', checks: 3, subjects: 24, fired: 3, firedChecks: 2, stops: [] },
      { id: 'front-shift', subject: 'player', checks: 3, subjects: 24, fired: 6, firedChecks: 3, stops: [] },
      { id: 'city-unrest', subject: 'city', checks: 3, subjects: 60, fired: 2, firedChecks: 2, stops: [] },
      { id: 'city-starving', subject: 'city', checks: 3, subjects: 60, fired: 2, firedChecks: 2, stops: [] },
      { id: 'city-under-siege', subject: 'city', checks: 3, subjects: 60, fired: 0, firedChecks: 0, stops: [
        { key: 'false:0', kind: 'false', guard: 0, source: 'city.is.besieged', reached: 60, count: 55 },
        { key: 'hidden:1', kind: 'hidden', guard: 1, source: 'city.owner.visible', reached: 5, count: 5 },
      ] },
    ],
  };
}

/** Build one check's coverage where eleven candidates lost (the weakest found no slot), one roundup printed and one was merged. */
function checkCoverage(turn: number): CheckCoverage {
  const losing = Array.from({ length: 11 }, (_, index): CandidateCoverage => ({
    id: `losing-${index}`, template: 'war-front', subject: `player:${index}`, rules: ['front-shift'],
    importance: 3, score: 50 - index, outcome: index === 10 ? 'unplaced' : index % 2 ? 'conflict' : 'outranked',
  }));
  return {
    turn, status: 'published', printedFloor: 58, rules: {}, templates: {},
    candidates: [
      ...losing.reverse(),
      { id: 'printed', template: 'controlled-template', subject: 'player:0', rules: ['controlled-trigger'], importance: 5, score: 61, outcome: 'printed' },
      { id: 'absorbed', template: 'trade-report', subject: 'player:1', rules: ['trade-change'], importance: 2, score: 70, outcome: 'merged', mergedInto: 'printed' },
    ],
  };
}

/** Fulfill a request with the real host's transport. */
async function json(route: Route, body: unknown, status = 200): Promise<void> {
  await route.fulfill({ status, json: body });
}

/** Open Recorded mode and wait for the recording controls to be ready. */
async function openRecorded(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Recorded', exact: true }).click();
  await page.locator('#replay-generate:enabled').waitFor();
}

/** Open Recording and a nested set of options when needed. */
async function recordingOptions(page: Page, nested?: 'Advanced' | 'Saved run'): Promise<void> {
  const settings = page.locator('#recording-details');
  if ((await settings.getAttribute('open')) === null) await settings.locator(':scope > summary').click();
  if (nested) {
    const summary = settings.locator('summary').filter({ hasText: nested });
    if (!(await summary.evaluate(node => (node.parentElement as HTMLDetailsElement).open))) await summary.click();
  }
}

/** Wait for the current computation to finish or stop. */
async function settled(page: Page): Promise<void> {
  await page.locator('#replay-generate:enabled').waitFor();
  expect(await page.locator('[data-replay-error]').isVisible()).toBe(false);
}

describe.skipIf(!existsSync(path.join(readerDirectory, 'index.html')))('replay browser workflow', () => {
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

  it('should preview the selected civilization title and restore the default when cleared', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    try {
      await page.goto(`${host.url}/newspaper/`);
      const designs = page.locator('#preview-design');
      await designs.selectOption('endless-scroll');
      const masthead = page.locator('[data-publication-design="endless-scroll"] .vd-title');
      const civilization = page.getByRole('textbox', { name: 'Civilization' });
      expect(await masthead.innerText()).toBe('The Agora Feed');
      const sampleName = 'New Zealand';
      await civilization.fill(sampleName);
      await civilization.press('Tab');
      await masthead.filter({ hasText: sampleName }).waitFor();
      await civilization.fill('');
      await civilization.press('Tab');
      await masthead.getByText('The Agora Feed', { exact: true }).waitFor();
    } finally {
      await page.close();
    }
  });

  it('should stop and continue an Epic recording, then reopen its saved run after restart', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const recording = await createReplayRecording('Epic', [6, 23]);
    const output = path.join(path.dirname(recording.filename), 'run.sqlite');
    const catalogue = await writeReplayPublicationCatalogue(recording.filename);
    let state = new ReplaySession();
    const replayHost = await startNewspaperHost({ mountApplicationRoutes: app => mountReplayRoutes(app, () => state) });
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const second = new Promise<void>(resolve => { releaseSecond = resolve; });
    const cutoffs: number[] = [];
    await page.route('**/api/newspaper/replay/advance?view=summary', async route => {
      if (!cutoffs.length) await first;
      if (cutoffs.length === 1) await second;
      const response = await route.fetch();
      cutoffs.push((await response.json()).session.cursor.cutoffTurn);
      await route.fulfill({ response });
    });
    try {
      await page.goto(`${replayHost.url}/newspaper/`);
      await openRecorded(page);
      await recordingOptions(page, 'Saved run');
      await page.getByLabel('Recording database').fill(recording.filename);
      await page.locator('[name=outputPath]').fill(output);
      await page.getByLabel('First turn').fill('6');
      await page.getByLabel('Last turn').fill('23');
      await recordingOptions(page, 'Advanced');
      await page.locator('[name=editorialConfigDirectory]').fill(catalogue);
      const firstRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/advance'));
      await page.locator('#replay-generate').click();
      await firstRequest;
      await page.locator('#replay-stop').click();
      releaseFirst();
      await settled(page);
      expect(cutoffs).toEqual([6]);
      const editions = page.locator('#recorded-edition');
      const firstIssue = page.getByRole('tabpanel').locator('.vd-story').filter({ hasText: /War declared/i });
      await firstIssue.waitFor();
      expect(await editions.locator('option:checked').textContent()).toBe('Turn 6');
      const vote = firstIssue.locator('[data-vd-vote-value=up]');
      await vote.click();

      await page.locator('#replay-continue').click();
      await vote.focus();
      releaseSecond();
      await settled(page);
      expect(cutoffs).toEqual([6, 14, 22, 23]);
      expect(await editions.getByRole('option', { name: 'Turn 23' }).count()).toBe(1);
      expect(await editions.locator('option:checked').textContent()).toBe('Turn 6');
      expect(await vote.evaluate(node => node === document.activeElement)).toBe(true);

      await state.close();
      state = new ReplaySession();
      await page.reload();
      await openRecorded(page);
      await recordingOptions(page, 'Saved run');
      await page.locator('#replay-resume').click();
      await settled(page);
      expect(await page.locator('#replay-status').innerText()).toContain('Checked through turn 23');
      expect(await editions.locator('option:checked').textContent()).toBe('Turn 23');
      expect(cutoffs).toEqual([6, 14, 22, 23]);
      await page.reload();
      await openRecorded(page);
      await editions.selectOption({ label: 'Turn 6' });
      await vote.and(page.locator('[aria-pressed=true]')).waitFor();
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        expect(await page.getByRole('tabpanel').evaluate(region => region.scrollWidth <= region.clientWidth)).toBe(true);
      }
      expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
    } finally {
      releaseFirst();
      releaseSecond();
      await page.close();
      await state.close();
      await replayHost.close();
      await recording.cleanup();
    }
  }, 60_000);

  it('should keep the open edition when a batch publishes a newer one while the Edition picker has focus', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const recording = await createReplayRecording('Epic', [6, 23]);
    const output = path.join(path.dirname(recording.filename), 'run.sqlite');
    const catalogue = await writeReplayPublicationCatalogue(recording.filename);
    const state = new ReplaySession();
    const replayHost = await startNewspaperHost({ mountApplicationRoutes: app => mountReplayRoutes(app, () => state) });
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const second = new Promise<void>(resolve => { releaseSecond = resolve; });
    let advances = 0;
    await page.route('**/api/newspaper/replay/advance?view=summary', async route => {
      advances += 1;
      if (advances === 1) await first;
      if (advances === 2) await second;
      await route.continue();
    });
    try {
      await page.goto(`${replayHost.url}/newspaper/`);
      await openRecorded(page);
      await recordingOptions(page, 'Saved run');
      await page.getByLabel('Recording database').fill(recording.filename);
      await page.locator('[name=outputPath]').fill(output);
      await page.getByLabel('First turn').fill('6');
      await page.getByLabel('Last turn').fill('23');
      await recordingOptions(page, 'Advanced');
      await page.locator('[name=editorialConfigDirectory]').fill(catalogue);
      const firstRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/advance'));
      await page.locator('#replay-generate').click();
      await firstRequest;
      await page.locator('#replay-stop').click();
      releaseFirst();
      await settled(page);
      const editions = page.locator('#recorded-edition');
      // Only the Turn 6 issue carries the war story, so its presence tells the two editions apart.
      const warStory = page.getByRole('tabpanel').locator('.vd-story').filter({ hasText: /War declared/i });
      await warStory.waitFor();
      expect(await editions.locator('option:checked').textContent()).toBe('Turn 6');

      const secondRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/advance'));
      await page.locator('#replay-continue').click();
      await secondRequest;
      await editions.focus();
      releaseSecond();
      await settled(page);
      expect(await page.locator('#replay-status').innerText()).toContain('Complete · 1 edition published.');
      expect(await editions.getByRole('option', { name: 'Turn 23' }).count()).toBe(1);
      expect(await editions.locator('option:checked').textContent()).toBe('Turn 6');
      expect(await editions.evaluate(node => node === document.activeElement)).toBe(true);
      expect(await warStory.count()).toBe(1);

      await editions.selectOption({ label: 'Turn 23' });
      await warStory.waitFor({ state: 'detached' });
      expect(await page.getByRole('tabpanel').locator('.vd-story').count()).toBeGreaterThan(0);
    } finally {
      releaseFirst();
      releaseSecond();
      await page.close();
      await state.close();
      await replayHost.close();
      await recording.cleanup();
    }
  }, 60_000);

  it('should load a linked source fixture and check a recording with the default player', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const recording = await createReplayRecording();
    const preview = await createNewspaperPreview({ port: 0 });
    const page = await browser.newPage();
    try {
      await page.goto(`${preview.url}/preview.html?fixture=endless-scroll-ordinary`);
      await page.getByText('Trade grows. So does our dependence.', { exact: true }).waitFor();
      await openRecorded(page);
      await recordingOptions(page, 'Advanced');
      expect(await page.getByLabel('Player ID').inputValue()).toBe('0');
      await page.getByLabel('Recording database').fill(recording.filename);
      await page.getByLabel('First turn').fill('10');
      await page.getByLabel('Last turn').fill('10');
      await page.getByLabel('Replay purpose').selectOption('false');
      await page.locator('#replay-generate').click();
      await settled(page);
      expect(await page.locator('#replay-status').innerText()).toContain('1 evidence check completed');
    } finally {
      await page.close();
      await preview.close();
      await recording.cleanup();
    }
  }, 60_000);

  it('should filter visible coverage and distinguish passed-over candidates from missing coverage', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    const detail = savedIssue();
    const older = savedIssue('older-issue', 10);
    // A saved tag that this run lacks must not hide every template.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('vox-deorum.newspaper.coverage', JSON.stringify({ grouping: 'desk', tag: 'naval', stage: '', hidePrinted: false }));
    });
    await page.route('**/api/newspaper/replay**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith('/coverage')) return json(route, runCoverage());
      if (pathname.endsWith('/coverage/12')) return json(route, checkCoverage(12));
      if (pathname.endsWith('/coverage/10')) return json(route, { error: 'No saved coverage' }, 404);
      if (pathname.endsWith('/issues')) return json(route, { issues: [detail.index, older.index] });
      if (pathname.endsWith('/issues/older-issue')) return json(route, older);
      if (pathname.includes('/issues/')) return json(route, detail);
      return json(route, session());
    });
    try {
      await page.goto(`${host.url}/newspaper/`);
      await openRecorded(page);
      await page.getByRole('tabpanel').getByText('Front page report').waitFor();
      await page.locator('#replay-diagnostics > summary').click();
      const tree = page.locator('#coverage-tree');
      await tree.getByText('cities-conflict', { exact: true }).click();
      const siege = tree.locator('summary').filter({ hasText: 'siege-report' });
      await siege.getByText('Rule never fired', { exact: true }).waitFor();
      await siege.click();
      await tree.getByRole('row').filter({ hasText: 'city.is.besieged' }).getByRole('cell', { name: '55' }).waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      const grouping = page.locator('[data-coverage-control=grouping]');
      const stage = page.locator('[data-coverage-control=stage]');
      const tag = page.locator('[data-coverage-control=tag]');
      const hidePrinted = page.locator('[data-coverage-control=hide-printed]');
      const search = page.locator('[data-coverage-control=search]');
      await grouping.selectOption('tag');
      await tree.getByText('military', { exact: true }).click();
      const military = tree.locator('[data-coverage-group=military]');
      await military.getByText('siege-report', { exact: true }).waitFor();
      await military.getByText('war-front', { exact: true }).waitFor();
      expect(await tree.getByText('economy', { exact: true }).isVisible()).toBe(true);
      await hidePrinted.check();
      expect(await tree.getByText('economy', { exact: true }).isVisible()).toBe(false);
      await stage.selectOption('passed-over');
      await search.fill('front-shift');
      await tree.getByText('Passed over', { exact: true }).waitFor();
      expect(await tree.getByText('siege-report', { exact: true }).isVisible()).toBe(false);
      await search.fill('city-under-siege');
      expect(await tree.getByText('war-front', { exact: true }).isVisible()).toBe(false);
      await search.fill('');
      expect(await tree.getByText('military', { exact: true }).isVisible()).toBe(true);
      await tag.selectOption('cities');
      expect(await tree.getByText('military', { exact: true }).isVisible()).toBe(false);

      const diagnostics = page.locator('#page-items');
      await diagnostics.getByRole('heading', { name: /not printed.*turn 12/i }).waitFor();
      await diagnostics.getByRole('listitem').filter({ hasText: /Front page report.*score 61/s }).waitFor();
      const candidates = diagnostics.locator('ol > li:visible');
      expect(await candidates.count()).toBe(10);
      expect(await candidates.first().innerText()).toMatch(/player:0.*outranked.*score 50/);
      expect(await candidates.filter({ hasText: /merged|controlled-template/ }).count()).toBe(0);
      await diagnostics.getByText('Show 1 more').click();
      await candidates.filter({ hasText: /player:10.*found no slot/ }).waitFor();
      expect(await candidates.count()).toBe(11);

      await page.locator('#recorded-edition').selectOption({ label: 'Turn 10' });
      await diagnostics.getByText(/no saved coverage/i).waitFor();
      expect(await candidates.count()).toBe(0);

      await page.reload();
      await openRecorded(page);
      await page.locator('#replay-diagnostics > summary').click();
      await tree.locator('[data-coverage-shown]').waitFor();
      expect(await grouping.inputValue()).toBe('tag');
      expect(await stage.inputValue()).toBe('passed-over');
      expect(await tag.inputValue()).toBe('cities');
      expect(await hidePrinted.isChecked()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it('should restyle a saved edition and reset Breaking for an edition without a lead', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    const detail = savedIssue();
    detail.votes['analysis-item'] = 1;
    detail.issue.publication.presentation.tokens = { inkColor: '#223344' };
    const brief = savedIssue('brief-edition', 13);
    brief.issue.pages[0].hasLead = false;
    brief.issue.items[0].headline = [{ type: 'text', text: 'Brief edition report' }];
    await page.route('**/api/newspaper/replay**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith('/issues')) return json(route, { issues: [detail.index, brief.index] });
      if (pathname.endsWith('/issues/brief-edition')) return json(route, brief);
      if (pathname.includes('/issues/')) return json(route, detail);
      return json(route, session());
    });
    try {
      await page.goto(`${host.url}/newspaper/`);
      await openRecorded(page);
      const editions = page.locator('#recorded-edition');
      const title = page.locator('.vd-title');
      const analysis = page.getByRole('tab', { name: 'Analysis' });
      const front = page.getByRole('tab', { name: 'Front' });
      const activePage = page.getByRole('tabpanel');
      const design = page.locator('#recorded-design');
      const layout = page.locator('#recorded-layout');
      const tint = page.locator('#recorded-tint');
      const voted = activePage.locator('[data-vd-vote-value=up][aria-pressed=true]');
      const headline = activePage.locator('.vd-headline');
      await editions.selectOption({ label: 'Turn 12' });
      await activePage.getByText('Front page report').waitFor();
      const savedSize = await headline.evaluate(node => getComputedStyle(node).fontSize);
      await design.selectOption('cracked-oracle-shell');
      const ordinarySize = await headline.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
      await analysis.click();
      await layout.selectOption('breaking');
      await page.locator('#recorded-custom-tint').fill('#123456');
      expect(await title.evaluate(node => getComputedStyle(node).color)).toBe('rgb(68, 42, 21)');
      expect(await analysis.evaluate(node => getComputedStyle(node).color)).toBe('rgb(18, 52, 86)');
      expect(await analysis.getAttribute('aria-selected')).toBe('true');
      expect(await activePage.getByText('Analysis body').isVisible()).toBe(true);
      expect(await voted.isVisible()).toBe(true);
      await front.click();
      expect(await headline.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThan(ordinarySize);

      await analysis.click();
      await design.selectOption('');
      await layout.selectOption('');
      await tint.selectOption('');
      expect(await title.innerText()).toBe('The Daily Deorum');
      expect(await title.evaluate(node => getComputedStyle(node).color)).toBe('rgb(34, 51, 68)');
      expect(await activePage.getByText('Analysis body').isVisible()).toBe(true);
      expect(await voted.isVisible()).toBe(true);

      await front.click();
      expect(await headline.evaluate(node => getComputedStyle(node).fontSize)).toBe(savedSize);
      await layout.selectOption('breaking');
      await editions.selectOption({ label: 'Turn 13' });
      await activePage.getByText('Brief edition report').waitFor();
      expect(await layout.locator('option[value=breaking]').isDisabled()).toBe(true);
      expect(await layout.inputValue()).toBe('');
      expect(await activePage.locator('.vd-story--lead').count()).toBe(0);
      await editions.selectOption({ label: 'Turn 12' });
      await analysis.click();
      await voted.waitFor();
      expect(await title.evaluate(node => getComputedStyle(node).color)).toBe('rgb(34, 51, 68)');
    } finally { await page.close(); }
  }, 60_000);

  it('should use the latest queued vote at the next check even after switching to Mockups', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    const state = session();
    const detail = savedIssue();
    let releaseVote!: () => void;
    const votePending = new Promise<void>(resolve => { releaseVote = resolve; });
    let voteAtCheck: number | undefined;
    await page.route('**/api/newspaper/replay**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith('/votes')) {
        const input = route.request().postDataJSON();
        if (input.value === 1) await votePending;
        detail.votes[input.itemId] = input.value;
        return json(route, state);
      }
      if (pathname.endsWith('/advance')) {
        voteAtCheck = detail.votes['shared-item'];
        state.cursor = { cutoffTurn: 15, previousCheckTurn: 10, finished: true };
        return json(route, { session: state, check: { status: 'skipped', reason: 'No eligible stories' } });
      }
      if (pathname.endsWith('/issues')) return json(route, { issues: [detail.index] });
      if (pathname.includes('/issues/')) return json(route, detail);
      return json(route, state);
    });
    try {
      await page.goto(`${host.url}/newspaper/`);
      await openRecorded(page);
      const up = page.getByRole('tabpanel').locator('[data-vd-vote-value=up]');
      const down = page.getByRole('tabpanel').locator('[data-vd-vote-value=down]');
      const firstRequest = page.waitForRequest(request => request.url().endsWith('/votes'));
      await up.click();
      await firstRequest;
      await down.click();
      await page.locator('#replay-continue').click();
      await page.getByRole('button', { name: 'Mockups', exact: true }).click();
      await page.locator('#reader-root[data-issue-id^=preview-] .vd-headline').first().waitFor();
      releaseVote();

      await openRecorded(page);
      await page.locator('#replay-diagnostics > summary').click();
      await page.locator('#check-view').getByText(/turn 15.*no eligible stories/i).waitFor();
      expect(voteAtCheck).toBe(-1);
      await down.and(page.locator('[aria-pressed=true]')).waitFor();
    } finally {
      releaseVote();
      await page.close();
    }
  }, 60_000);

  it('should restore a refused vote without losing a later vote or leaving Analysis', async context => {
    if (!browser) { context.skip(unavailable); return; }
    const page = await browser.newPage();
    const detail = savedIssue();
    detail.votes['analysis-item'] = -1;
    detail.issue.items.push({
      ...detail.issue.items[1], id: 'another-analysis', headline: [{ type: 'text', text: 'Second analysis report' }],
    });
    detail.issue.pages[1].itemIds.push('another-analysis');
    await page.route('**/api/newspaper/replay**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith('/votes')) {
        const input = route.request().postDataJSON();
        if (input.itemId === 'analysis-item') return json(route, { error: 'Vote refused' }, 500);
        detail.votes[input.itemId] = input.value;
        return json(route, session());
      }
      if (pathname.endsWith('/issues')) return json(route, { issues: [detail.index] });
      if (pathname.includes('/issues/')) return json(route, detail);
      return json(route, session());
    });
    try {
      await page.goto(`${host.url}/newspaper/`);
      await openRecorded(page);
      const analysis = page.getByRole('tab', { name: 'Analysis' });
      await analysis.click();
      const panel = page.getByRole('tabpanel');
      // Vote on both stories before the first refusal can return to the browser.
      await panel.evaluate(node => {
        for (const button of node.querySelectorAll<HTMLButtonElement>('[data-vd-vote-value=up]')) button.click();
      });
      const restored = panel.locator('[data-item-id=analysis-item] [data-vd-vote-value=down][aria-pressed=true]');
      const saved = panel.locator('[data-item-id=another-analysis] [data-vd-vote-value=up][aria-pressed=true]');
      await page.locator('#reader-note').getByText(/vote refused/i).waitFor();
      await restored.waitFor();
      expect(await saved.isVisible()).toBe(true);
      expect(await analysis.getAttribute('aria-selected')).toBe('true');

      await page.reload();
      await openRecorded(page);
      await analysis.click();
      await restored.waitFor();
      await saved.waitFor();
    } finally { await page.close(); }
  }, 60_000);
});
