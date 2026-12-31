/**
 * SSE event stream test - Covers the connected welcome, fan-out, batching,
 * keep-alives and client accounting of GET /events.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventSource } from 'eventsource';
import { Agent, fetch as undiciFetch } from 'undici';
import request from 'supertest';
import { app } from '../../../src/index.js';
import { dllConnector } from '../../../src/services/dll-connector.js';
import { pauseManager } from '../../../src/services/pause-manager.js';
import config from '../../../src/utils/config.js';
import { globalMockDLL } from '../../setup.js';
import { recordLogs, TestServer } from '../../test-utils/helpers.js';
import { TEST_TIMEOUTS } from '../../test-utils/constants.js';

const DELIMITER = '!@#$%^!';

// A closed EventSource leaves the request body open until undici's default
// keep-alive timeout expires, which holds the test listener open for 4s.
const sseAgent = new Agent({ keepAliveTimeout: 1 });
const sseFetch = ((input: string | URL, init: RequestInit) =>
  undiciFetch(input, { ...init, dispatcher: sseAgent } as any)) as typeof globalThis.fetch;

/** Wait for one named SSE event and return its parsed payload. */
function waitForSSEEvent(
  source: EventSource,
  eventType: string,
  timeout: number = TEST_TIMEOUTS.SHORT
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      source.removeEventListener(eventType, handler);
      reject(new Error(`Timeout waiting for SSE event: ${eventType}`));
    }, timeout);

    const handler = (event: MessageEvent) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(event.data));
      } catch {
        reject(new Error(`SSE event ${eventType} did not contain JSON`));
      }
    };

    source.addEventListener(eventType, handler, { once: true });
  });
}

/** Attach a collector for the next `count` message events, preserving order. */
function collectMessages(
  source: EventSource,
  count: number,
  timeout: number = TEST_TIMEOUTS.SHORT
): Promise<any[]> {
  return collectRawMessages(source, count, timeout).then(messages => messages.map(data => JSON.parse(data)));
}

/** Attach a collector for the data text of the next `count` message events, in order. */
function collectRawMessages(
  source: EventSource,
  count: number,
  timeout: number = TEST_TIMEOUTS.SHORT
): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const messages: string[] = [];
    const timer = setTimeout(() => {
      source.removeEventListener('message', handler);
      reject(new Error(`Timeout waiting for ${count} SSE messages, got ${messages.length}`));
    }, timeout);

    const handler = (event: MessageEvent) => {
      messages.push(event.data);
      if (messages.length === count) {
        clearTimeout(timer);
        source.removeEventListener('message', handler);
        resolve(messages);
      }
    };

    source.addEventListener('message', handler);
  });
}

/** Open an SSE client against the running test listener. */
function createSSEClient(baseUrl: string): EventSource {
  return new EventSource(`${baseUrl}/events`, { fetch: sseFetch });
}

/** Read the public stats endpoint's connected client count. */
async function fetchActiveClients(baseUrl: string): Promise<number> {
  const response = await request(baseUrl).get('/stats').expect(200);
  return response.body.result.sse.activeClients;
}

/** Wait until the public stats endpoint reports the expected client count. */
async function waitForActiveClients(baseUrl: string, expected: number): Promise<void> {
  await vi.waitFor(async () => {
    expect(await fetchActiveClients(baseUrl)).toBe(expected);
  }, { timeout: TEST_TIMEOUTS.SHORT, interval: 20 });
}

/** Send game events to the bridge over the mock DLL pipe. */
function sendGameEvents(events: Array<{ id: string; event: string; payload?: unknown }>): void {
  if (!globalMockDLL) throw new Error('The mock DLL server is not running');
  const frames = events.map(event => JSON.stringify({ type: 'game_event', ...event }) + DELIMITER);
  globalMockDLL.sendRawData(frames.join(''));
}

/** Resolve once the bridge has received `count` game events from the DLL. */
function waitForDllGameEvents(count: number, timeout: number = TEST_TIMEOUTS.SHORT): Promise<void> {
  return new Promise((resolve, reject) => {
    let remaining = count;
    const timer = setTimeout(() => {
      dllConnector.off('game_event', handler);
      reject(new Error(`Timeout waiting for ${count} DLL game events, got ${count - remaining}`));
    }, timeout);

    const handler = () => {
      remaining -= 1;
      if (remaining === 0) {
        clearTimeout(timer);
        dllConnector.off('game_event', handler);
        resolve();
      }
    };
    dllConnector.on('game_event', handler);
  });
}

