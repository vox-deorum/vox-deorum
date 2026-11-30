/**
 * @module newspaper/desk/drafts
 *
 * Keeps Writing Desk candidates in a JSON file next to the desk telemetry, so
 * model drafts survive a restart until they are cleared, settled, or reopened.
 * The file is read once on first use and rewritten after each change; an empty
 * store removes the file.
 */
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { DeskCandidate, DeskRef } from '../../types/api.js';
import { createLogger } from '../../utils/logger.js';
import { errorMessage } from '../../utils/errors.js';
import { deskRefKey } from './batch.js';

/** Default location, beside `newspaper/newspaper-desk-player-0.db` in the telemetry folder. */
export const defaultDeskDraftsFile = path.join('telemetry', 'newspaper', 'newspaper-desk-drafts.json');

const logger = createLogger('newspaper-desk');

const candidateSchema = z.object({
  id: z.string(),
  model: z.string(),
  headline: z.string(),
  subheadline: z.string().optional(),
  byline: z.string().optional(),
  body: z.array(z.string()),
  warnings: z.array(z.string()),
  createdAt: z.string(),
});
const fileSchema = z.object({
  variants: z.array(z.object({
    templateId: z.string(),
    variantId: z.string(),
    candidates: z.array(candidateSchema),
  })),
});

/** Validate serialized drafts for the store and offline tools. */
export function parseDeskDrafts(raw: string) {
  return fileSchema.parse(JSON.parse(raw));
}

let file = defaultDeskDraftsFile;
/** Candidates keyed by `deskRefKey`, loaded on first use. */
let store: Map<string, { ref: DeskRef; candidates: DeskCandidate[] }> | undefined;
/** Writes run one after another; `queued` merges changes made while one is waiting. */
let writes: Promise<void> = Promise.resolve();
let queued = false;

/** Point the store at another file and reload from it. Tests use this to stay out of the real file. */
export function useDeskDraftsFile(next: string = defaultDeskDraftsFile): void {
  file = next;
  store = undefined;
}

/** Read the saved drafts once, starting empty when the file is missing or unreadable. */
function drafts() {
  if (store) return store;
  store = new Map();
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      logger.warn('Could not read saved Writing Desk drafts', { file, error: errorMessage(error) });
    return store;
  }
  try {
    const saved = parseDeskDrafts(raw);
    for (const { templateId, variantId, candidates } of saved.variants) {
      const ref = { templateId, variantId };
      if (candidates.length) store.set(deskRefKey(ref), { ref, candidates });
    }
  } catch (error) {
    logger.warn('Ignoring malformed saved Writing Desk drafts', { file, error: errorMessage(error) });
  }
  return store;
}

/** Write the current store to disk, or remove the file when nothing is left. */
async function writeDrafts(): Promise<void> {
  const target = file;
  const variants = [...drafts().values()].map(({ ref, candidates }) => ({ ...ref, candidates }));
  if (!variants.length) {
    await rm(target, { force: true });
    return;
  }
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ variants }, null, 2)}\n`, 'utf8');
  await rename(temporary, target);
}

/** Queue one write that captures every change made before it starts. */
function saveDrafts(): void {
  if (queued) return;
  queued = true;
  writes = writes.then(async () => {
    queued = false;
    await writeDrafts();
  }).catch(error => {
    logger.warn('Could not save Writing Desk drafts', { file, error: errorMessage(error) });
  });
}

/** Wait until every queued change has reached disk. */
export function flushDeskDrafts(): Promise<void> {
  return writes;
}

/** Return a copy of a variant's drafts, newest last. */
export function readDrafts(ref: DeskRef): DeskCandidate[] {
  return [...(drafts().get(deskRefKey(ref))?.candidates ?? [])];
}

/** Replace a variant's drafts, dropping its entry when the list is empty, and save. */
export function writeVariantDrafts(ref: DeskRef, candidates: DeskCandidate[]): void {
  const key = deskRefKey(ref);
  if (candidates.length) drafts().set(key, { ref: { templateId: ref.templateId, variantId: ref.variantId }, candidates });
  else if (!drafts().delete(key)) return;
  saveDrafts();
}

/** Drop every draft, remove the saved file, and report how many were removed. */
export function clearAllDrafts(): number {
  let cleared = 0;
  for (const { candidates } of drafts().values()) cleared += candidates.length;
  drafts().clear();
  saveDrafts();
  return cleared;
}
