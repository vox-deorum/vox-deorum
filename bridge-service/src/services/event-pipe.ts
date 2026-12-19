/**
 * Event pipe service for broadcasting game events through named pipes using node-ipc
 */

import ipc from 'node-ipc';
import { createLogger } from '../utils/logger.js';
import { config } from '../utils/config.js';
import { GameEvent } from '../types/event.js';

const logger = createLogger('EventPipe');

/**
 * EventPipe service for broadcasting events through a named pipe using node-ipc
 */
export class EventPipe {
  private isServing: boolean = false;
  private connectedClientsCount: number = 0;

  constructor() {
    // Configure IPC settings for the event pipe server
    ipc.config.id = config.eventpipe.name;
    ipc.config.silent = true; // We'll handle our own logging
    ipc.config.rawBuffer = true; // Use raw buffer like dll-connector
    ipc.config.encoding = 'utf8';
  }

  /**
   * Start the event pipe server
   */
  async start(): Promise<void> {
    if (!config.eventpipe.enabled) {
      logger.info('Event pipe is disabled in configuration');
      return;
    }

    if (this.isServing) {
      logger.warn('Event pipe server already running');
      return;
    }

    return new Promise((resolve, reject) => {
      ipc.serve(() => {
        logger.info(`Event pipe server listening on: ${config.eventpipe.name}`);
        this.isServing = true;

        // Handle new client connections
        ipc.server.on('connect', (socket) => {
          this.connectedClientsCount++;
          logger.info(`Event pipe client connected (total: ${this.connectedClientsCount})`);

          // Send welcome message to only the connecting client, using raw buffer format
          const welcomeMessage = JSON.stringify({
            type: 'connected',
            timestamp: new Date().toISOString(),
            message: 'Connected to event pipe'
          });
          ipc.server.emit(socket, welcomeMessage + '!@#$%^!');
        });

        // Handle client disconnections; node-ipc's server reports them as 'socket.disconnected'
        ipc.server.on('socket.disconnected', () => {
          if (this.connectedClientsCount > 0)
            this.connectedClientsCount--;
          logger.info(`Event pipe client disconnected (remaining: ${this.connectedClientsCount})`);
        });

        resolve();
      });

      ipc.server.on('error', (error: Error) => {
        logger.error('Event pipe server error:', error);
        reject(error);
      });

      ipc.server.start();
    });
  }

  /**
   * Broadcast a batch of events to all connected clients
   */
  broadcastBatch(events: GameEvent[]): void {
    if (!config.eventpipe.enabled || !this.isServing || events.length === 0) {
      return;
    }

    try {
      // Send as a batch using the delimiter format (same as dll-connector)
      const batchData = events.map(event => {
        const json = JSON.stringify(event);
        // Replace the leading bang, including when delimiter occurrences overlap.
        return event.snapshot !== undefined || event.snapshotError !== undefined
          ? json.replace(/!(?=@#\$%\^!)/g, '\\u0021')
          : json;
      }).join('!@#$%^!');
      ipc.server.broadcast(batchData + '!@#$%^!');

      if (this.connectedClientsCount > 0)
        logger.debug(`Broadcast batch of ${events.length} events (${Buffer.byteLength(batchData)} bytes) to ${this.connectedClientsCount} clients`);
    } catch (error) {
      logger.error('Error broadcasting event batch:', error);
    }
  }

  /**
   * Stop the event pipe server
   */
  async stop(): Promise<void> {
    if (!this.isServing) {
      return;
    }

    logger.info('Shutting down event pipe server');

    // Send goodbye message to all clients
    try {
      const goodbyeMessage = JSON.stringify({
        type: 'disconnecting',
        timestamp: new Date().toISOString(),
        message: 'Server shutting down'
      });
      ipc.server.broadcast(goodbyeMessage + '!@#$%^!');
    } catch (error) {
      logger.error('Error sending disconnect message:', error);
    }

    // Stop the IPC server
    ipc.server.stop();
    this.isServing = false;
    this.connectedClientsCount = 0;

    logger.info('Event pipe server stopped');
  }

  /**
   * Get statistics about the event pipe
   */
  getStats(): { enabled: boolean; clients: number; pipeName: string } {
    return {
      enabled: config.eventpipe.enabled,
      clients: this.connectedClientsCount,
      pipeName: config.eventpipe.name
    };
  }
}

// Export singleton instance
export const eventPipe = new EventPipe();
