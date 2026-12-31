/** Register the mod reader and exchange structured requests through the shared MCP client. */
import { randomUUID } from 'node:crypto';
import { mcpClient } from '../agents/mcp/mcp-client.js';
import { unwrapMcpResponse } from '../agents/mcp/mcp-response.js';
import { asRecord } from '../utils/guards.js';
import { errorMessage } from '../utils/errors.js';
import type { buildLuaFixturePayload } from './export/lua-fixture.js';
import { newspaperViewSchema, type NewspaperView } from './contracts/render.js';

/** Bind delivery to the game observed when the request or round began. */
export interface NewspaperGameScope { gameId?: string; isCurrent: () => boolean }
export interface PreparedNewspaper { requestId: string; receiver: number; view: NewspaperView; scope?: NewspaperGameScope }
export type NewspaperGamePayload = ReturnType<typeof buildLuaFixturePayload>;
type NewspaperClient = Pick<typeof mcpClient, 'connect' | 'callTool'>;
type NewspaperNotification = 'VoxDeorumNewspaperOpenFailed' | 'VoxDeorumNewspaperPublished';
const connectionWaitMs = 8_000;

/** Explain either a transport error object or a reader's explicit rejection. */
function rejection(error: unknown, fallback: string): string {
  const details = asRecord(error);
  return typeof error === 'string' ? error
    : typeof details?.message === 'string' ? details.message
    : typeof details?.Message === 'string' ? details.Message : fallback;
}

/** Keep preparation before capture and acknowledge delivery only when the mod accepted the issue. */
export class NewspaperGameDelivery {
  /** Reuse the process-wide connection and preserve established timeouts for game-bound calls. */
  constructor(private readonly client: NewspaperClient = mcpClient) {}

  /** Capture the game reader's current seat, request token, and publication view before rendering. */
  async prepare(requestId: string = randomUUID(), paperId?: number, scope?: NewspaperGameScope): Promise<PreparedNewspaper> {
    await this.register(scope);
    const result = await this.call('VoxDeorumNewspaperPrepare', paperId === undefined ? [requestId] : [requestId, paperId], scope);
    const receiver = result.receiver;
    if (result.requestId !== requestId || typeof receiver !== 'number' || !Number.isInteger(receiver)
      || receiver < 0 || (paperId !== undefined && receiver !== paperId)) {
      throw new Error('The newspaper reader did not return a valid active seat and request.');
    }
    const view = newspaperViewSchema.safeParse(result.view);
    if (!view.success) {
      throw new Error('The newspaper reader did not return a valid publication view. Update the Vox Deorum mod and reload the game before trying again.');
    }
    return { requestId, receiver, view: view.data, ...(scope ? { scope } : {}) };
  }

  /** Send plain data as structured arguments and wait for the mod to accept it; the reader draws on its next UI frame. */
  async deliver(prepared: PreparedNewspaper, payload: NewspaperGamePayload): Promise<void> {
    try {
      await this.call('VoxDeorumNewspaperDeliver', [prepared.requestId, payload], prepared.scope);
    } catch (error) {
      throw new Error(`The game did not confirm opening the newspaper. ${errorMessage(error)}`);
    }
  }

  /** Register the reader while MCP looks up the list, then send one reply to the original game. */
  async replyList(requestId: string, reply: Promise<unknown>, scope: NewspaperGameScope): Promise<void> {
    const [list] = await Promise.all([reply, this.register(scope)]);
    if (scope.isCurrent()) await this.call('VoxDeorumNewspaperList', [requestId, list], scope);
  }

  /** Register before sending a failure or publication notice to the mod. */
  async notify(name: NewspaperNotification, args: unknown[], scope: NewspaperGameScope): Promise<void> {
    await this.register(scope);
    await this.call(name, args, scope);
  }

  /** Ask the current mod context to register its newspaper functions. */
  private async register(scope?: NewspaperGameScope): Promise<void> {
    await this.connect();
    this.assertCurrent(scope);
    const registered = unwrapMcpResponse(await this.client.callTool('lua-executor', {
      Script: 'LuaEvents.VoxDeorumNewspaperRegister(); return true',
      Description: 'Register the Vox Deorum newspaper reader',
      Target: 'client',
    }, { retry: false }), 'Newspaper reader registration');
    if (registered.Success !== true || registered.Result !== true) {
      throw new Error(rejection(registered.Error, 'The Vox Deorum mod could not register its newspaper reader.'));
    }
  }

  /** Refuse to dispatch work invalidated by a game switch or publisher shutdown. */
  private assertCurrent(scope?: NewspaperGameScope): void {
    if (scope?.isCurrent() === false) throw new Error('The newspaper request no longer belongs to the active game.');
  }

  /** Bound only this caller's initial connection wait without cancelling the shared connection. */
  private async connect(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.client.connect(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('The MCP service did not become ready in time.')), connectionWaitMs);
        }),
      ]);
    } catch (error) {
      throw new Error(`Cannot connect to the MCP service for newspaper delivery. Check that the Vox Deorum services are running and try again. ${errorMessage(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Check the MCP envelope, Lua transport response, and reader acknowledgement separately. */
  private async call(name: string, args: unknown[], scope?: NewspaperGameScope): Promise<Record<string, unknown>> {
    this.assertCurrent(scope);
    const response = unwrapMcpResponse(await this.client.callTool('call-lua-function', {
      Name: name, Args: args,
      ...(scope?.gameId ? { ExpectedGameID: scope.gameId } : {}),
    }, { retry: false }), name);
    if (response.success !== true) {
      throw new Error(`${rejection(response.error, `${name} failed.`)} Check that a Civilization V game is running with the Vox Deorum mod enabled.`);
    }
    const result = asRecord(response.result);
    if (result?.success !== true) throw new Error(rejection(result?.error, `${name} was rejected by the newspaper reader.`));
    return result;
  }
}
