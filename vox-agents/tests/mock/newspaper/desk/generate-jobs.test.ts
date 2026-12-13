import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskGenerateRequest, DeskRef, DeskStyle, DeskText } from '../../../../src/types/api.js';
import { flushDeskTelemetry, sqliteExporter } from '../../../../src/instrumentation.js';
import type { DeskCatalogue, DeskVariant } from '../../../../src/newspaper/desk/catalogue.js';
import type { DeskWriteReply, DeskWriter } from '../../../../src/newspaper/desk/generate.js';
import {
  DeskJobRunningError,
  clearAllCandidates,
  clearCandidates,
  getCandidates,
  getCurrentJob,
  startJob,
  stopJob,
  waitForJob,
} from '../../../../src/newspaper/desk/generate.js';
import { addChatAliases, deskCatalogue, deskTemplate, deskVariant, useTempDeskDrafts } from '../../../helpers/newspaper-desk.js';

const mocks = vi.hoisted(() => ({
  catalogue: undefined as unknown,
  stream: vi.fn(),
}));

vi.mock('../../../../src/agents/models/concurrency.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/agents/models/concurrency.js')>(),
  streamTextWithConcurrency: mocks.stream,
}));

vi.mock('../../../../src/newspaper/desk/catalogue.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/newspaper/desk/catalogue.js')>(),
  readDeskCatalogue: async () => mocks.catalogue,
}));

const modelA = 'desk-test-model-a';
const modelB = 'desk-test-model-b';
const press: DeskStyle = { voice: 'press', stance: 'neutral', genre: 'report' };
const report: DeskStyle = { voice: 'general', stance: 'neutral', genre: 'report' };
const one = { templateId: 'press-news', variantId: 'one' };
const two = { templateId: 'press-news', variantId: 'two' };

/** Build one editable variant in a style. */
function variant(id: string, style: DeskStyle, settled = false): DeskVariant {
  return deskVariant(id, { style, settled });
}

/** Build a catalogue with two unsettled press variants, one settled one, and a variant in another style. */
function catalogue(): DeskCatalogue {
  return deskCatalogue([
    deskTemplate('press-news', [variant('one', press), variant('two', press), variant('old', press, true)], { tags: ['science'] }),
    deskTemplate('report-news', [variant('one', report)], { tags: ['culture'] }),
  ]);
}

/** Build one editable choice with a distinct headline. */
function choice(label: string): DeskText {
  return { headline: `Headline ${label}`, body: [`Body ${label}`] };
}

/** Answer every ref in one request with the requested number of choices. */
function replyFor(request: { refs: DeskRef[]; choices: number }): DeskWriteReply {
  return {
    variants: request.refs.map(ref => ({
      templateId: ref.templateId,
      variantId: ref.variantId,
      choices: Array.from({ length: request.choices }, (_, index) => choice(`${ref.variantId}-${index}`)),
    })),
    tokens: { input: 10, output: 20 },
  };
}

const request = (refs: DeskRef[], choices = 1, models = [modelA]): DeskGenerateRequest => ({
  refs,
  models,
  choices,
});

/** Make a writer that waits until the test releases it. */
function heldWriter() {
  let release!: (reply: DeskWriteReply) => void;
  const pending = new Promise<DeskWriteReply>(resolve => { release = resolve; });
  return { writer: (() => pending) as DeskWriter, release };
}

/** Read the stored root and request spans for a batch from the Writing Desk telemetry database. */
async function readJobSpans(jobId: string) {
  await waitForJob();
  await flushDeskTelemetry();
  // The database the Writing Desk guide tells people to open.
  const db = sqliteExporter.openDatabaseFile('newspaper/newspaper-desk-player-0.db');
  if (!db) throw new Error('No Writing Desk telemetry database was created.');
  try {
    const rows = await db.selectFrom('spans')
      .selectAll()
      .where(eb => eb(eb.ref('attributes', '->>').key('desk.job.id'), '=', jobId))
      .execute();
    const spans = rows.map(row => ({ ...row, attributes: JSON.parse(String(row.attributes)) }));
    return {
      roots: spans.filter(span => span.parentSpanId === null),
      requests: spans.filter(span => span.parentSpanId !== null),
    };
  } finally {
    await db.destroy();
  }
}

