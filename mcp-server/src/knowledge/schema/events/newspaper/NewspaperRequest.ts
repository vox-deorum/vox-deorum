import { z } from 'zod';
import { MaxMajorCivs } from '../../base.js';

/** A request from the in-game newspaper panel to list papers or open an issue. */
export const NewspaperRequest = z.object({
  PlayerID: z.number(),
  Turn: z.number(),
  RequestID: z.string(),
  Kind: z.enum(['list', 'open']),
  PaperID: z.number().int().min(0).max(MaxMajorCivs - 1).optional(),
  IssueID: z.string().optional(),
  ItemID: z.string().optional(),
  AsObserver: z.literal(true).optional(),
}).superRefine((request, context) => {
  // Require a target only when the mod is opening an issue.
  if (request.Kind === 'open') {
    if (request.PaperID === undefined) context.addIssue({ code: 'custom', path: ['PaperID'], message: 'An open request needs a paper ID.' });
    if (request.IssueID === undefined) context.addIssue({ code: 'custom', path: ['IssueID'], message: 'An open request needs an issue ID.' });
  } else if (request.IssueID !== undefined || request.ItemID !== undefined) {
    context.addIssue({ code: 'custom', message: 'Only an open request can name an issue or article.' });
  }
});
