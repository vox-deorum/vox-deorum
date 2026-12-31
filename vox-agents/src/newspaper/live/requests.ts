import { mcpClient } from '../../agents/mcp/mcp-client.js';
import { unwrapMcpResponse } from '../../agents/mcp/mcp-response.js';
import type { IssueDocument } from '../contracts/issue.js';
import { errorMessage } from '../../utils/errors.js';
import type { NewspaperApplication } from '../application.js';
import type { NewspaperGameDelivery, NewspaperGameScope } from '../game-delivery.js';
import { liveIssueListSchema, liveIssueSchema, type NewspaperRequest } from './contracts.js';

/** Give MCP the mod's reading seat and answer only while the request belongs to this game. */
export async function handleNewspaperRequest(
  request: NewspaperRequest,
  scope: NewspaperGameScope,
  game: NewspaperGameDelivery,
  app: Pick<NewspaperApplication, 'exportIssue' | 'warm'>,
): Promise<void> {
  const args = {
    ReaderID: request.PlayerID,
    ...(request.AsObserver ? { AsObserver: request.AsObserver } : {}),
    ...(request.PaperID !== undefined ? { PaperID: request.PaperID } : {}),
  };
  if (request.Kind === 'list') {
    void app.warm();
    return game.replyList(request.RequestID, readList(args), scope);
  }

  try {
    const document = await fetchLiveIssue(args, request.PaperID, request.IssueID);
    if (!scope.isCurrent()) return;
    const prepared = await game.prepare(request.RequestID, request.PaperID, scope);
    if (scope.isCurrent()) await app.exportIssue(document, prepared);
  } catch (error) {
    if (scope.isCurrent()) {
      await game.notify('VoxDeorumNewspaperOpenFailed', [request.RequestID, errorMessage(error)], scope);
    }
  }
}

/** Fetch one issue, and refuse a saved document that belongs to another paper, issue or turn. */
export async function fetchLiveIssue(reader: Record<string, unknown>, paperID: number, issueID: string): Promise<IssueDocument> {
  const { PaperID, IssueID, CutoffTurn, Document } = liveIssueSchema.parse(
    await callLiveTool('get-newspaper-issue', { ...reader, PaperID: paperID, IssueID: issueID }),
  );
  if (PaperID !== paperID || IssueID !== issueID || Document.receiver.playerId !== PaperID
    || Document.issueId !== IssueID || Document.cutoff.turn !== CutoffTurn) {
    throw new Error('The saved newspaper issue does not match the requested issue.');
  }
  return Document;
}

/** Translate the archive result or lookup failure into the mod's list reply. */
async function readList(args: Record<string, unknown>) {
  try {
    const result = liveIssueListSchema.parse(await callLiveTool('list-newspaper-issues', args));
    return {
      papers: result.Papers.map(({ PlayerID, Name, Own }) => ({ playerId: PlayerID, name: Name, own: Own })),
      paperId: result.PaperID,
      issues: result.Issues.map(({ IssueID, CutoffTurn, Title, ItemCount, LeadHeadline }) => ({
        issueId: IssueID, cutoffTurn: CutoffTurn, title: Title, itemCount: ItemCount, leadHeadline: LeadHeadline,
      })),
    };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

/** Unwrap one active-game tool call without retrying it after a transport loss. */
export async function callLiveTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return unwrapMcpResponse(await mcpClient.callTool(name, args, { retry: false }), name);
}
