import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createReplayCliOptions, laterIssueLinkingTo, savedArchives } from '../../../helpers/newspaper-cli-replay.js';
import { createReplayRecording } from '../../../helpers/newspaper-replay.js';
import type { NewspaperCliOptions } from '../../../../src/newspaper/cli/options.js';
import { newspaperReportHtml, runNewspaperReplay, type NewspaperRunManifest } from '../../../../src/newspaper/cli/replay.js';
import type { ReplayVariantAudit } from '../../../../src/newspaper/cli/variant-audit.js';
import { issueDocumentSchema } from '../../../../src/newspaper/contracts/issue.js';
import { ReplaySession } from '../../../../src/newspaper/replay/session.js';
import * as renderer from '../../../../src/newspaper/cli/render.js';

/** Count the disclosures still open at a position in the report markup. */
function enclosingDisclosures(html: string, index: number): number {
  const before = html.slice(0, index);
  return before.split('<details').length - before.split('</details>').length;
}

/** Read a CSV whose first column is a plain name into rows keyed by the file's own header labels. */
function csvRows(text: string): Map<string, Record<string, string>> {
  const unquote = (cell: string) => cell.replace(/^"(.*)"$/, '$1');
  const [header, ...lines] = text.trim().split(/\r?\n/).map(line => line.split(',').map(unquote));
  return new Map(lines.map(cells => [cells[0], Object.fromEntries(header.map((label, index) => [label, cells[index]]))]));
}

/** Check that every saved check has its audit and every published one its issue file, after a failed run. */
async function expectSavedChecks(output: string, manifest: NewspaperRunManifest) {
  for (const check of manifest.checks) {
    expect(JSON.parse(await readFile(path.join(output, check.audit), 'utf8')).decision.cutoffTurn).toBe(check.turn);
    if (check.issue) expect(issueDocumentSchema.parse(JSON.parse(await readFile(path.join(output, check.issue), 'utf8'))).issueId).toBe(check.issueId);
  }
}