describe('SSE Service', () => {
  const testServer = new TestServer();
  const clients: EventSource[] = [];
  let baseUrl: string;

  /** Open and track a client so every test leaves no connection behind. */
  function openClient(): EventSource {
    const client = createSSEClient(baseUrl);
    clients.push(client);
    return client;
  }

  beforeAll(async () => {
    baseUrl = await testServer.start(app, config.rest.port, config.rest.host);
  });

  afterEach(() => {
    clients.forEach(client => client.close());
    clients.length = 0;
  });

  afterAll(async () => {
    await sseAgent.close();
    await testServer.stop();
  });

  it('should stream a welcome and ordered game events to two clients', async () => {
    const first = openClient();
    const firstWelcome = await waitForSSEEvent(first, 'connected');
    expect(firstWelcome.clientId).toEqual(expect.any(String));
    expect(firstWelcome.timestamp).toEqual(expect.any(String));

    const second = openClient();
    const secondWelcome = await waitForSSEEvent(second, 'connected');
    expect(secondWelcome.clientId).not.toBe(firstWelcome.clientId);

    await waitForActiveClients(baseUrl, 2);

    const pausedBefore = pauseManager.isGamePaused();
    const firstMessages = collectMessages(first, 2);
    const secondMessages = collectMessages(second, 2);
    sendGameEvents([
      { id: 'evt-1', event: 'PlayerDoTurn', payload: { playerId: 0, turn: 7 } },
      { id: 'evt-2', event: 'CityFounded', payload: { cityName: 'Rome' } },
    ]);

    for (const received of await Promise.all([firstMessages, secondMessages])) {
      expect(received.map(message => message.id)).toEqual(['evt-1', 'evt-2']);
      expect(received.map(message => message.type)).toEqual(['PlayerDoTurn', 'CityFounded']);
      expect(received[0].payload).toEqual({ playerId: 0, turn: 7 });
      expect(received[1].payload).toEqual({ cityName: 'Rome' });
    }
    expect(pauseManager.isGamePaused()).toBe(pausedBefore);

    first.close();
    await waitForActiveClients(baseUrl, 1);
  });

  it('should ping an idle client on the keep-alive interval', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const client = openClient();
      await waitForSSEEvent(client, 'connected');

      const firstPing = waitForSSEEvent(client, 'ping');
      vi.advanceTimersByTime(5000);
      expect(await firstPing).toHaveProperty('timestamp');

      const secondPing = waitForSSEEvent(client, 'ping');
      vi.advanceTimersByTime(5000);
      expect(await secondPing).toHaveProperty('timestamp');
    } finally {
      clients.forEach(client => client.close());
      vi.useRealTimers();
    }
  });

  it('relays captures with the original events and preserves optional field absence', async () => {
    const client = openClient();
    await waitForSSEEvent(client, 'connected');
    const marker = 'snapshot-marker-3e9b';
    const events = [
      { id: 81000001, event: 'PlayerDoTurn', payload: { PlayerID: 0 } },
      { event: 'ProbeBroadcast', payload: { [DELIMITER + '\x01']: (DELIMITER + '@#$%^! café🌐\x02').repeat(10000) } },
      { id: 81000002, event: 'PlayerDoneTurn', payload: { PlayerID: 63 }, visibility: [0],
        extraPayload: { name: 'Rome' },
        snapshot: { Turn: 81, Marker: marker, [DELIMITER]: 'café🌐'.repeat(400000) } },
      { id: 82000001, event: 'PlayerDoneTurn', payload: { PlayerID: 63 },
        snapshotError: { code: 'CAPTURE_FAILED', message: 'Example ' + DELIMITER } },
      { id: 82000002, event: 'PlayerDoTurn', payload: { PlayerID: 0 } },
    ];
    const logs = recordLogs();
    try {
      const received = collectRawMessages(client, events.length, 15000);
      globalMockDLL!.sendRawData(events.map(event =>
        JSON.stringify({ type: 'game_event', ...event }).replace(/!(?=@#\$%\^!)/g, '\\u0021') + DELIMITER
      ).join(''));
      const raw = await received;
      expect(raw.map(data => JSON.parse(data))).toEqual(events.map(({ event, ...data }) => ({ ...data, type: event })));
      // Ordinary events keep the exact data text the relay sent before captures existed.
      expect(raw[0]).toBe('{"id":81000001,"type":"PlayerDoTurn","payload":{"PlayerID":0}}');
      expect(raw[4]).toBe('{"id":82000002,"type":"PlayerDoTurn","payload":{"PlayerID":0}}');
      // The DLL reader and SSE relay log the snapshot's size, never its contents.
      const text = logs.lines.join('\n');
      expect(text).not.toContain(marker);
      expect(text).toMatch(/Received DLL frame \(\d{7,} bytes\)/);
      expect(text).toMatch(/Flushed 1 events \(\d{7,} bytes\)/);
    } finally {
      logs.restore();
    }
  }, 20000);

  it('flushes earlier events and a newspaper request in order without waiting for the batch timer', async () => {
    const client = openClient();
    await waitForSSEEvent(client, 'connected');
    const messages = collectMessages(client, 2);
    const received = waitForDllGameEvents(2);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      sendGameEvents([
        { id: 'earlier', event: 'PlayerDoTurn', payload: { PlayerID: 0 } },
        { id: 'archive', event: 'NewspaperRequest', payload: { Kind: 'list' } },
      ]);
      await received;
    } finally {
      vi.useRealTimers();
    }
    expect((await messages).map(message => message.id)).toEqual(['earlier', 'archive']);
  });

  it('should flush at the size limit and on a DLL status change', async () => {
    const client = openClient();
    await waitForSSEEvent(client, 'connected');

    const bulk = Array.from({ length: 100 }, (_, index) => ({
      id: `bulk-${index}`,
      event: 'PlayerDoTurn',
      payload: { index },
    }));
    const bulkMessages = collectMessages(client, bulk.length);
    const bulkReceived = waitForDllGameEvents(bulk.length);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      sendGameEvents(bulk);
      await bulkReceived;
    } finally {
      vi.useRealTimers();
    }
    expect((await bulkMessages).map(message => message.id)).toEqual(bulk.map(message => message.id));

    const queuedEvents = waitForDllGameEvents(3);
    const flushedMessages = collectMessages(client, 4);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      sendGameEvents([
        { id: 'queued-1', event: 'PlayerDoTurn', payload: { turn: 1 } },
        { id: 'queued-2', event: 'PlayerDoTurn', payload: { turn: 2 } },
        { id: 'queued-3', event: 'PlayerDoTurn', payload: { turn: 3 } },
      ]);
      await queuedEvents;
      dllConnector.emit('connected');
    } finally {
      vi.useRealTimers();
    }

    const received = await flushedMessages;
    expect(received.slice(0, 3).map(message => message.id)).toEqual(['queued-1', 'queued-2', 'queued-3']);
    expect(received[3].type).toBe('dll_status');
    expect(received[3].payload).toEqual({ connected: true });
  });
});
