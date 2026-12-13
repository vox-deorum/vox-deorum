/**
 * Shared Writing Desk fixtures: fake catalogue builders, a stock-file copy for
 * editable catalogues, a temporary drafts file and test model aliases.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { config } from '../../src/agents/config/load.js';
import { deskWritingRulesPath, type DeskCatalogue, type DeskTemplate, type DeskTriggerDefinition, type DeskVariant } from '../../src/newspaper/desk/catalogue.js';
import { useDeskDraftsFile } from '../../src/newspaper/desk/drafts.js';
import { builtInCatalogueDirectory } from '../../src/newspaper/editorial/config/load.js';

/** Build one unsettled fake variant whose copy names its ID. */
export function deskVariant(id: string, extra: Partial<DeskVariant> = {}): DeskVariant {
  return {
    id,
    text: { headline: `Headline ${id}`, body: [`Body ${id}`] },
    settled: false,
    revision: `revision-${id}`,
    links: [],
    ...extra,
  };
}

/** Build one fake template that runs on `trigger-a` unless told otherwise. */
export function deskTemplate(id: string, variants: DeskVariant[], extra: Partial<DeskTemplate> = {}): DeskTemplate {
  return {
    id,
    file: `${id}.json`,
    tags: [],
    triggerSummary: `Summary ${id}`,
    triggers: ['trigger-a'],
    variants,
    ...extra,
  };
}

/** Build an editable catalogue seam around templates and trigger definitions. */
export function deskCatalogue(
  templates: DeskTemplate[],
  triggers: DeskTriggerDefinition[] = [{ id: 'trigger-a', subject: 'player', when: 'true' }],
  extra: Partial<DeskCatalogue> = {},
): DeskCatalogue {
  return { available: true, directory: '.', writingPath: deskWritingRulesPath, templates, triggers, ...extra };
}

/** Copy the stock constants, civic terms and styles into an editable catalogue folder with empty rule folders. */
export async function copyStockCatalogue(directory: string): Promise<void> {
  const stock = builtInCatalogueDirectory();
  await Promise.all(['templates', 'triggers', 'styles'].map(folder => mkdir(path.join(directory, folder), { recursive: true })));
  await Promise.all(['constants.json', 'civic-terms.json', 'styles/voice.json', 'styles/stance.json', 'styles/genre.json']
    .map(file => copyFile(path.join(stock, file), path.join(directory, file))));
}

/** Point the drafts store at a new temporary folder; `close` restores the default file and removes the folder. */
export function useTempDeskDrafts(): { directory: string; file: string; close: () => void } {
  const directory = mkdtempSync(path.join(tmpdir(), 'desk-drafts-'));
  const file = path.join(directory, 'drafts.json');
  useDeskDraftsFile(file);
  return {
    directory,
    file,
    close: () => {
      useDeskDraftsFile();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/** Register OpenAI chat aliases named after their models and return a function that removes them. */
export function addChatAliases(names: readonly string[]): () => void {
  for (const name of names) config.llms[name] = { provider: 'openai', name };
  return () => {
    for (const name of names) delete config.llms[name];
  };
}