describe('newspaper replay command report', () => {
  let recording: Awaited<ReturnType<typeof createReplayRecording>>;
  let options: NewspaperCliOptions;
  let result: NewspaperRunManifest;
  beforeAll(async () => {
    recording = await createReplayRecording('Epic', [6]);
    options = await createReplayCliOptions(recording.filename);
    vi.spyOn(renderer, 'renderNewspaperExamples').mockRejectedValue(new Error('Unexpected preview rendering in a mock replay test.'));
    result = await runNewspaperReplay(options);
  });
  afterAll(async () => { vi.restoreAllMocks(); await recording.cleanup(); });

  it('should write audits for every check, issues only for published ones, and save editions for resume without changing the source', async () => {
    const manifest = JSON.parse(await readFile(path.join(options.output, 'run.json'), 'utf8')) as NewspaperRunManifest;
    expect(manifest).toEqual(result);
    expect(manifest.status).toBe('complete');
    // Only the turn-six declaration and briefs have articles, so the later two checks find nothing to print.
    expect(manifest.checks.map(check => [check.turn, check.status])).toEqual([[6, 'published'], [14, 'skipped'], [18, 'skipped']]);
    expect(manifest.counts).toMatchObject({ checks: 3, published: 1, skipped: 2 });
    expect(manifest.missingRenderTurns).toEqual([{ turn: 7, reason: expect.any(String) }]);
    expect(manifest.images).toEqual([]);
    const html = await readFile(path.join(options.output, 'index.html'), 'utf8');
    const session = new ReplaySession();
    try {
      const resumed = await session.configure({ ...manifest.session!.settings, mode: 'resume' });
      expect(resumed.cursor).toMatchObject({ cutoffTurn: 18, finished: true });
      const { issues } = await session.listIssues();
      expect(issues.map(issue => issue.issueId)).toEqual(manifest.checks.flatMap(check => check.issueId ? [check.issueId] : []));
      for (const summary of manifest.checks) {
        const audit = JSON.parse(await readFile(path.join(options.output, summary.audit), 'utf8'));
        expect(audit).toMatchObject({
          status: summary.status,
          decision: {
            cutoffTurn: summary.turn, configurationId: summary.configurationId,
            configurationSnapshot: expect.any(Object),
            triggerAudit: expect.arrayContaining([expect.objectContaining({ rule: expect.any(String) })]),
            coverage: expect.objectContaining({ turn: summary.turn }),
          },
        });
        expect(html).toContain(`href="${summary.audit}"`);
        const issueFile = `issue-${summary.turn}.json`;
        if (summary.status === 'skipped') {
          expect(summary.issue).toBeUndefined();
          expect(html).not.toContain(`href="${issueFile}"`);
          await expect(access(path.join(options.output, issueFile))).rejects.toMatchObject({ code: 'ENOENT' });
          continue;
        }
        expect(summary.issue).toBe(issueFile);
        expect(html).toContain(`href="${issueFile}"`);
        const issue = issueDocumentSchema.parse(JSON.parse(await readFile(path.join(options.output, issueFile), 'utf8')));
        const archive = await session.getIssue(summary.issueId!);
        expect(issue).toEqual(archive.issue);
        expect(archive).not.toHaveProperty('decision');
        expect(audit.articles).toEqual(archive.articles);
        expect(archive.articles.map(article => article.id)).toEqual(archive.issue.items.map(item => item.id));
        expect(html).toContain(`id="turn-${summary.turn}"`);
        for (const item of issue.items) expect(html.split(`id="article-${encodeURIComponent(item.id)}"`)).toHaveLength(2);
        archive.issue.items[0].body = [[{ type: 'text', text: '<script>alert("unsafe")</script>' }]];
        archive.issue.items[0].byline = [{ type: 'text', text: 'By the <Arts> desk' }];
        const escaped = newspaperReportHtml(manifest, [archive]);
        expect(escaped).toContain('&lt;script&gt;');
        expect(escaped).toContain('By the &lt;Arts&gt; desk');
        expect(escaped).not.toContain('<script>alert');
      }
    } finally { await session.close(); }
    expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
  });

  it('should count printed variants in the variant audit and recorded, fired and printed events in the frequency table', async () => {
    // The one published issue prints the turn-six war article and its four fixture briefs.
    const printed = 5;
    expect(result.counts.articles).toBe(printed);
    const variantAudit = JSON.parse(await readFile(path.join(options.output, result.variantAudit!), 'utf8')) as ReplayVariantAudit;
    expect(variantAudit.summary.totals.articles).toBe(printed);
    expect(variantAudit.summary.voice.reduce((total, { printed }) => total + printed, 0)).toBe(printed);
    expect(variantAudit.summary.stance.reduce((total, { expected }) => total + expected, 0)).toBeCloseTo(printed);
    expect(result.eventFrequency).toBe('event-frequency.csv');
    const rows = csvRows(await readFile(path.join(options.output, result.eventFrequency!), 'utf8'));
    const counts = (type: string) => {
      const { Recorded, Evaluated, Fired, Printed, Cited } = rows.get(type)!;
      return { Recorded, Evaluated, Fired, Printed, Cited };
    };
    expect(counts('DeclareWar')).toEqual({ Recorded: '1', Evaluated: '1', Fired: '1', Printed: '1', Cited: '1' });
    expect(counts('PlayerAdoptPolicyBranch')).toMatchObject({ Recorded: '4', Evaluated: '4', Fired: '4' });
    expect(counts('PlayerAdoptPolicy')).toEqual({ Recorded: '1', Evaluated: '1', Fired: '0', Printed: '0', Cited: '0' });
    // No rule reads this event type, so only the recorded and cited counts apply.
    expect(counts('TeamSetHasTech')).toEqual({ Recorded: '1', Evaluated: '', Fired: '', Printed: '', Cited: '0' });
    expect(await readFile(path.join(options.output, 'index.html'), 'utf8')).toContain(`href="${result.eventFrequency}"`);
  });

  it('should show rendered pages before any disclosure and keep diagnostics and issue text collapsed', async () => {
    const [earlier] = await savedArchives(result);
    const later = laterIssueLinkingTo(earlier);
    const image = { turn: later.issue.cutoff.turn, pageId: later.issue.pages[0].id, file: 'later-page-1.png' };
    const html = newspaperReportHtml({ ...result, images: [image] }, [earlier, later]);
    const imageAt = html.indexOf(`src="${image.file}"`);
    expect(imageAt).toBeGreaterThan(-1);
    expect(imageAt).toBeLessThan(html.indexOf('<details'));
    expect(enclosingDisclosures(html, imageAt)).toBe(0);
    expect(html.indexOf(`id="turn-${later.issue.cutoff.turn}"`)).toBeLessThan(html.indexOf(`id="turn-${earlier.issue.cutoff.turn}"`));
    for (const check of result.checks) expect(enclosingDisclosures(html, html.indexOf(`href="${check.audit}"`))).toBeGreaterThan(0);
    for (const item of [...earlier.issue.items, ...later.issue.items]) {
      const parts = html.split(`id="article-${encodeURIComponent(item.id)}"`);
      expect(parts).toHaveLength(2);
      expect(enclosingDisclosures(html, parts[0].length)).toBeGreaterThan(0);
    }
    for (const archive of [earlier, later]) expect(html).toContain(`href="issue-${archive.issue.cutoff.turn}.json"`);
    expect(enclosingDisclosures(html, html.indexOf('href="run.json"'))).toBe(0);
    expect(html).toContain(`href="#article-${encodeURIComponent(earlier.issue.items[0].id)}"`);
  });
});

