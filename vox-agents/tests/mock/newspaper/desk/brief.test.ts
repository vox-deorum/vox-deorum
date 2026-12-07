import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeskRef, DeskStyle, DeskText, DeskVariable } from '../../../../src/types/api.js';
import { deskWritingRulesPath, type DeskCatalogue, type DeskTemplate, type DeskVariant } from '../../../../src/newspaper/desk/catalogue.js';
import {
  briefView,
  chunkByStyle,
  renderBrief,
} from '../../../../src/newspaper/desk/brief.js';

const mocks = vi.hoisted(() => ({
  variables: [] as DeskVariable[],
}));

vi.mock('../../../../src/newspaper/desk/variables.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/newspaper/desk/variables.js')>();
  return {
    ...actual,
    templateVariables: () => mocks.variables,
    candidateWarnings: () => [],
  };
});

const press: DeskStyle = { voice: 'press', stance: 'hawkish', genre: 'analysis' };

/** Build one fake variant around a short editable text. */
function variant(
  id: string,
  style: DeskStyle | undefined,
  settled = false,
  extra: Partial<DeskVariant> = {},
): DeskVariant {
  const text: DeskText = {
    headline: `Headline for ${id}`,
    body: [`Body for ${id} on {{era}}.`],
  };
  return {
    id,
    ...(style ? { style } : {}),
    text,
    settled,
    revision: `revision-${id}`,
    links: [],
    ...extra,
  };
}

/** Build one fake template with the trigger context a brief reads. */
function template(
  id: string,
  tags: string[],
  variants: DeskVariant[],
  extra: Partial<DeskTemplate> = {},
): DeskTemplate {
  return {
    id,
    file: `${id}.json`,
    tags,
    triggerSummary: `Summary for ${id}`,
    triggers: ['trigger-a'],
    when: 'period.from > 0',
    names: ['era'],
    variants,
    ...extra,
  };
}

/** Build the catalogue seam consumed by the brief. */
function catalogue(templates: DeskTemplate[]): DeskCatalogue {
  return {
    available: true,
    directory: '.',
    writingPath: deskWritingRulesPath,
    templates,
    triggers: [{
      id: 'trigger-a',
      subject: 'player',
      when: ['first', 'second'],
      values: { era: 'self.era' },
      group: { by: 'kind' },
    }],
    styles: {
      voice: [{ id: 'press', guidance: 'Write with pace.' }],
      stance: [{ id: 'hawkish', guidance: 'Look for the opening.' }],
      genre: [{ id: 'analysis', guidance: 'Ask one question.' }],
    },
  };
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
    expect(view.examples.map(({ templateId, variantId }) => [templateId, variantId])).toEqual([
      [science.id, 'target-settled'],
      [science.id, 'crier-first'],
      [science.id, 'crier-second'],
      [settled.id, 'same-style'],
    ]);
    const rendered = renderBrief(view);
    expect(rendered).toContain('crier / local / notice');
    expect(rendered).toContain('scienceLead > 2');
    expect(rendered).not.toContain('Headline for unselected');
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

  it('should cut a long variable source in the writer prompt', () => {
    mocks.variables = [{
      group: 'trigger', name: 'distance', prints: 'N tiles', source: 'x'.repeat(200), mayBeEmpty: false, keep: false,
    }];
    try {
      const view = briefView([{ templateId: target.id, variantId: 'draft' }], catalogue([target, settled]), 1);
      expect(view.variants[0].variables[0].source).toBe('x'.repeat(80) + '...');
      expect(renderBrief(view)).toContain('x'.repeat(80) + '...');
    } finally {
      mocks.variables = [];
    }
  });

  it('should include each task’s saved copy and preserve paragraph breaks in both copy and examples', () => {
    const sample = template('sample-news', ['science'], [
      variant('draft', press, false, { text: {
        headline: '{{city}} opens a library',
        subheadline: 'Doors open at dusk',
        byline: 'The evening reporter',
        body: ['The doors swung open.\n\nReaders came in from the rain.'],
      } }),
      variant('another-draft', press),
      variant('settled', press, true, { text: { headline: 'Sample', body: ['Sample opening.\n\nSample ending.'] } }),
    ]);
    const rendered = renderBrief(briefView([
      { templateId: sample.id, variantId: 'draft' },
      { templateId: sample.id, variantId: 'another-draft' },
    ], catalogue([sample]), 1));
    const [examples, firstTask, secondTask] = rendered.split('## Task:');
    expect(examples).toContain('> Sample opening.\n\n> Sample ending.');
    expect(examples).not.toContain('{{city}} opens a library');
    for (const copy of ['{{city}} opens a library', 'Doors open at dusk', 'The evening reporter']) {
      expect(firstTask).toContain(copy);
      expect(secondTask).not.toContain(copy);
    }
    expect(firstTask).toContain('> The doors swung open.\n\n> Readers came in from the rain.');
    expect(secondTask).toContain('Headline for another-draft');
  });
});
