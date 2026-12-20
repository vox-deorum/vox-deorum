import { z } from 'zod';
import { newspaperArchiveIndexSchema, newspaperArchiveScopeSchema } from '../../../../mcp-server/dist/newspaper/contracts/protocol.js';
import { issueDocumentSchema } from './issue.js';
import { publishedItemRecordSchema, voteSchema } from './publication.js';

/** Ordered entries belonging to the configured receiver and replay run. */
export const archiveListSchema = z.object({ issues: z.array(newspaperArchiveIndexSchema) });

/** Immutable content and article provenance paired with today's replaceable votes. */
export const archiveIssueSchema = z.object({
  index: newspaperArchiveIndexSchema,
  issue: issueDocumentSchema,
  votes: z.record(z.string(), voteSchema),
  articles: z.array(publishedItemRecordSchema),
});

/** A scope is required on mutations so stale tabs cannot alter another replay. */
export const archiveVoteRequestSchema = newspaperArchiveScopeSchema.extend({
  itemId: z.string().min(1), value: voteSchema,
});

export type ArchiveIssue = z.infer<typeof archiveIssueSchema>;
export type ArchiveList = z.infer<typeof archiveListSchema>;
