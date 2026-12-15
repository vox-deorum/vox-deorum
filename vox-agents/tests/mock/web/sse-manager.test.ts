/**
 * @module tests/mock/web/sse-manager
 *
 * Unit tests for {@link SSEManager}. The manager owns raw Express `Response` clients,
 * so we drive it with a hand-written stub that records header writes, frame writes,
 * `end()` calls, and the `close` listener it registers. No real Express/HTTP.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Response } from 'express';
import { SSEManager, sseLogContext, sseManager } from '../../../src/web/sse-manager.js';
import { logger as rootLogger } from '../../../src/utils/logger.js';

/** Minimal stand-in for the slice of Express `Response` the SSE manager touches. */
interface FakeResponse extends Response {
  headers: Record<string, string>;
  writes: string[];
  ended: boolean;
  closeHandlers: Array<() => void>;
  triggerClose(): void;
  failNextWrite(error?: Error): void;
}

function makeRes(): FakeResponse {
  const res = {
    headers: {} as Record<string, string>,
    writes: [] as string[],
    ended: false,
    closeHandlers: [] as Array<() => void>,
    _writeError: null as Error | null,
  } as unknown as FakeResponse & { _writeError: Error | null };

  res.setHeader = vi.fn((name: string, value: string) => {
    res.headers[name] = value;
    return res;
  }) as unknown as Response['setHeader'];

  res.write = vi.fn((chunk: string) => {
    if (res._writeError) {
      const err = res._writeError;
      res._writeError = null;
      throw err;
    }
    res.writes.push(chunk);
    return true;
  }) as unknown as Response['write'];

  res.end = vi.fn(() => {
    res.ended = true;
    return res;
  }) as unknown as Response['end'];

  res.on = vi.fn((event: string, handler: () => void) => {
    if (event === 'close') res.closeHandlers.push(handler);
    return res;
  }) as unknown as Response['on'];

  res.triggerClose = () => res.closeHandlers.forEach(h => h());
  res.failNextWrite = (error = new Error('client gone')) => {
    res._writeError = error;
  };

  return res;
}

describe('SSEManager', () => {
  let manager: SSEManager;

  beforeEach(() => {
    manager = new SSEManager();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('addClient', () => {
    it('sets SSE headers, sends an initial heartbeat, and tracks the client', () => {
      const res = makeRes();
      manager.addClient(res);

      expect(res.headers['Content-Type']).toBe('text/event-stream');
      expect(res.headers['Cache-Control']).toBe('no-cache');
      expect(res.headers['Connection']).toBe('keep-alive');
      expect(res.headers['X-Accel-Buffering']).toBe('no');

      expect(res.writes).toEqual(['event: heartbeat\n\n']);
      expect(manager.getClientCount()).toBe(1);
    });

    it('removes only the client whose connection closes', () => {
      const a = makeRes();
      const b = makeRes();
      manager.addClient(a);
      manager.addClient(b);
      a.writes.length = 0;
      b.writes.length = 0;
      expect(manager.getClientCount()).toBe(2);

      a.triggerClose();
      expect(manager.getClientCount()).toBe(1);
      manager.broadcast('span', { id: 1 });
      expect(b.writes).toEqual(['event: span\ndata: {"id":1}\n\n']);
      expect(a.writes).toEqual([]);

      b.triggerClose();
      expect(manager.getClientCount()).toBe(0);
    });
  });

  describe('broadcast', () => {
    it('writes an event/data frame with JSON-serialized data to every client', () => {
      const a = makeRes();
      const b = makeRes();
      manager.addClient(a);
      manager.addClient(b);
      a.writes.length = 0;
      b.writes.length = 0;

      manager.broadcast('span', { id: 7, name: 'x' });

      const frame = 'event: span\ndata: {"id":7,"name":"x"}\n\n';
      expect(a.writes).toEqual([frame]);
      expect(b.writes).toEqual([frame]);
    });

    it('logs a failed write without streaming the warning back to the failing client', async () => {
      const write = vi.spyOn(rootLogger, 'write');
      const broken = makeRes();
      sseManager.addClient(broken);
      // Every write fails, so a warning that re-entered broadcast would write to this client again.
      (broken.write as ReturnType<typeof vi.fn>).mockImplementation(() => { throw new Error('client gone'); });
      try {
        sseManager.broadcast('log', { line: 'hi' });
        // Let winston deliver the warning to its transports before checking for a re-entry.
        await new Promise((resolve) => setImmediate(resolve));

        expect(broken.write).toHaveBeenCalledTimes(2); // the initial heartbeat and this broadcast
        expect(sseManager.getClientCount()).toBe(1);
        expect(write.mock.calls[0][0]).toMatchObject({ level: 'warn', context: sseLogContext });
      } finally {
        broken.triggerClose();
      }
      expect(sseManager.getClientCount()).toBe(0);
    });
  });

  describe('delivery failures', () => {
    it.each<[string, (target: SSEManager) => void, string]>([
      ['broadcast', target => target.broadcast('log', { line: 'hi' }), 'event: log\ndata: {"line":"hi"}\n\n'],
      ['sendHeartbeat', target => target.sendHeartbeat(), 'event: heartbeat\n\n'],
    ])('should keep delivering to other clients when a %s write fails', (_label, deliver, frame) => {
      const ok = makeRes();
      const broken = makeRes();
      // The broken client comes first, so the healthy one is only reached if the loop continues.
      manager.addClient(broken);
      manager.addClient(ok);
      ok.writes.length = 0; // drop the initial connect heartbeat
      broken.failNextWrite();

      expect(() => deliver(manager)).not.toThrow();

      expect(ok.writes).toEqual([frame]);
      expect(manager.getClientCount()).toBe(2);

      broken.triggerClose();
      expect(manager.getClientCount()).toBe(1);
    });
  });

  describe('sendHeartbeat', () => {
    it('writes a heartbeat frame to all clients', () => {
      const a = makeRes();
      manager.addClient(a);
      a.writes.length = 0; // drop the initial connect heartbeat

      manager.sendHeartbeat();
      expect(a.writes).toEqual(['event: heartbeat\n\n']);
    });
  });

  describe('closeAll', () => {
    it('ends every client connection and clears the set', () => {
      const a = makeRes();
      const b = makeRes();
      manager.addClient(a);
      manager.addClient(b);

      manager.closeAll();

      expect(a.ended).toBe(true);
      expect(b.ended).toBe(true);
      expect(manager.getClientCount()).toBe(0);
    });

    it('clears clients even when end() throws', () => {
      const broken = makeRes();
      const healthy = makeRes();
      manager.addClient(broken);
      manager.addClient(healthy);
      (broken.end as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('already gone');
      });

      expect(() => manager.closeAll()).not.toThrow();
      expect(healthy.ended).toBe(true);
      expect(manager.getClientCount()).toBe(0);
    });
  });

  describe('startHeartbeat', () => {
    it('sends heartbeats on the configured interval with fake timers', () => {
      vi.useFakeTimers();
      try {
        const res = makeRes();
        manager.addClient(res);
        res.writes.length = 0;

        const interval = manager.startHeartbeat(5000);

        vi.advanceTimersByTime(5000);
        expect(res.writes).toEqual(['event: heartbeat\n\n']);

        vi.advanceTimersByTime(5000);
        expect(res.writes).toHaveLength(2);

        clearInterval(interval);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
