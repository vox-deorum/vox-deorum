import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeskRef, DeskStyle } from '../../../../src/types/api.js';
import type { DeskTemplate, DeskVariant } from '../../../../src/newspaper/desk/catalogue.js';
import {
  briefView,
  chunkByStyle,
  renderBrief,
} from '../../../../src/newspaper/desk/brief.js';
import { deskCatalogue, deskTemplate, deskVariant } from '../../../helpers/newspaper-desk.js';

vi.mock('../../../../src/newspaper/desk/variables.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/newspaper/desk/variables.js')>();
  return {
    ...actual,
    templateVariables: () => [],
    candidateWarnings: () => [],
  };
});

const press: DeskStyle = { voice: 'press', stance: 'hawkish', genre: 'analysis' };

/** Build one variant in a given style, settled or not. */
function variant(id: string, style: DeskStyle | undefined, settled = false, extra: Partial<DeskVariant> = {}): DeskVariant {
  return deskVariant(id, { ...(style ? { style } : {}), settled, ...extra });
}

/** Build one template with the trigger context a brief reads. */
function template(id: string, tags: string[], variants: DeskVariant[]): DeskTemplate {
  return deskTemplate(id, variants, { tags, when: 'period.from > 0', names: ['era'] });
}

/** Build the catalogue seam consumed by the brief, with one grouped trigger and the press style guidance. */
function catalogue(templates: DeskTemplate[]) {
  return deskCatalogue(templates, [{
    id: 'trigger-a',
    subject: 'player',
    when: ['first', 'second'],
    values: { era: 'self.era' },
    group: { by: 'kind' },
  }], {
    styles: {
      voice: [{ id: 'press', guidance: 'Write with pace.' }],
      stance: [{ id: 'hawkish', guidance: 'Look for the opening.' }],
      genre: [{ id: 'analysis', guidance: 'Ask one question.' }],
    },
  });
}

const target = template('science-news', ['science', 'international'], [
  variant('draft', press),
  variant('sibling', press, false),
  variant('target-settled', press, true),
]);

const settled = template('settled-news', ['science', 'international'], [
  variant('same-style', press, true),
  variant('untouched', undefined, false),
]);

describe('newspaper desk brief', () => {
  let directory: string | undefined;
  afterEach(async () => {
    vi.restoreAllMocks();
    if (directory) {
      await rm(directory, { recursive: true, force: true });
      directory = undefined;
    }
  });

  it('should group variants by style and treat untagged variants as general/neutral/report', () => {
    const refs: DeskRef[] = [
      { templateId: target.id, variantId: 'draft' },
      { templateId: target.id, variantId: 'sibling' },
      { templateId: settled.id, variantId: 'untouched' },
    ];
    const chunks = chunkByStyle(refs, catalogue([target, settled]), 3);
    expect(chunks).toEqual([
      refs.slice(0, 2),
      [refs[2]],
    ]);
  });

  it('should show every settled variant of the task template once and still include related examples', () => {
    const localNotice = { voice: 'crier', stance: 'local', genre: 'notice' };
    const science = { ...target, variants: [
      ...target.variants,
      variant('unselected', press),
      variant('crier-first', localNotice, true, { when: 'scienceLead > 2' }),
      variant('crier-second', localNotice, true),
    ] };
    const view = briefView([
      { templateId: science.id, variantId: 'draft' },
      { templateId: science.id, variantId: 'sibling' },
    ], catalogue([science, settled]), 2);
    const examples = view.examples.map(({ templateId, variantId }) => `${templateId}/${variantId}`);
    expect(examples.sort()).toEqual([
      'science-news/crier-first',
      'science-news/crier-second',
      'science-news/target-settled',
      'settled-news/same-style',
    ]);
    const rendered = renderBrief(view);
    expect(rendered).toContain('crier / local / notice');
    expect(rendered).toContain('scienceLead > 2');
    expect(rendered).not.toContain('Headline unselected');
    for (const { headline } of view.examples) {
      expect(rendered.split(headline)).toHaveLength(2);
    }
  });

  it('should render the live writing rules', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'vd-desk-brief-'));
    const writingPath = path.join(directory, 'writing.md');
    await writeFile(writingPath, 'Write plainly.\n\nBRIEF-MARKER-42\n');
    const view = briefView([{ templateId: target.id, variantId: 'draft' }], catalogue([target, settled]), 2, writingPath);
    const rendered = renderBrief(view);
    expect(rendered).toContain('BRIEF-MARKER-42');
    expect(rendered).toContain('Write with pace.');
  });

  it('should include each task’s saved copy and preserve paragraph breaks in both copy and examples', () => {
    const copy = {
      headline: '{{city}} opens a library',
      subheadline: 'Doors open at dusk',
      byline: 'The evening reporter',
      body: ['The doors swung open.\n\nReaders came in from the rain.'],
    };
    const sample = template('sample-news', ['science'], [
      variant('draft', press, false, { text: copy }),
      variant('another-draft', press),
      variant('settled', press, true, { text: { headline: 'Sample', body: ['Sample opening.\n\nSample ending.'] } }),
    ]);
    const view = briefView([
      { templateId: sample.id, variantId: 'draft' },
      { templateId: sample.id, variantId: 'another-draft' },
    ], catalogue([sample]), 1);
    expect(view.variants.map(({ variantId, currentCopy }) => [variantId, currentCopy.headline])).toEqual([
      ['draft', '{{city}} opens a library'],
      ['another-draft', 'Headline another-draft'],
    ]);
    expect(view.variants[0].currentCopy).toMatchObject({ subheadline: copy.subheadline, byline: copy.byline });
    expect(view.examples.map(({ variantId }) => variantId)).toEqual(['settled']);

    const rendered = renderBrief(view);
    for (const text of [copy.headline, copy.subheadline, copy.byline, 'Headline another-draft', 'Body another-draft']) {
      expect(rendered).toContain(text);
    }
    // A blank line still separates the two paragraphs, however the prompt quotes them.
    expect(rendered).toMatch(/The doors swung open\.\n[> ]*\n[> ]*Readers came in from the rain\./);
    expect(rendered).toMatch(/Sample opening\.\n[> ]*\n[> ]*Sample ending\./);
  });
});