describe('newspaper desk generation jobs', () => {
  let drafts: ReturnType<typeof useTempDeskDrafts>;
  let removeAliases: () => void;
  beforeEach(() => {
    drafts = useTempDeskDrafts();
    mocks.catalogue = catalogue();
    mocks.stream.mockReset();
    removeAliases = addChatAliases([modelA, modelB]);
  });

  afterEach(async () => {
    stopJob();
    await waitForJob();
    clearAllCandidates();
    await waitForJob();
    drafts.close();
    removeAliases();
    vi.restoreAllMocks();
  });

  describe('model replies', () => {
    it('should preserve valid drafts across variants when part of a model reply is malformed', async () => {
      const first = 'The news came at sunrise. The bells rang before noon.';
      mocks.stream.mockResolvedValue({ steps: [{ text: JSON.stringify({ variants: [
        { ...one, choices: [{ headline: 'Missing body' }, { headline: 'A report', byline: null,
          body: ['  ', `  ${first}\r\n \t\r\nLater, the road reopened.\r\nTravel resumed.  `, '', '  The next day, the first convoy arrived.'] }] },
        { ...two, choices: [null] },
      ] }) }] });
      await startJob(request([one, two]));
      await waitForJob();
      expect(getCandidates(one)).toEqual([expect.objectContaining({
        headline: 'A report',
        body: [first, 'Later, the road reopened.\nTravel resumed.', 'The next day, the first convoy arrived.'],
      })]);
      expect(getCandidates(two)).toEqual([]);
      expect(getCurrentJob()).toMatchObject({ total: 1, done: 1, failed: 0 });
    });

    it('should store repaired placeholders and compare the repaired choices for duplicates', async () => {
      const stock = catalogue();
      stock.triggers[0].values = { victim: 'player.name' };
      mocks.catalogue = stock;
      const body = ['A report from the border.'];
      mocks.stream.mockResolvedValue({ steps: [{ text: JSON.stringify({ variants: [{
        ...one,
        choices: [
          { headline: 'News from {{triggerValues.trigger-a.victim}}', body },
          { headline: 'News from {{victim}}', body },
        ],
      }] }) }] });

      await startJob(request([one], 2));
      await waitForJob();

      const stored = getCandidates(one);
      expect(stored.map(candidate => candidate.headline)).toEqual(['News from {{victim}}', 'News from {{victim}}']);
      expect(stored[0].warnings).toEqual([]);
      expect(stored[1].warnings).toHaveLength(1);
    });

    it('should count an unparseable response as a failed request and store no drafts', async () => {
      mocks.stream.mockResolvedValue({ steps: [{ text: '  ```json\n"wrong reply shape"\n```  ' }] });
      const job = await startJob(request([one]));
      await waitForJob();
      expect(job.failed).toBe(1);
      expect(getCandidates(one)).toEqual([]);
    });

    it('should keep good drafts when the response metadata cannot be serialized for telemetry', async () => {
      const text = JSON.stringify(replyFor({ refs: [one], choices: 1 }));
      const part = { type: 'text', text, unexpected: {} };
      part.unexpected = part;
      mocks.stream.mockResolvedValue({ steps: [{ text, response: { messages: [{ role: 'assistant', content: [part] }] } }] });
      const job = await startJob(request([one]));
      await waitForJob();
      expect(job.failed).toBe(0);
      expect(getCandidates(one)).toHaveLength(1);
    });
  });

  describe('batches', () => {
    it('should send up to eight variants per request when they share voice, stance and genre', async () => {
      const shared = Array.from({ length: 10 }, (_, index) => variant(`shared-${index}`, press));
      // Each of these differs from the shared style in one tag only.
      const others = [
        variant('other-voice', { ...press, voice: 'general' }),
        variant('other-stance', { ...press, stance: 'hawkish' }),
        variant('other-genre', { ...press, genre: 'analysis' }),
      ];
      mocks.catalogue = deskCatalogue([deskTemplate('batch-news', [...shared, ...others])]);
      const refs = [...shared, ...others].map(({ id }) => ({ templateId: 'batch-news', variantId: id }));
      const writer = vi.fn<DeskWriter>(async input => replyFor(input));
      const job = await startJob(request(refs), writer);
      await waitForJob();
      const batches = writer.mock.calls.map(([input]) => input.refs.map(ref => `${ref.templateId}/${ref.variantId}`).join(' '));
      const ids = (names: string[]) => names.map(name => `batch-news/${name}`).join(' ');
      expect(batches.sort()).toEqual([
        ids(['other-genre']),
        ids(['other-stance']),
        ids(['other-voice']),
        ids(Array.from({ length: 8 }, (_, index) => `shared-${index}`)),
        ids(['shared-8', 'shared-9']),
      ]);
      expect(job).toMatchObject({ status: 'done', total: 5, done: 5, failed: 0 });
    });

    it('should skip settled variants and send only unsettled refs to the writer', async () => {
      const writer = vi.fn<DeskWriter>(async request => replyFor(request));
      const job = await startJob(request([one, { templateId: 'press-news', variantId: 'old' }]), writer);
      await waitForJob();
      expect(writer.mock.calls.map(([input]) => input.refs)).toEqual([[one]]);
      expect(job).toMatchObject({ status: 'done', total: 1 });
      expect(getCandidates({ templateId: 'press-news', variantId: 'old' })).toEqual([]);
    });

    it('should keep the requested choices per model, trim extras and total the tokens', async () => {
      const writer = vi.fn<DeskWriter>(async request => replyFor({ refs: request.refs, choices: 3 }));
      const job = await startJob(request([one], 2, [modelA, modelB]), writer);
      await waitForJob();
      const candidates = getCandidates(one);
      expect(job.status).toBe('done');
      expect(candidates).toHaveLength(4);
      expect(candidates.filter(candidate => candidate.model === modelA)).toHaveLength(2);
      expect(candidates.filter(candidate => candidate.model === modelB)).toHaveLength(2);
      expect(new Set(candidates.map(candidate => candidate.id)).size).toBe(4);
      expect(job.tokens).toEqual({ input: 20, output: 40 });
    });

    it('should count one failed request while the others finish', async () => {
      const writer = vi.fn<DeskWriter>(async request => {
        if (request.model === modelA) throw new Error('model unavailable');
        return replyFor(request);
      });
      const job = await startJob(request([one], 1, [modelA, modelB]), writer);
      await waitForJob();
      expect(job).toMatchObject({ status: 'done', total: 2, done: 2, failed: 1 });
      expect(job.errors).toEqual([expect.objectContaining({ model: modelA, message: 'model unavailable' })]);
      expect(getCandidates(one)).toEqual([expect.objectContaining({ model: modelB })]);
    });
  });

  describe('progress and stopping', () => {
    it('should report a finished request while a second request is still running', async () => {
      const { writer: held, release } = heldWriter();
      const writer: DeskWriter = async input => input.model === modelA ? replyFor(input) : held(input);
      try {
        const job = await startJob(request([one], 1, [modelA, modelB]), writer);
        await vi.waitFor(() => expect(job).toMatchObject({ status: 'running', done: 1, total: 2 }));
        expect(getCandidates(one)).toEqual([expect.objectContaining({ model: modelA })]);
      } finally {
        release(replyFor({ refs: [one], choices: 1 }));
      }
    });

    it('should discard results that finish after stop', async () => {
      const { writer, release } = heldWriter();
      const job = await startJob(request([one]), writer);
      expect(job.status).toBe('running');
      stopJob();
      release(replyFor({ refs: [one], choices: 1 }));
      await waitForJob();
      expect(job).toMatchObject({ status: 'stopped', done: 0 });
      expect(getCandidates(one)).toEqual([]);
    });

    it('should reject a second job while the first is still preparing', async () => {
      const { writer, release } = heldWriter();
      const first = startJob(request([one]), writer);
      const second = startJob(request([one]), async request => replyFor(request));
      await expect(second).rejects.toBeInstanceOf(DeskJobRunningError);
      await expect(second).rejects.toMatchObject({ status: 409 });
      expect((await first).status).toBe('running');
      stopJob();
      release(replyFor({ refs: [one], choices: 1 }));
      await waitForJob();
    });
  });

  describe('telemetry', () => {
    it('should trace each request as a newspaper writer call with its model, variants and tokens', async () => {
      // Two variants in different styles for two models: four requests, each with its own token counts.
      const otherRef = { templateId: 'report-news', variantId: 'one' };
      const tokens: Record<string, { input: number; output: number }> = {
        [`${modelA} press-news/one`]: { input: 1_000, output: 11 },
        [`${modelA} report-news/one`]: { input: 2_000, output: 22 },
        [`${modelB} press-news/one`]: { input: 3_000, output: 33 },
        [`${modelB} report-news/one`]: { input: 4_000, output: 44 },
      };
      const key = (model: string, refs: DeskRef[]) => `${model} ${refs.map(ref => `${ref.templateId}/${ref.variantId}`).join(' ')}`;
      const writer: DeskWriter = async input => ({ ...replyFor(input), tokens: tokens[key(input.model, input.refs)] });
      const job = await startJob(request([one, otherRef], 1, [modelA, modelB]), writer);
      const { roots } = await readJobSpans(job.id);
      expect(roots.map(({ name }) => name)).toEqual(Array(4).fill('agent.newspaper-writer'));
      const seen = roots.map(({ attributes }) => ({
        model: attributes.model,
        alias: attributes['desk.model.alias'],
        variants: attributes['desk.variant.ids'],
        input: attributes['tokens.input'],
        output: attributes['tokens.output'],
      }));
      expect(seen.sort((a, b) => a.input - b.input)).toEqual([
        { model: `openai/${modelA}`, alias: modelA, variants: ['press-news/one'], input: 1_000, output: 11 },
        { model: `openai/${modelA}`, alias: modelA, variants: ['report-news/one'], input: 2_000, output: 22 },
        { model: `openai/${modelB}`, alias: modelB, variants: ['press-news/one'], input: 3_000, output: 33 },
        { model: `openai/${modelB}`, alias: modelB, variants: ['report-news/one'], input: 4_000, output: 44 },
      ]);
      expect(job.tokens).toEqual({ input: 10_000, output: 110 });
    });

    // The desk's own span processor must keep a bulk job that would overflow the
    // ordinary telemetry queue (2,048 spans): each request writes a root and a request span.
    it('should finish and trace a burst of requests larger than the ordinary telemetry queue', async () => {
      const large = deskTemplate('large-batch', Array.from({ length: 101 }, (_, index) =>
        variant(`report-${index}`, { ...report, stance: `stance-${index}` })));
      mocks.catalogue = deskCatalogue([large]);
      const refs = large.variants.map(({ id }) => ({ templateId: large.id, variantId: id }));
      const models = Array.from({ length: 11 }, (_, index) => `desk-burst-${index}`);
      const removeBurst = addChatAliases(models);
      try {
        const job = await startJob(request(refs, 1, models), async input => replyFor(input));
        const { roots, requests } = await readJobSpans(job.id);
        // 101 variants in distinct styles, one request each, for 11 models.
        expect(job).toMatchObject({ status: 'done', total: 1111, done: 1111, failed: 0 });
        expect(roots).toHaveLength(1111);
        expect(requests).toHaveLength(1111);
      } finally {
        for (const ref of refs) clearCandidates(ref);
        removeBurst();
      }
    });
  });
});
