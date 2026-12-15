import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import {
  activeSessions,
  chatSessions,
  databases,
  fetchChatData,
  fetchTelemetryData,
  refreshChatDataAfterDelete
} from '@/stores/telemetry';
import { logger } from '@/utils/logger';
import type { EnvoyThread, ListChatsResponse, TelemetryDatabasesResponse, TelemetryMetadata, TelemetrySession } from '@/utils/types';
import { deferred } from '../../helpers/async.js';

/** Build a minimal chat thread fixture. */
function createThread(id: string): EnvoyThread {
  return {
    id,
    agent: 1,
    gameID: 'game-1',
    player1ID: 0,
    player2ID: 1,
    contextType: 'live',
    contextId: 'game-1-player-1',
    messages: []
  };
}

afterEach(() => {
  chatSessions.value = [];
  activeSessions.value = [];
  databases.value = [];
});

describe('telemetry refresh', () => {
  it('sorts databases newest first and keeps both lists when a later refresh fails', async () => {
    const older = { filename: 'older.db', lastModified: '2026-01-01T00:00:00Z' } as unknown as TelemetryMetadata;
    const newer = { filename: 'newer.db', lastModified: '2026-02-01T00:00:00Z' } as unknown as TelemetryMetadata;
    const session = { id: 'live' } as unknown as TelemetrySession;
    const retry = deferred<TelemetryDatabasesResponse>();
    vi.spyOn(api, 'getTelemetryDatabases')
      .mockResolvedValueOnce({ databases: [older, newer] })
      .mockReturnValueOnce(retry.promise);
    vi.spyOn(api, 'getTelemetrySessions')
      .mockResolvedValueOnce({ sessions: [session] })
      .mockRejectedValueOnce(new Error('sessions unavailable'));
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await fetchTelemetryData();
    expect(databases.value.map(database => database.filename)).toEqual(['newer.db', 'older.db']);
    expect(activeSessions.value).toEqual([session]);

    let settled = false;
    const refresh = fetchTelemetryData().then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    retry.reject(new Error('databases unavailable'));
    await expect(refresh).resolves.toBeUndefined();
    expect(databases.value.map(database => database.filename)).toEqual(['newer.db', 'older.db']);
    expect(activeSessions.value).toEqual([session]);
  });
});

describe('chat refresh', () => {
  it('ignores a pre-delete response and fetches a new list', async () => {
    const staleResponse = deferred<ListChatsResponse>();
    const freshResponse = deferred<ListChatsResponse>();
    const deleted = createThread('deleted');
    const retained = createThread('retained');
    const request = vi.spyOn(api, 'getAgentChats')
      .mockReturnValueOnce(staleResponse.promise)
      .mockReturnValueOnce(freshResponse.promise);
    chatSessions.value = [deleted, retained];

    const earlierRead = fetchChatData();
    const refresh = refreshChatDataAfterDelete(deleted.id);

    expect(chatSessions.value).toEqual([retained]);
    expect(request).toHaveBeenCalledTimes(1);

    staleResponse.resolve({ chats: [deleted, retained] });
    await earlierRead;
    await Promise.resolve();

    expect(chatSessions.value).toEqual([retained]);
    expect(request).toHaveBeenCalledTimes(2);

    freshResponse.resolve({ chats: [retained] });
    await refresh;

    expect(chatSessions.value).toEqual([retained]);
  });
});
