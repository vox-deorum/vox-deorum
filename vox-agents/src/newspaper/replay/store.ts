import { realpathSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ReplayNewspaperStore, newspaperReplaySchemaVersion } from '../../../../mcp-server/dist/newspaper/archive/replay-store.js';
import { NewspaperStoreConflictError } from '../../../../mcp-server/dist/newspaper/archive/store.js';
import { archiveIssueSchema, type ArchiveIssue, type ArchiveList } from '../contracts/archive.js';
import { replayStateSchema } from '../contracts/replay.js';
import { publicationStateSchema, type PublicationState } from '../contracts/publication.js';
import { issueDocumentSchema, type IssueDocument } from '../contracts/issue.js';
import { leadHeadline } from '../contracts/issue-text.js';
import { checkCoverageSchema, type CheckCoverage } from '../contracts/coverage.js';

export { NewspaperStoreConflictError as ReplayStoreConflictError };

const checkpointSchema = z.object({ session: replayStateSchema, publication: publicationStateSchema, configuration: z.unknown().optional() });
export type ReplayCheckpoint = z.infer<typeof checkpointSchema>;

/** Refuse source aliases, symlinks and existing hardlinks before creating an output file. */
export function resolveReplayOutput(sourcePath: string, outputPath?: string): string {
  const source = realpathSync(sourcePath);
  const output = path.resolve(outputPath ?? path.join(process.cwd(), '.tmp', 'newspaper', `replays-v${newspaperReplaySchemaVersion}.sqlite`));
  const sourceStat = statSync(source);
  if (existsSync(output)) {
    const outputStat = statSync(output);
    if (realpathSync(output).toLowerCase() === source.toLowerCase()
      || (sourceStat.dev === outputStat.dev && sourceStat.ino === outputStat.ino)) {
      throw new Error('The newspaper output database must be separate from the source recording.');
    }
  } else if (output.toLowerCase() === source.toLowerCase()) {
    throw new Error('The newspaper output database must be separate from the source recording.');
  }
  return output;
}

/** Parse coverage and normalize the older label for a story that found no slot. */
function readCoverage(saved: unknown): CheckCoverage {
  const coverage = checkCoverageSchema.parse(saved);
  if (coverage.status === 'published')
    for (const candidate of coverage.candidates) if (candidate.outcome === 'unpublished') candidate.outcome = 'unplaced';
  return coverage;
}

/** Validate replay data around the shared newspaper store. */
export class ReplayStore {
  private readonly store: ReplayNewspaperStore;
  private readonly revisions = new Map<string, number>();

  /** Open the dedicated replay output file through the MCP store. */
  constructor(filename: string) {
    this.store = ReplayNewspaperStore.open(filename);
  }

  /** Create an explicit branch or new run without overwriting saved history. */
  create(sourceIdentity: string, checkpoint: ReplayCheckpoint, parentRunId?: string): void {
    const state = checkpointSchema.parse(checkpoint);
    const { runId, settings: { receiverPlayerID } } = state.session;
    if (!runId) throw new Error('A replay checkpoint requires a run ID.');
    this.store.create(runId, receiverPlayerID, sourceIdentity, state.publication.lastCheckTurn, state, parentRunId);
    this.revisions.set(JSON.stringify([runId, receiverPlayerID]), 0);
  }

  /** Resume only the requested source, branch and receiving player. */
  load(runId: string, receiver: number, sourceIdentity: string): ReplayCheckpoint {
    const saved = this.store.checkpoint(runId, receiver);
    if (!saved) throw new Error('The requested replay run and receiver were not found. Choose New run and Generate to regenerate editions from the recording.');
    if (saved.sourceIdentity !== sourceIdentity) throw new Error('This run belongs to a different source recording.');
    const checkpoint = checkpointSchema.parse(saved.checkpoint);
    this.revisions.set(JSON.stringify([runId, receiver]), saved.revision);
    return checkpoint;
  }

