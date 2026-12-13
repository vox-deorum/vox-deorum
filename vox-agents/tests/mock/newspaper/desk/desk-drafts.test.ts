import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskGenerateRequest, DeskRef } from '../../../../src/types/api.js';
import { useDeskDraftsFile } from '../../../../src/newspaper/desk/drafts.js';
import type { DeskWriteReply, DeskWriter } from '../../../../src/newspaper/desk/generate.js';
import {
  clearAllCandidates,
  clearCandidates,
  getCandidates,
  getCurrentJob,
  startJob,
  stopJob,
  waitForJob,
} from '../../../../src/newspaper/desk/generate.js';
import { addChatAliases, deskCatalogue, deskTemplate, deskVariant, useTempDeskDrafts } from '../../../helpers/newspaper-desk.js';

vi.mock('../../../../src/newspaper/desk/catalogue.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/newspaper/desk/catalogue.js')>(),
  readDeskCatalogue: async () => deskCatalogue([deskTemplate('press-news', [deskVariant('one'), deskVariant('two')])]),
}));

const modelA = 'desk-test-model-a';
const modelB = 'desk-test-model-b';
const one = { templateId: 'press-news', variantId: 'one' };
const two = { templateId: 'press-news', variantId: 'two' };

/** Answer every ref with the requested number of choices, labelled by variant and run so each choice differs. */
function replyFor(request: { refs: DeskRef[]; choices: number }, label = 'draft'): DeskWriteReply {
  return {
    variants: request.refs.map(ref => ({
      ...ref,
      choices: Array.from({ length: request.choices }, (_, index) => ({ headline: `${ref.variantId} ${label} ${index}`, body: ['Body'] })),
    })),
  };
}

const request = (refs: DeskRef[], choices = 1, models = [modelA]): DeskGenerateRequest => ({ refs, models, choices });

/** Make a writer that waits until the test releases it. */
function heldWriter() {
  let release!: (reply: DeskWriteReply) => void;
  const pending = new Promise<DeskWriteReply>(resolve => { release = resolve; });
  return { writer: (() => pending) as DeskWriter, release };
}

describe('newspaper desk drafts', () => {
  let drafts: ReturnType<typeof useTempDeskDrafts>;
  let removeAliases: () => void;
  beforeEach(() => {
    drafts = useTempDeskDrafts();
    removeAliases = addChatAliases([modelA, modelB]);
  });

  afterEach(async () => {
    stopJob();
    await waitForJob();
    clearAllCandidates();
    await waitForJob();
    drafts.close();
    removeAliases();
  });

  it('should reload saved drafts after a restart and keep them cleared after a restart', async () => {
    await startJob(request([one, two], 2), async input => replyFor(input));
    await waitForJob();
    const saved = [getCandidates(one), getCandidates(two)];
    expect(saved.every(rows => rows.length === 2)).toBe(true);

    // Pointing the store at the same file drops the in-memory copy, as a restart would.
    useDeskDraftsFile(drafts.file);
    expect([getCandidates(one), getCandidates(two)]).toEqual(saved);

    clearCandidates(one);
    await waitForJob();
    useDeskDraftsFile(drafts.file);
    expect(getCandidates(one)).toEqual([]);
    expect(getCandidates(two)).toEqual(saved[1]);

    expect(clearAllCandidates()).toBe(2);
    await waitForJob();
    useDeskDraftsFile(drafts.file);
    expect(getCandidates(two)).toEqual([]);
  });

  it('should keep only the newest 30 drafts for each variant, also after a restart', async () => {
    // 20 drafts each for two variants (40 in all), then 15 more for the first variant only.
    await startJob(request([one, two], 20), async input => replyFor(input, 'first'));
    await waitForJob();
    await startJob(request([one], 15), async input => replyFor(input, 'second'));
    await waitForJob();
    const expectedOne = [
      ...Array.from({ length: 15 }, (_, index) => `one first ${index + 5}`),
      ...Array.from({ length: 15 }, (_, index) => `one second ${index}`),
    ];
    const expectedTwo = Array.from({ length: 20 }, (_, index) => `two first ${index}`);
    const headlines = (ref: DeskRef) => getCandidates(ref).map(({ headline }) => headline);
    expect([headlines(one), headlines(two)]).toEqual([expectedOne, expectedTwo]);
    useDeskDraftsFile(drafts.file);
    expect([headlines(one), headlines(two)]).toEqual([expectedOne, expectedTwo]);
  });

  it('should discard results prepared before a variant is cleared', async () => {
    const { writer, release } = heldWriter();
    await startJob(request([one]), writer);
    clearCandidates(one);
    release(replyFor({ refs: [one], choices: 1 }));
    await waitForJob();
    expect(getCandidates(one)).toEqual([]);
  });

  it('should clear every candidate after a stopped run and keep the job history', async () => {
    const first = await startJob(request([one, two], 1, [modelA, modelB]), async input => replyFor(input));
    await waitForJob();
    expect(first.status).toBe('done');
    expect(getCandidates(one)).toHaveLength(2);
    expect(getCandidates(two)).toHaveLength(2);

    const { writer, release } = heldWriter();
    const stopped = await startJob(request([one], 1, [modelB]), writer);
    stopJob();
    release(replyFor({ refs: [one], choices: 1 }));
    await waitForJob();
    expect(stopped.status).toBe('stopped');

    expect(clearAllCandidates()).toBe(4);
    expect(getCandidates(one)).toEqual([]);
    expect(getCandidates(two)).toEqual([]);
    expect(getCurrentJob()).toBe(stopped);
  });

  it('should refuse to clear candidates while a job is running', async () => {
    const { writer, release } = heldWriter();
    const job = await startJob(request([one]), writer);
    expect(() => clearAllCandidates()).toThrow(expect.objectContaining({ status: 409 }));
    expect(getCurrentJob()).toBe(job);
    stopJob();
    release(replyFor({ refs: [one], choices: 1 }));
    await waitForJob();
    expect(clearAllCandidates()).toBe(0);
  });
});
