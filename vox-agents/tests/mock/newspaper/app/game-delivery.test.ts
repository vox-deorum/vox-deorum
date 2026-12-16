/** Check game registration, structured transport, and explicit reader acknowledgements. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewspaperGameDelivery, type NewspaperGamePayload } from '../../../../src/newspaper/game-delivery.js';
import { createNewspaperBundle, createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';
import { deferred } from '../../../helpers/deferred.js';

afterEach(() => vi.useRealTimers());

/** Wrap a Lua response in the structured MCP contract returned by the actual tools. */
function envelope(structuredContent: Record<string, unknown>) {
  return { structuredContent, content: [] };
}

/** Supply normal registration, preparation, and delivery without connecting to a game. */
function fixture({ view }: { view: unknown } = { view: { width: 1140, height: 558, zoom: 1.25 } }) {
  const client = {
    connect: vi.fn().mockResolvedValue(undefined),
    callTool: vi.fn().mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'lua-executor') return envelope({ Success: true, Result: true });
      const values = args.Args as unknown[];
      return envelope({ success: true, result: args.Name === 'VoxDeorumNewspaperPrepare'
        ? { success: true, requestId: values[0], receiver: 4, view } : { success: true } });
    }),
  };
  const payload = {
    issue: createNewspaperIssue(), bundle: createNewspaperBundle(),
    assets: { 'page-0.dds': '/cache/bundle/page-0.dds' }, cacheRoot: '/cache',
    state: { activePageId: 'front', scrollByPage: {}, votes: {} },
  } satisfies NewspaperGamePayload;
  return { game: new NewspaperGameDelivery(client), client, payload };
}

describe('newspaper game delivery', () => {
  it('should connect, register with fixed source, prepare, and deliver data in argument arrays', async () => {
    const { game, client, payload } = fixture();
    const requestId = 'press-request "12"';
    const prepared = await game.prepare(requestId);
    expect(prepared).toEqual({ requestId, receiver: 4, view: { width: 1140, height: 558, zoom: 1.25 } });
    expect(client.callTool).toHaveBeenCalledWith('lua-executor', expect.objectContaining({
      Script: expect.stringMatching(/VoxDeorumNewspaperRegister\s*\(/),
      Target: 'client',
    }), { retry: false });
    const registration = client.callTool.mock.calls.find(([tool]) => tool === 'lua-executor');
    expect(registration?.[1].Script).not.toContain('press-request');
    expect(client.callTool).toHaveBeenCalledWith('call-lua-function', {
      Name: 'VoxDeorumNewspaperPrepare', Args: [requestId],
    }, { retry: false });
    await game.deliver(prepared, payload);
    expect(client.callTool).toHaveBeenCalledWith('call-lua-function', {
      Name: 'VoxDeorumNewspaperDeliver', Args: [requestId, payload],
    }, { retry: false });
  });

  it('should abandon a timed-out connection and allow a fresh retry after a connection failure', async () => {
    vi.useFakeTimers();
    const { game, client } = fixture();
    const connection = deferred();
    client.connect.mockReturnValueOnce(connection.promise);
    const rejected = expect(game.prepare()).rejects.toThrow(/MCP.*ready in time/i);
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
    connection.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.callTool).not.toHaveBeenCalled();

    client.connect.mockRejectedValueOnce(new Error('Connection refused'));
    await expect(game.prepare()).rejects.toThrow('Connection refused');
    await vi.advanceTimersByTimeAsync(5_000);
    const retry = deferred();
    client.connect.mockReturnValueOnce(retry.promise);
    const prepared = game.prepare('retry');
    await vi.advanceTimersByTimeAsync(5_000); // Cross the old deadline while the retry is still connecting.
    retry.resolve();
    await expect(prepared).resolves.toMatchObject({ requestId: 'retry', receiver: 4 });
  });

  it('should preserve a reader refusal without telling an already connected player to start a game', async () => {
    const { game, client } = fixture();
    client.callTool.mockResolvedValueOnce(envelope({ Success: true, Result: true }))
      .mockResolvedValueOnce(envelope({ success: true, result: { success: false, error: 'Observer has no player seat' } }));
    const prepared = game.prepare();
    await expect(prepared).rejects.toThrow(/observer.*seat/i);
    await expect(prepared).rejects.not.toThrow(/start.*game|game.*running/i);
  });

  it('should preserve registration errors and stop before preparing or rendering', async () => {
    const { game, client } = fixture();
    client.callTool.mockResolvedValueOnce(envelope({ Success: false, Error: { Message: 'No active game' } }));
    await expect(game.prepare()).rejects.toThrow(/no active game/i);
    expect(client.callTool.mock.calls.map(([tool]) => tool)).not.toContain('call-lua-function');
  });

  it.each([
    ['MCP error', { isError: true, content: [{ type: 'text', text: 'MCP unavailable' }] }, /MCP unavailable/i],
    ['Lua error', envelope({ success: false, error: { message: 'Function not registered' } }), /function not registered/i],
    ['reader refusal', envelope({ success: true, result: { success: false, error: 'Seat changed' } }), /seat changed/i],
    ['mismatched request', envelope({ success: true, result: {
      success: true, receiver: 4, requestId: 'another-request', view: { width: 1000, height: 600, zoom: 1 },
    } }), /valid.*request/i],
  ])('should reject a failed preparation: %s', async (_reason, response, message) => {
    const { game, client } = fixture();
    client.callTool.mockResolvedValueOnce(envelope({ Success: true, Result: true })).mockResolvedValueOnce(response);
    await expect(game.prepare('request')).rejects.toThrow(message);
  });

  it('should await delivery acknowledgement and reject a reader refusal', async () => {
    const { game, client, payload } = fixture();
    const prepared = await game.prepare();
    const sent = deferred();
    const acknowledgement = deferred<ReturnType<typeof envelope>>();
    client.callTool.mockImplementationOnce(() => {
      sent.resolve();
      return acknowledgement.promise;
    });
    const completed = vi.fn();
    const delivered = game.deliver(prepared, payload).then(completed);
    await sent.promise;
    expect(completed).not.toHaveBeenCalled();
    acknowledgement.resolve(envelope({ success: true, result: { success: false, error: 'Stale request' } }));
    await expect(delivered).rejects.toThrow('Stale request');
    client.callTool.mockRejectedValueOnce(new Error('DLL timeout'));
    await expect(game.deliver(prepared, payload)).rejects.toThrow('DLL timeout');
  });

  it.each([
    undefined,
    { width: 0, height: 558, zoom: 1 },
    { width: 1140, height: Infinity, zoom: 1 },
    { width: 1140, height: 558, zoom: 0.49 },
    { width: 1140, height: 558, zoom: 2.01 },
  ])('should explain how to update a reader returning an invalid publication view %#', async view => {
    const { game } = fixture({ view });
    await expect(game.prepare()).rejects.toThrow(/update.*mod.*reload.*game/i);
  });
});