  /** Validate and persist a completed check with any edition, evidence and coverage. */
  commit(checkpoint: ReplayCheckpoint, issue?: IssueDocument, coverage?: CheckCoverage): void {
    const next = checkpointSchema.parse(checkpoint);
    const { runId, settings: { receiverPlayerID: receiver }, cursor: { cutoffTurn } } = next.session;
    if (!runId) throw new Error('A replay checkpoint requires a run ID.');
    if (cutoffTurn === null || next.publication.lastCheckTurn !== cutoffTurn) throw new Error('Check and checkpoint cutoffs must agree.');
    if (coverage && coverage.turn !== cutoffTurn) throw new Error('Coverage and checkpoint cutoffs must agree.');
    const key = JSON.stringify([runId, receiver]);
    const revision = this.revisions.get(key);
    if (revision === undefined) throw new NewspaperStoreConflictError('Resume this replay run before saving changes.');

    const document = issue && issueDocumentSchema.parse(issue);
    const evidence = document && next.publication.issues.find(record => record.issueId === document.issueId);
    if (document) {
      if (document.receiver.playerId !== receiver || document.timelineId !== runId || document.cutoff.turn !== cutoffTurn)
        throw new Error('Issue identity does not match its replay checkpoint.');
      if (!evidence) throw new Error('Published issue evidence is missing from the checkpoint.');
    }
    this.store.saveCheck(runId, receiver, {
      cutoffTurn, checkpoint: next, coverage: coverage && checkCoverageSchema.parse(coverage),
      issue: document && {
        issueId: document.issueId, title: document.publication.title, itemCount: document.items.length,
        leadHeadline: leadHeadline(document), document, evidence,
      },
    }, revision);
    this.revisions.set(key, revision + 1);
  }

  /** Save replaceable preferences or votes while retaining the saved cutoff. */
  save(checkpoint: ReplayCheckpoint): void {
    const state = checkpointSchema.parse(checkpoint);
    const { runId, settings: { receiverPlayerID: receiver } } = state.session;
    if (!runId) throw new Error('A replay checkpoint requires a run ID.');
    const key = JSON.stringify([runId, receiver]);
    const revision = this.revisions.get(key);
    if (revision === undefined) throw new NewspaperStoreConflictError('Resume this replay run before saving changes.');
    this.store.replaceCheckpoint(runId, receiver, state, revision);
    this.revisions.set(key, revision + 1);
  }

  /** List only this branch's receiver, in publication order. */
  list(runId: string, receiver: number): ArchiveList {
    return { issues: this.store.list(runId, receiver).map(index => ({ ...index, runId, receiverPlayerID: receiver })) };
  }

  /** Read an edition and its sources with the current votes for its articles. */
  get(runId: string, receiver: number, issueId: string, publication: PublicationState): ArchiveIssue | undefined {
    const saved = this.store.get(runId, receiver, issueId);
    if (!saved) return undefined;
    const { document, evidence, ...index } = saved;
    const issue = issueDocumentSchema.parse(document);
    return archiveIssueSchema.parse({
      index: { ...index, runId, receiverPlayerID: receiver },
      issue, articles: evidence?.items, votes: Object.fromEntries(issue.items.map(item => [item.id, publication.votes[item.id] ?? 0])),
    });
  }

  /** Read every saved check's coverage, in cutoff order. */
  coverage(runId: string, receiver: number): CheckCoverage[] {
    return this.store.coverage(runId, receiver).map(readCoverage);
  }

  /** Read one check's coverage, or undefined when that check saved none. */
  checkCoverage(runId: string, receiver: number, turn: number): CheckCoverage | undefined {
    const [saved] = this.store.coverage(runId, receiver, turn);
    return saved && readCoverage(saved);
  }

  /** Close the output connection after the session has drained its queue. */
  close(): void { this.store.close(); }
}
