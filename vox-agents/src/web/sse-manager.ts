/**
 * Server-Sent Events Manager for broadcasting real-time updates
 */

import type { Response } from 'express';
import type { Logger } from 'winston';
import { createLogger } from '../utils/logger.js';

/** Log context the logger's streaming transport leaves off the SSE stream. */
export const sseLogContext = 'SSE';

// Created on first use: the logger module imports this one, so it may not be ready at load time.
let logger: Logger | undefined;

export class SSEManager {
  private clients: Set<Response> = new Set();

  /**
   * Add a new SSE client connection
   */
  addClient(res: Response): void {
    // Set SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Disable proxy buffering

    // Send initial connection message
    res.write('event: heartbeat\n\n');

    this.clients.add(res);

    // Remove client on disconnect
    res.on('close', () => {
      this.clients.delete(res);
    });
  }

  /**
   * Broadcast an event to all connected clients
   */
  broadcast(event: string, data: unknown): void {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

    // Send to all connected clients
    for (const client of this.clients) {
      try {
        client.write(message);
      } catch (error) {
        // Client disconnected, will be removed on its close event. The streaming transport skips
        // this context, so the warning cannot re-enter this broadcast.
        (logger ??= createLogger(sseLogContext, 'webui')).warn('Failed to send to client', error);
      }
    }
  }

  /**
   * Send a heartbeat to keep connections alive
   */
  sendHeartbeat(): void {
    const heartbeat = 'event: heartbeat\n\n';
    for (const client of this.clients) {
      try {
        client.write(heartbeat);
      } catch {
        // Client disconnected
      }
    }
  }

  /**
   * Get the number of connected clients
   */
  getClientCount(): number {
    return this.clients.size;
  }

  /**
   * Close all SSE client connections. Used during server shutdown.
   */
  closeAll(): void {
    for (const client of this.clients) {
      try {
        client.end();
      } catch {
        // Client already disconnected
      }
    }
    this.clients.clear();
  }

  /**
   * Start periodic heartbeat
   */
  startHeartbeat(intervalMs: number = 5000): NodeJS.Timeout {
    return setInterval(() => {
      this.sendHeartbeat();
    }, intervalMs);
  }
}

// Singleton instance
export const sseManager = new SSEManager();