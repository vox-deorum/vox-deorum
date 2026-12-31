/**
 * HTTP transport entry point for MCP server
 * Express server with SSE support and CORS for web-based clients
 */

import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { MCPServer } from './server.js';
import { registerDefaultTools } from './tools/index.js';
import { createLogger } from './utils/logger.js';
import { config } from './utils/config.js';
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js"
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';

const logger = createLogger('HTTP');
const owned = process.env.VD_OWNED_SERVICE === '1' && !!process.send;
const shutdownUrlFile = process.env.MCP_SHUTDOWN_URL_FILE;

function getShutdownHost(host: string): string {
  if (host === '0.0.0.0' || host === '::' || host === '::1' || host === 'localhost') {
    return '127.0.0.1';
  }

  return host;
}

async function writeShutdownUrlFile(host: string, port: number): Promise<void> {
  if (!shutdownUrlFile) return;

  const shutdownUrl = `http://${getShutdownHost(host)}:${port}/shutdown`;
  await fs.writeFile(shutdownUrlFile, `${shutdownUrl}\n`, 'utf8');
  logger.info(`Wrote shutdown URL to ${shutdownUrlFile}`);
}

/**
 * Start the MCP server with HTTP transport
 */
export async function startHttpServer(setupSignalHandlers = true): Promise<() => Promise<void>> {
  const mcpServer = MCPServer.getInstance();
  const app = express();
  const httpServer = createServer(app);
  let ready = false;
  let shuttingDown = false;

  // Disable nagles
  app.use(function(req, _res, next) {
    req.socket.setNoDelay(true);
    next();
  });

  // Configure CORS
  app.use(cors({
    origin: config.transport.cors?.origin || '*',
    methods: config.transport.cors?.methods || ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: config.transport.cors?.allowedHeaders || ['Content-Type', 'Authorization'],
    credentials: config.transport.cors?.credentials || true,
  }));
  // Newspaper checks send whole editorial checkpoints and issues, which pass Express's 100 KB default.
  app.use(express.json({ limit: '50mb' }));

  // Health check endpoint
  app.get('/health', (_req, res) => {
    res.json({
      status: ready ? 'healthy' : 'initializing',
      server: config.server.name,
      version: config.server.version,
      transport: 'http',
    });
  });

  // Set up graceful shutdown
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.info('Shutting down HTTP server gracefully');

    try {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          logger.info('HTTP server closed');
          resolve();
        });
        httpServer.closeAllConnections();
      });

      await mcpServer.close();

      if (process.env.NODE_ENV !== 'test') {
        process.exit(0);
      }
    } catch (error) {
      logger.error('Error during HTTP shutdown:', error);
      if (process.env.NODE_ENV !== 'test') {
        process.exit(1);
      }
      throw error;
    }
  };

  app.post('/shutdown', (_req, res) => {
    logger.info('Received HTTP shutdown request');
    res.status(202).json({ success: true, message: 'Shutdown initiated' });
    setImmediate(() => {
      void shutdown();
    });
  });

  // Map to store transports by session ID
  const transports: { [sessionId: string]: StreamableHTTPServerTransport } = {};

  // Reject MCP traffic until all managers and tools are initialized.
  app.use('/mcp', (_req, res, next) => {
    if (ready) {
      next();
      return;
    }

    res.set('Retry-After', '2').status(503).json({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'MCP server is initializing',
      },
      id: null,
    });
  });

  // Handle POST requests for client-to-server communication
  app.post('/mcp', async (req, res) => {
    // Check for existing session ID
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    let transport: StreamableHTTPServerTransport;

    if (sessionId && transports[sessionId]) {
      // Reuse existing transport
      transport = transports[sessionId];
    } else if (!sessionId && isInitializeRequest(req.body)) {
      // New initialization request
      const newSessionId = randomUUID();
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => newSessionId,
        onsessioninitialized: async (sessionId) => {
          // Store the transport keyed by sessionId
          transports[sessionId] = transport;

          // Create and connect server using sessionId
          mcpServer.createServer(sessionId);
          await mcpServer.connect(sessionId, transport);
        },
        onsessionclosed(sessionId) {
          // Tear down the server and transport for the closed session
          mcpServer.removeServer(sessionId);
          delete transports[sessionId];
        },
        // DNS rebinding protection is disabled by default for backwards compatibility. If you are running this server
        // locally, make sure to set:
        // enableDnsRebindingProtection: true,
        // allowedHosts: ['127.0.0.1'],
      });
    } else {
      // Invalid request
      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: `Bad Request: No valid session ID provided (${sessionId})`,
        },
        id: null,
      });
      return;
    }

    // Handle the request
    await transport.handleRequest(req, res, req.body);
  });

  // Reusable handler for GET and DELETE requests
  const handleSessionRequest = async (req: express.Request, res: express.Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId || !transports[sessionId]) {
      res.status(400).send('Invalid or missing session ID');
      return;
    }
    
    const transport = transports[sessionId];
    await transport.handleRequest(req, res);
  };

  // Handle GET requests for server-to-client notifications via SSE
  app.get('/mcp', async (req, res) => {
    // The transport opens the event stream at once, but the request lasts as long as the stream
    const handled = handleSessionRequest(req, res);
    mcpServer.clientListening(req.headers['mcp-session-id'] as string);
    await handled;
  });

  // Handle DELETE requests for session termination
  app.delete('/mcp', handleSessionRequest);
  
  // Error handling middleware
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.error('Express error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  if (setupSignalHandlers) {
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.on('SIGBREAK', shutdown);
  }

  // Start the server
  // ?? rather than ||, so a configured port of 0 (any free port) reaches listen().
  const port = config.transport.port ?? 3000;
  const host = config.transport.host || '127.0.0.1';

  httpServer.keepAliveTimeout = 3600000;

  try {
    await new Promise<void>((resolve, reject) => {
      let retried = false;
      const onError = (error: NodeJS.ErrnoException) => {
        if (owned && error.code === 'EADDRINUSE' && !retried && port) {
          retried = true;
          httpServer.once('error', onError);
          httpServer.listen(0, '127.0.0.1');
          return;
        }
        if (error.code === 'EADDRINUSE') {
          reject(new Error(`MCP HTTP server could not listen on ${host}:${port}: address is already in use. This is likely an orphaned mcp-server process.`, { cause: error }));
          return;
        }

        reject(error);
      };

      httpServer.once('error', onError);
      httpServer.listen(port, host, () => {
        httpServer.off('error', onError);
        const address = httpServer.address();
        const actualHost = typeof address === 'object' && address ? address.address : host;
        const actualPort = typeof address === 'object' && address ? address.port : port;

        logger.info(`MCP HTTP server listening on http://${actualHost}:${actualPort}`);
        logger.info(`Streamable HTTP endpoint: http://${actualHost}:${actualPort}/mcp`);
        logger.info(`Health check: http://${actualHost}:${actualPort}/health`);
        logger.info(`Shutdown endpoint: POST http://${actualHost}:${actualPort}/shutdown`);

        // Write the shutdown URL file only after the OS has assigned the actual port,
        // so a dynamic port (0) resolves to the real bound port rather than 0.
        void writeShutdownUrlFile(actualHost, actualPort).catch((error) => {
          logger.warn(`Failed to write shutdown URL file: ${String(error)}`);
        });
        resolve();
      });
    });

    await mcpServer.initialize();
    // Register the tool catalog (kept out of server.ts's import graph; see tools/index.ts)
    registerDefaultTools(mcpServer);
    ready = true;
    if (owned) {
      const address = httpServer.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP listener');
      process.once('disconnect', shutdown);
      process.on('message', (message: { bridgePort?: number | null }) => {
        if (message.bridgePort !== undefined) mcpServer.getBridgeManager().rebind(message.bridgePort);
      });
      process.send!({ ready: address.port });
    }

    return shutdown;
  } catch (error) {
    logger.error('Failed to start HTTP server:', error);
    httpServer.closeAllConnections();

    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }

    if (process.env.NODE_ENV !== 'test') {
      process.exit(1);
    }

    throw error;
  }
}
