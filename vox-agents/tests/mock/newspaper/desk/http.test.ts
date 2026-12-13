import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DeskCatalogueResponse, DeskRef, DeskVariantDetail } from '../../../../src/types/api.js';
import { briefView } from '../../../../src/newspaper/desk/brief.js';
import * as deskCatalogue from '../../../../src/newspaper/desk/catalogue.js';
import { stopJob, waitForJob, type DeskWriter } from '../../../../src/newspaper/desk/generate.js';
import { mountDeskRoutes } from '../../../../src/newspaper/desk/http.js';
import * as editorialConfig from '../../../../src/newspaper/editorial/config/load.js';
import { startNewspaperHost } from '../../../../src/newspaper/export/http.js';
import { addChatAliases, copyStockCatalogue, useTempDeskDrafts } from '../../../helpers/newspaper-desk.js';

describe('Writing Desk HTTP routes', () => {
  describe('stock catalogue', () => {
    let host: Awaited<ReturnType<typeof startNewspaperHost>>;
    let drafts: ReturnType<typeof useTempDeskDrafts>;
    beforeAll(async () => {
      drafts = useTempDeskDrafts();
      host = await startNewspaperHost({ mountApplicationRoutes: app => mountDeskRoutes(app) });
    });
    afterAll(async () => {
      await host.close();
      drafts.close();
    });

    it('should serve the stock catalogue and a variant detail through the newspaper mount', async () => {
      const catalogue: DeskCatalogueResponse = (await request(host.app).get('/api/newspaper/desk').expect(200)).body;
      expect(catalogue.available).toBe(true);
      expect(catalogue.styles.voice.length).toBeGreaterThan(0);
      const template = catalogue.templates[0];
      const variant = template.variants[0];
      const path = '/api/newspaper/desk/templates/' + template.id + '/variants/' + variant.id;
      const detail: DeskVariantDetail = (await request(host.app).get(path).expect(200)).body;
      expect(detail).toMatchObject({ templateId: template.id, variantId: variant.id, style: variant.style, text: { headline: variant.headline } });
      expect(detail.triggers.length).toBeGreaterThan(0);
      expect(detail.variables.length).toBeGreaterThan(0);
      await request(host.app).get(path + '-unknown').expect(404);
    });

    it('should dispatch a POST before the fallback and reject malformed JSON as a JSON error', async () => {
      const result = await request(host.app).post('/api/newspaper/desk/jobs/current/stop').expect(200);
      expect(result.body).toBeNull();
      await request(host.app).post('/api/newspaper/desk/jobs').set('Content-Type', 'application/json').send('{').expect(400);
    });

    it('should send the same authored trigger summary to the tooltip and writer', async () => {
      const api: DeskCatalogueResponse = (await request(host.app).get('/api/newspaper/desk').expect(200)).body;
      const catalogue = await deskCatalogue.readDeskCatalogue();
      // A template with several triggers checks that the combined summary matches too.
      const source = catalogue.templates.find(template => template.triggers.length > 1)!;
      const template = api.templates.find(({ id }) => id === source.id)!;
      expect(template.triggerSummary).toBeTruthy();
      const ref = { templateId: template.id, variantId: template.variants[0].id };
      expect(briefView([ref], catalogue, 1).variants[0].triggerSummary).toBe(template.triggerSummary);
    });
  });

  describe('editable catalogue', () => {
    const templateId = 'fixture-news';
    const ref = { templateId, variantId: 'first' };
    const refs = [ref, { templateId, variantId: 'second' }];
    const combined = { templateId: 'fixture-combined', variantId: 'combined' };
    const route = variantRoute(ref);
    const model = 'desk-route-test';
    let host: Awaited<ReturnType<typeof startNewspaperHost>>;
    let drafts: ReturnType<typeof useTempDeskDrafts>;
    let removeAlias: () => void;
    let gate: Promise<void> | undefined;
    let openGate: (() => void) | undefined;
    /** Answer model requests locally through the actual desk routes, optionally after a test releases them. */
    const writer: DeskWriter = async ({ refs }) => {
      if (gate) await gate;
      return {
        variants: refs.map(ref => ({ ...ref, choices: [{ headline: 'Test draft', body: ['Test paragraph'] }] })),
      };
    };

    /** Address a fixture variant through the desk API. */
    function variantRoute({ templateId, variantId }: DeskRef): string {
      return '/api/newspaper/desk/templates/' + templateId + '/variants/' + variantId;
    }

    beforeEach(async () => {
      drafts = useTempDeskDrafts();
      gate = undefined;
      openGate = undefined;
      removeAlias = addChatAliases([model]);
      host = await startNewspaperHost({ mountApplicationRoutes: app => mountDeskRoutes(app, writer) });
      const directory = path.join(drafts.directory, 'catalogue');
      await copyStockCatalogue(directory);
      await Promise.all([
        writeFile(path.join(directory, 'triggers', 'fixture.json'), JSON.stringify([
          { id: 'fixture-event', subject: 'world', when: 'true', tier: 'routine' },
        ])),
        writeFile(path.join(directory, 'templates', 'fixture.json'), JSON.stringify([{
          id: templateId, triggers: ['fixture-event'], tags: ['science'],
          variants: refs.map(({ variantId }) => ({
            id: variantId, headline: 'Fixture headline', body: ['Fixture paragraph.'], settled: false,
          })),
        }, {
          id: combined.templateId, triggers: ['fixture-event'], tags: ['science'],
          variants: [],
          merge: {
            match: 'true', min: 2, values: { fronts: 'merge.count' },
            variants: [{ id: combined.variantId, headline: 'Combined headline', body: ['Combined story.'] }],
          },
        }])),
      ]);
      const readCatalogue = deskCatalogue.readDeskCatalogue;
      const validateCatalogue = editorialConfig.loadEditorialConfig;
      vi.spyOn(deskCatalogue, 'readDeskCatalogue').mockImplementation(options => readCatalogue({ ...options, directory }));
      vi.spyOn(editorialConfig, 'loadEditorialConfig').mockImplementation(() => validateCatalogue(directory));
    });
    afterEach(async () => {
      stopJob();
      gate = undefined;
      openGate?.();
      await waitForJob();
      vi.restoreAllMocks();
      drafts.close();
      removeAlias();
      await host.close();
    });

    it('should save and validate a variant in the temporary catalogue', async () => {
      const { revision } = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      const text = { headline: 'Settled fixture', body: ['The new paragraph.'] };
      await request(host.app).post(route + '/settle').send({ revision, ...text }).expect(200);
      const detail = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(detail).toMatchObject({ settled: true, text });
    });

    it.each([
      [0, 400],
      [1, 200],
      [30, 200],
      [31, 400],
    ])('should answer a request for %i choices per model with %i', async (choices, status) => {
      await request(host.app).post('/api/newspaper/desk/jobs').send({ refs: [ref], models: [model], choices }).expect(status);
      await waitForJob();
    });

    it('should list, brief and draft a variant from a template with only combined stories', async () => {
      const desk = '/api/newspaper/desk';
      const { templates } = (await request(host.app).get(desk).expect(200)).body as DeskCatalogueResponse;
      const template = templates.find(({ id }) => id === combined.templateId);
      expect(template?.variants).toMatchObject([{ id: combined.variantId, merged: true, settled: false }]);

      const catalogue = await deskCatalogue.readDeskCatalogue();
      const brief = briefView([combined], catalogue, 1).variants[0];
      expect(brief.merge).toEqual({ match: 'true', min: 2 });
      expect(brief.variables).toContainEqual(expect.objectContaining({ name: 'merge.values.fronts', source: 'merge.count' }));
      expect(brief.variables.map(value => value.name)).not.toContain('merge.count');

      await request(host.app).post(desk + '/jobs').send({ refs: [combined], models: [model], choices: 1 }).expect(200);
      await waitForJob();
      const job = await request(host.app).get(desk + '/jobs/current').expect(200);
      expect(job.body).toMatchObject({ total: 1, done: 1, failed: 0 });
      const detail = (await request(host.app).get(variantRoute(combined)).expect(200)).body as DeskVariantDetail;
      expect(detail).toMatchObject({ merged: true, candidates: [{ model, headline: 'Test draft' }] });
    });

    it('should leave LLM-only templates and templates without variants out of the list', async () => {
      const directory = path.join(drafts.directory, 'catalogue');
      await writeFile(path.join(directory, 'templates', 'excluded.json'), JSON.stringify([
        { id: 'fixture-llm-only', mode: 'llmOnly', triggers: ['fixture-event'], tags: ['science'],
          variants: [{ id: 'unused', headline: 'Unused headline', body: ['Unused paragraph.'] }] },
        { id: 'fixture-empty', triggers: ['fixture-event'], tags: ['science'], variants: [] },
      ]));
      const { templates } = (await request(host.app).get('/api/newspaper/desk').expect(200)).body as DeskCatalogueResponse;
      const ids = templates.map(({ id }) => id);
      expect(ids).toEqual(expect.arrayContaining([templateId, combined.templateId]));
      expect(ids).not.toContain('fixture-llm-only');
      expect(ids).not.toContain('fixture-empty');
    });

    it('should clear the drafts of a variant whose style changes', async () => {
      await request(host.app).post('/api/newspaper/desk/jobs').send({ refs, models: [model], choices: 1 }).expect(200);
      await waitForJob();
      const before = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(before.candidates).toHaveLength(1);
      const style = { voice: 'press', stance: 'populist', genre: 'analysis' };
      await request(host.app).put(route + '/style').send({ revision: before.revision, style }).expect(200);
      const after = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(after).toMatchObject({ style, candidates: [] });
      const other = (await request(host.app).get(variantRoute(refs[1])).expect(200)).body as DeskVariantDetail;
      expect(other.candidates).toHaveLength(1);
    });

    it('should report an empty body after trimming all paragraphs', async () => {
      const { revision } = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      await request(host.app).post(route + '/settle')
        .send({ revision, headline: 'The news', body: ['', ' '] }).expect(400);
    });

    it('should reject an unknown style tag and keep the current revision and drafts', async () => {
      await request(host.app).post('/api/newspaper/desk/jobs')
        .send({ refs: [ref], models: [model], choices: 1 }).expect(200);
      await waitForJob();
      const before = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(before.candidates).toHaveLength(1);
      await request(host.app).put(route + '/style')
        .send({ revision: before.revision, style: { ...before.style, genre: 'unknown-test-genre' } }).expect(400);
      const after = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(after).toEqual(before);
    });

    it('should clear every variant after a stopped job and keep the job history', async () => {
      await request(host.app).delete('/api/newspaper/desk/candidates').expect(200);
      await request(host.app).post('/api/newspaper/desk/jobs')
        .send({ refs, models: [model], choices: 1 }).expect(200);
      await waitForJob();

      gate = new Promise<void>(resolve => { openGate = resolve; });
      const running = (await request(host.app).post('/api/newspaper/desk/jobs')
        .send({ refs, models: [model], choices: 1 }).expect(200)).body;
      expect(running.status).toBe('running');
      await request(host.app).delete('/api/newspaper/desk/candidates').expect(409);
      await request(host.app).post('/api/newspaper/desk/jobs/current/stop').expect(200);
      openGate?.();
      await waitForJob();
      gate = undefined;

      const result = await request(host.app).delete('/api/newspaper/desk/candidates').expect(200);
      expect(result.body).toEqual({ cleared: refs.length });
      for (const ref of refs) {
        const detail = (await request(host.app).get(variantRoute(ref)).expect(200)).body as DeskVariantDetail;
        expect(detail.candidates).toEqual([]);
      }
      const current = await request(host.app).get('/api/newspaper/desk/jobs/current').expect(200);
      expect(current.body).toMatchObject({ id: running.id, status: 'stopped' });
    });

    it('should require at least one sibling for a multiple settle', async () => {
      const detail = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      await request(host.app).post(route + '/settle-many').send({
        revision: detail.revision,
        primary: detail.text,
        siblings: [],
      }).expect(400);
    });

    it('should reject an invalid sibling copy and keep its drafts', async () => {
      await request(host.app).post('/api/newspaper/desk/jobs').send({ refs: [ref], models: [model], choices: 1 }).expect(200);
      await waitForJob();
      const detail = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(detail.settled).toBe(false);
      expect(detail.candidates).toHaveLength(1);

      await request(host.app).post(route + '/settle-many').send({
        revision: detail.revision,
        primary: detail.text,
        siblings: [{ ...detail.text, headline: detail.text.headline + ' {{mystery}}' }],
      }).expect(400);

      const after = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(after.candidates).toEqual(detail.candidates);
      expect(after.revision).toBe(detail.revision);
      expect(after.settled).toBe(false);
    });

    it('should reject a stale revision for a multiple settle and keep its drafts', async () => {
      await request(host.app).post('/api/newspaper/desk/jobs').send({ refs: [ref], models: [model], choices: 1 }).expect(200);
      await waitForJob();
      const detail = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(detail.settled).toBe(false);
      expect(detail.candidates).toHaveLength(1);

      await request(host.app).post(route + '/settle-many').send({
        revision: 'stale-revision',
        primary: detail.text,
        siblings: [detail.text],
      }).expect(409);

      const after = (await request(host.app).get(route).expect(200)).body as DeskVariantDetail;
      expect(after.candidates).toEqual(detail.candidates);
      expect(after.revision).toBe(detail.revision);
      expect(after.settled).toBe(false);
    });
  });
});