describe('newspaper replay command failures', () => {
  let recording: Awaited<ReturnType<typeof createReplayRecording>>;
  let options: NewspaperCliOptions;
  beforeEach(async () => {
    recording = await createReplayRecording('Epic', [6]);
    options = await createReplayCliOptions(recording.filename);
    vi.spyOn(renderer, 'renderNewspaperExamples').mockRejectedValue(new Error('Unexpected preview rendering in a mock replay test.'));
  });
  afterEach(async () => { vi.restoreAllMocks(); await recording.cleanup(); });

  it('should reject a reused output directory and leave its saved artifacts unchanged', async () => {
    await runNewspaperReplay({ ...options, renderTurns: [] });
    const before = await readFile(path.join(options.output, 'run.json'));
    await expect(runNewspaperReplay(options)).rejects.toThrow();
    expect(await readFile(path.join(options.output, 'run.json'))).toEqual(before);
    expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
  });

  it('should preserve a failed run report when the configuration directory is missing', async () => {
    await expect(runNewspaperReplay({ ...options, config: path.join(options.output, 'missing-config') })).rejects.toThrow();
    const manifest = JSON.parse(await readFile(path.join(options.output, 'run.json'), 'utf8'));
    expect(manifest).toMatchObject({ status: 'failed', error: expect.any(String), counts: { checks: 0 } });
    expect(await readFile(path.join(options.output, 'index.html'), 'utf8')).toContain('href="run.json"');
    expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
  });

  it('should record failure when session cleanup fails after publication', async () => {
    const cleanupError = new Error('Controlled cleanup failure');
    const close = ReplaySession.prototype.close;
    vi.spyOn(ReplaySession.prototype, 'close').mockImplementationOnce(async function (this: ReplaySession) {
      await close.call(this);
      throw cleanupError;
    });
    await expect(runNewspaperReplay({ ...options, renderTurns: [] })).rejects.toBe(cleanupError);
    const manifest = JSON.parse(await readFile(path.join(options.output, 'run.json'), 'utf8'));
    expect(manifest).toMatchObject({ status: 'failed', error: cleanupError.message });
    expect(manifest.counts.published).toBeGreaterThan(0);
    await expectSavedChecks(options.output, manifest);
    expect(await readFile(path.join(options.output, 'index.html'), 'utf8')).toContain(manifest.error);
    expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
  });

  it('should preserve the original failure when cleanup also fails', async () => {
    const primaryError = new Error('Controlled replay failure');
    const advance = ReplaySession.prototype.advance;
    vi.spyOn(ReplaySession.prototype, 'advance')
      .mockImplementationOnce(function (this: ReplaySession) { return advance.call(this); })
      .mockRejectedValueOnce(primaryError);
    const close = ReplaySession.prototype.close;
    vi.spyOn(ReplaySession.prototype, 'close').mockImplementationOnce(async function (this: ReplaySession) {
      await close.call(this);
      throw new Error('Controlled cleanup failure');
    });
    await expect(runNewspaperReplay({ ...options, renderTurns: [] })).rejects.toBe(primaryError);
    const manifest = JSON.parse(await readFile(path.join(options.output, 'run.json'), 'utf8'));
    expect(manifest).toMatchObject({ status: 'failed', error: primaryError.message });
    expect(manifest.counts.published).toBeGreaterThan(0);
    await expectSavedChecks(options.output, manifest);
    expect(await readFile(path.join(options.output, 'index.html'), 'utf8')).toContain(primaryError.message);
    expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
  });

  it('should retain completed PNG records and report links when a later render fails', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    vi.spyOn(renderer, 'renderNewspaperExamples').mockImplementationOnce(async (issues, directory, _signal, images = []) => {
      const issue = issues[0].issue;
      const image = { turn: issue.cutoff.turn, pageId: issue.pages[0].id, file: `issue-${issue.cutoff.turn}-page-1.png` };
      await writeFile(path.join(directory, image.file), png);
      images.push(image);
      throw new Error('Next page failed to render.');
    });
    await expect(runNewspaperReplay({ ...options, renderTurns: [6] })).rejects.toThrow();
    const manifest = JSON.parse(await readFile(path.join(options.output, 'run.json'), 'utf8')) as NewspaperRunManifest;
    expect(manifest.status).toBe('failed');
    expect(manifest.images).toHaveLength(1);
    expect(await readFile(path.join(options.output, manifest.images[0].file))).toEqual(png);
    const html = await readFile(path.join(options.output, 'index.html'), 'utf8');
    expect(html).toContain(`src="${manifest.images[0].file}"`);
    expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
  });

  it('should keep the checkpoint of a run cancelled after one check so it resumes at the next cutoff', async () => {
    const controller = new AbortController();
    const advance = ReplaySession.prototype.advance;
    vi.spyOn(ReplaySession.prototype, 'advance').mockImplementationOnce(async function (this: ReplaySession, scope?: unknown, requireScope = false) {
      const result = await advance.call(this, scope, requireScope);
      controller.abort(new Error('Cancelled after one check.'));
      return result;
    });
    await expect(runNewspaperReplay(options, controller.signal)).rejects.toThrow();
    const manifest = JSON.parse(await readFile(path.join(options.output, 'run.json'), 'utf8')) as NewspaperRunManifest;
    expect(manifest).toMatchObject({ status: 'failed', counts: { checks: 1 }, session: { cursor: { cutoffTurn: 6 } } });
    const resumed = new ReplaySession();
    try {
      await resumed.configure({ ...manifest.session!.settings, mode: 'resume' });
      expect((await resumed.advance()).session.cursor.cutoffTurn).toBe(14);
    } finally { await resumed.close(); }
    expect(await readFile(recording.filename)).toEqual(recording.originalBytes);
  });
});
