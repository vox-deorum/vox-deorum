/**
 * @module web/chat/deal
 *
 * The Express face of the blocking diplomacy operations: conversation close, deal inspection, and the
 * accept / reject deal actions.
 *
 * Everything here is HTTP: resolve the `chatId`, parse the request body, call a transport-neutral
 * action, map its typed errors onto the public status classes. The domain logic — the diplomacy-thread
 * guard, the live-turn and closed-this-turn gate, the per-thread lock, the authoritative backend call,
 * and the live-cache hydration — lives in `diplomacy/deal/deal-actions.ts` so the in-game panel can
 * take exactly the same path.
 *
 * Typed diplomacy failures use the shared `mapDiplomacyError` statuses from `./turn.js`; close answers
 * 500 for an unrecognized failure, deal actions 502.
 */

import { Router, type Request, type Response } from 'express';
import type {
  DealAcceptRequest,
  DealMessagesResponse,
  DealRejectRequest,
  ErrorResponse,
  GetChatResponse,
  InspectDealRequest,
  InspectDealResponse,
  EnvoyThread,
} from '../../types/index.js';
import {
  closeConversation,
  inspectDeal,
  readDealMessages,
} from '../../diplomacy/deal/deal.js';
import {
  acceptDealAction,
  rejectDealAction,
} from '../../diplomacy/deal/deal-actions.js';
import { withThreadLock } from '../../diplomacy/turn/chat-turn-commit.js';
import { requireOpenConversationTurn } from '../../diplomacy/turn/live-turn.js';
import { audienceID, insertDurableRows } from '../../diplomacy/transcript/transcript.js';
import { createLogger } from '../../utils/logger.js';
import { errorMessage } from '../../utils/errors.js';
import { DealPayloadSchema } from '../../../../mcp-server/dist/diplomacy/deals/deal-schema.js';
import { sendError } from '../http-utils.js';
import { enrichChat } from './enrichment.js';
import { chatThreadStore } from './store.js';
import { mapDiplomacyError } from './turn.js';

const logger = createLogger('webui:chat-deal');

/** Resolve a diplomacy thread or send the public lookup or mode error. */
function resolveDealThread(
  chatId: string,
  res: Response,
  modeError = 'Only diplomacy conversations support deal actions',
): EnvoyThread | undefined {
  const thread = chatThreadStore.get(chatId);
  if (!thread) {
    sendError(res, 404, 'Chat thread not found');
    return undefined;
  }
  if (!thread.diplomacy) {
    sendError(res, 400, modeError);
    return undefined;
  }
  return thread;
}

/**
 * Send the shared status for a typed diplomacy failure, or log `fallback` and send `fallbackStatus`
 * for an unrecognized failure, with fixed text for 500 and the error detail otherwise.
 */
function sendDealError(
  res: Response,
  error: unknown,
  fallback: string,
  fallbackStatus = 502,
): void {
  const known = mapDiplomacyError(error);
  if (known) {
    sendError(res, known.status, known.error);
    return;
  }
  logger.error(fallback, { error });
  sendError(
    res,
    fallbackStatus,
    fallbackStatus === 500 ? fallback : errorMessage(error, fallback),
  );
}

/** Register conversation close and blocking deal-status routes. */
export function createAgentDealStatusRoutes(): Router {
  const router = Router();

  router.post(
    '/agents/chat/:chatId/close',
    async (
      req: Request<{ chatId: string }, object, { message?: string }>,
      res: Response<GetChatResponse | ErrorResponse>,
    ): Promise<void> => {
      const thread = resolveDealThread(
        req.params.chatId,
        res,
        'Only diplomacy conversations can be closed.',
      );
      if (!thread) return;

      const content = req.body?.message?.trim() || 'The conversation has been closed.';
      try {
        // The same live-turn/closed guard the deal actions use; a conversation already closed on this
        // turn cannot be closed again. `closeConversation` retracts any open offer first, then writes
        // the close, and hands back both durable rows so the cache is repaired from what it committed.
        requireOpenConversationTurn(thread, {
          closedMessage: 'This conversation is already closed this turn.',
        });
        await withThreadLock(thread, async () => {
          const { rows } = await closeConversation(thread, audienceID(thread), content);
          insertDurableRows(thread, rows);
          thread.metadata!.updatedAt = new Date();
        });
        res.json({ ...thread, ...enrichChat(thread) });
      } catch (error) {
        sendDealError(res, error, 'Failed to close conversation', 500);
      }
    },
  );

  router.post(
    '/agents/chat/:chatId/deal/inspect',
    async (
      req: Request<{ chatId: string }, object, InspectDealRequest>,
      res: Response<InspectDealResponse | ErrorResponse>,
    ): Promise<void> => {
      const thread = resolveDealThread(req.params.chatId, res);
      if (!thread) return;

      let deal: InspectDealRequest['deal'];
      if (req.body?.deal !== undefined) {
        const parsed = DealPayloadSchema.safeParse(req.body.deal);
        if (!parsed.success) {
          sendError(res, 400, `Invalid deal payload: ${parsed.error.message}`);
          return;
        }
        deal = parsed.data;
      }

      try {
        res.json(await inspectDeal(thread.player1ID, thread.player2ID, deal));
      } catch (error) {
        logger.error('Failed to inspect deal', { error });
        sendError(res, 502, errorMessage(error, 'Failed to inspect deal'));
      }
    },
  );

  router.post(
    '/agents/chat/:chatId/deal/reject',
    async (
      req: Request<{ chatId: string }, object, DealRejectRequest>,
      res: Response<GetChatResponse | ErrorResponse>,
    ): Promise<void> => {
      const thread = resolveDealThread(req.params.chatId, res);
      if (!thread) return;

      const proposalMessageID = req.body?.proposalMessageID;
      if (typeof proposalMessageID !== 'number') {
        sendError(res, 400, 'proposalMessageID (number) is required');
        return;
      }

      try {
        // A repeat of a rejection this endpoint already made returns the existing row and writes
        // nothing (`changed: false`); the Web response is identical either way, since the client
        // renders the conversation, not the transition.
        await rejectDealAction(thread, proposalMessageID, req.body?.content);
        res.json({ ...thread, ...enrichChat(thread) });
      } catch (error) {
        sendDealError(res, error, 'Failed to append deal-reject');
      }
    },
  );

  router.post(
    '/agents/chat/:chatId/deal/accept',
    async (
      req: Request<{ chatId: string }, object, DealAcceptRequest>,
      res: Response<GetChatResponse | ErrorResponse>,
    ): Promise<void> => {
      const thread = resolveDealThread(req.params.chatId, res);
      if (!thread) return;
      if (typeof req.body?.proposalMessageID !== 'number') {
        sendError(res, 400, 'proposalMessageID (number) is required');
        return;
      }

      try {
        await acceptDealAction(thread, req.body.proposalMessageID);
        res.json({ ...thread, ...enrichChat(thread) });
      } catch (error) {
        sendDealError(res, error, 'Failed to enact deal');
      }
    },
  );

  router.get(
    '/agents/chat/:chatId/deals',
    async (
      req: Request<{ chatId: string }>,
      res: Response<DealMessagesResponse | ErrorResponse>,
    ): Promise<void> => {
      const thread = resolveDealThread(req.params.chatId, res);
      if (!thread) return;
      try {
        res.json({ messages: await readDealMessages(thread.player1ID, thread.player2ID) });
      } catch (error) {
        logger.error('Failed to read deal messages', { error });
        sendError(res, 502, errorMessage(error, 'Failed to read deal messages'));
      }
    },
  );

  return router;
}
