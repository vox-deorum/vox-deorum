/** Validate the live MCP boundary without importing server-side tool implementations. */
import { z } from 'zod';
import { MaxMajorCivs } from '../../../../mcp-server/dist/knowledge/schema/base.js';
import { issueDocumentSchema } from '../contracts/issue.js';
import { publicationStateSchema } from '../contracts/publication.js';

const paperIdSchema = z.number().int().min(0).max(MaxMajorCivs - 1);
const cutoffSchema = z.number().int().nonnegative();
const issueIdSchema = z.string();

const requestFields = {
  PlayerID: z.number(),
  Turn: z.number(),
  RequestID: z.string(),
  AsObserver: z.literal(true).optional(),
};

export const newspaperRequestSchema = z.discriminatedUnion('Kind', [
  z.object({ ...requestFields, Kind: z.literal('list'), PaperID: paperIdSchema.optional() }),
  z.object({ ...requestFields, Kind: z.literal('open'), PaperID: paperIdSchema, IssueID: issueIdSchema, ItemID: z.string().optional() }),
]);
export type NewspaperRequest = z.infer<typeof newspaperRequestSchema>;

/** Read the stored cutoff even if the editor can no longer read the checkpoint. */
export const liveCheckpointSchema = z.object({
  Checkpoint: z.unknown(),
  LastCheckTurn: cutoffSchema.nullable(),
});

/** Store only the checkpoint and the published issue, guarded by the round's game ID. */
export const liveSaveCheckSchema = z.object({
  ExpectedGameID: z.string().min(1),
  PlayerID: paperIdSchema,
  CutoffTurn: cutoffSchema,
  Checkpoint: publicationStateSchema,
  Issue: z.object({
    IssueID: issueIdSchema,
    Title: z.string(),
    ItemCount: z.number().int(),
    LeadHeadline: z.string(),
    Document: issueDocumentSchema,
  }).optional(),
});

export const savedCheckSchema = z.object({ Saved: z.literal(true) });

export const liveIssueListSchema = z.object({
  Papers: z.array(z.object({ PlayerID: paperIdSchema, Name: z.string(), Own: z.boolean() })),
  PaperID: paperIdSchema.nullable(),
  Issues: z.array(z.object({
    IssueID: issueIdSchema, CutoffTurn: cutoffSchema, Title: z.string(), ItemCount: z.number().int(), LeadHeadline: z.string().nullable(),
  })),
});

export const liveIssueSchema = z.object({
  PaperID: paperIdSchema, IssueID: issueIdSchema, CutoffTurn: cutoffSchema, Document: issueDocumentSchema,
});

// get-players drops false fields, so minor civilizations arrive without IsMajor.
const playerIdentitySchema = z.object({
  Civilization: z.string(),
  Leader: z.string(),
  TeamID: z.number().int().optional(),
  IsMajor: z.boolean().default(false),
});
export const livePlayersSchema = z.record(z.string(), z.union([z.string(), playerIdentitySchema]));
export type LivePlayer = z.infer<typeof playerIdentitySchema>;

const gameSettingsSchema = z.object({
  GameSpeed: z.string(),
  GameSpeedMultiplier: z.number().optional(),
  MapSize: z.string(),
  StartEra: z.string(),
  MaxTurns: z.number(),
});
export const liveSettingsSchema = z.object({ Success: z.literal(true), Result: gameSettingsSchema });

const mapGeometrySchema = z.object({
  mapWidth: z.number().int().positive(),
  mapHeight: z.number().int().positive(),
  mapWrapX: z.boolean(),
  mapWrapY: z.boolean(),
});
export const liveMapGeometrySchema = z.object({ Success: z.literal(true), Result: mapGeometrySchema });
export type LiveGameSettings = z.infer<typeof gameSettingsSchema> & Partial<z.infer<typeof mapGeometrySchema>>;
