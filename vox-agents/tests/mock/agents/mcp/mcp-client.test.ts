/** Check MCP connection and retry behavior without making network connections. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCPClient } from '../../../../src/agents/mcp/mcp-client.js';
import { deferred } from '../../../helpers/deferred.js';

/** Keep the real call policy and event emitter while supplying only its SDK and connection state. */
function fixture() {
  const client = Object.create(MCPClient.prototype) as MCPClient;
  const dispatch = vi.fn().mockResolvedValue({ content: [] });
  const state = { isConnected: true, client: { callTool: dispatch } };
  Object.assign(client, state);
  return { client, dispatch,
    /** Simulate the connection state change emitted by the real SDK transport. */
    disconnect: () => Object.assign(client, { isConnected: false }),
    /** Simulate the transport becoming available again. */
    reconnect: () => Object.assign(client, { isConnected: true }),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('MCP client reconnect', () => {
  it('should wait for disconnect before opening a fresh connection', async () => {
    const { client } = fixture();
    const closing = deferred();
    const oldConnection = { close: vi.fn().mockReturnValue(closing.promise), connect: vi.fn() };
    const response = { content: [] };
    const newConnection = {
      connect: vi.fn().mockResolvedValue(undefined),
      callTool: vi.fn().mockResolvedValue(response),
    };
    Object.assign(client, {
      client: oldConnection,
      /** Install a fresh SDK client without creating a real transport. */
      initializeClient: () => Object.assign(client, { client: newConnection }),
    });

    const disconnecting = client.disconnect();
    const reconnecting = client.connect();
    closing.resolve();
    await Promise.all([disconnecting, reconnecting]);

    expect(oldConnection.connect).not.toHaveBeenCalled();
    expect(newConnection.connect).toHaveBeenCalled();
    await expect(client.callTool('get-players')).resolves.toBe(response);
  });
});

describe('MCP client tool retry policy', () => {
  it('reports a persistent game timeout but never replays a managed transport loss', async () => {
    vi.stubEnv('VD_LAUNCH_MODE', 'strategist');
    const { client, dispatch, disconnect } = fixture();
    const onError = vi.fn();
    client.onToolError(onError);
    const timeout = new Error('Game timed out');
    dispatch.mockRejectedValue(timeout);
    await expect(client.callTool('pause-game')).rejects.toBe(timeout);
    expect(dispatch).toHaveBeenCalledTimes(4);
    expect(onError).toHaveBeenCalledExactlyOnceWith({ toolName: 'pause-game', error: timeout });
    dispatch.mockImplementationOnce(async () => { disconnect(); throw new Error('Socket closed'); });
    await expect(client.callTool('pause-game')).rejects.toThrow();
    expect(dispatch).toHaveBeenCalledTimes(5);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('should reject a nonretrying call when transport disconnects without waiting for reconnection or dispatching again', async () => {
    const { client, dispatch, disconnect } = fixture();
    const onError = vi.fn();
    client.onToolError(onError);
    const failure = new Error('Transport disconnected');
    dispatch.mockImplementationOnce(async () => { disconnect(); throw failure; });
    await expect(client.callTool('call-lua-function', { Name: 'Show', Args: [] }, { retry: false })).rejects.toBe(failure);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledExactlyOnceWith({ toolName: 'call-lua-function', error: failure });
    expect(dispatch).toHaveBeenCalledWith(expect.any(Object), undefined,
      expect.objectContaining({ timeout: 660_000, resetTimeoutOnProgress: true }));
  });

  it('should preserve the default retries for existing callers', async () => {
    const { client, dispatch } = fixture();
    const result = { content: [{ type: 'text', text: 'done' }] };
    dispatch.mockRejectedValueOnce(new Error('Temporary failure')).mockResolvedValueOnce(result);
    await expect(client.callTool('get-players', {})).resolves.toBe(result);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('should return a best-effort tool failure only to the caller', async () => {
    const { client, dispatch } = fixture();
    const onError = vi.fn();
    client.onToolError(onError);
    const failure = new Error('DLL disconnected');
    dispatch.mockRejectedValueOnce(failure);

    await expect(client.callTool('set-strategist', { PlayerID: 0, Active: true }, {
      retry: false,
      emitToolError: false,
    })).rejects.toBe(failure);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it('should preserve the default reconnect wait before retrying', async () => {
    vi.useFakeTimers();
    const { client, dispatch, disconnect, reconnect } = fixture();
    dispatch.mockImplementationOnce(async () => { disconnect(); throw new Error('Disconnected'); });
    const pending = client.callTool('get-players');
    await vi.advanceTimersByTimeAsync(200);
    expect(dispatch).toHaveBeenCalledOnce();
    reconnect();
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('should never send a cancelled game action again after the transport drops (cancelled before the failure: %s)', async (early) => {
    vi.useFakeTimers();
    const { client, dispatch, disconnect, reconnect } = fixture();
    const run = new AbortController();
    const failure = new Error('Transport disconnected');
    dispatch.mockImplementationOnce(async () => {
      disconnect();
      // The session cancels the seat's run as soon as the transport reports the loss.
      if (early) run.abort(new Error('connection lost'));
      throw failure;
    });
    const pending = client.callTool('set-research', { PlayerID: 1, Technology: 'TECH_WRITING' }, { signal: run.signal });
    const settled = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(200);
    if (!early) run.abort(new Error('connection lost'));
    reconnect();
    await vi.advanceTimersByTimeAsync(200);
    await settled;
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0][2]).toMatchObject({ signal: run.signal });
  });

  it('should reject an already disconnected nonretrying call without dispatching to the SDK', async () => {
    const { client, dispatch, disconnect } = fixture();
    disconnect();
    await expect(client.callTool('call-lua-function', {}, { retry: false })).rejects.toThrow('Not connected');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
