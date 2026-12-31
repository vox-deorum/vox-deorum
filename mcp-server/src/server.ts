/**
 * Main MCP server implementation with registration system
 * Singleton instance that manages tools with self-registration
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createLogger } from './utils/logger.js';
import { lazySingleton } from './utils/lazy-singleton.js';
import { config } from './utils/config.js';
import { registerToolOnServer } from './utils/mcp.js';
import { ToolBase } from './tools/base.js';
import { BridgeManager } from './bridge/manager.js';
import { DatabaseManager } from './database/manager.js';
import { KnowledgeManager } from './knowledge/manager.js';
import { setTimeout } from 'node:timers/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const logger = createLogger('Server');

/**
 * Always-on server-side keepalive interval. Kept comfortably under the MCP
 * client's 600-second undici body timeout so the SSE channel survives an
 * unbounded human pause in human-control mode.
 */
const HEARTBEAT_INTERVAL_MS = 90_000;

/**
 * MCP Server manager that handles tool registration
 */
export class MCPServer {
  private static instance: MCPServer;
  private servers: Map<string, McpServer> = new Map();
  /** The game each listening client was last told about through GameSwitched, if any. */
  private announcedGames = new WeakMap<McpServer, string | undefined>();
  private initialized = false;
  private tools = new Map<string, ToolBase>();
  private bridgeManager: BridgeManager;
  private databaseManager: DatabaseManager;
  private knowledgeManager: KnowledgeManager;
  private heartbeatTimer?: ReturnType<typeof setInterval>;

  /**
   * Private constructor for MCPServer
   */
  private constructor() {
    // Initialize BridgeManager
    this.bridgeManager = new BridgeManager(config.bridge?.url);
    
    // Initialize DatabaseManager
    this.databaseManager = new DatabaseManager();
    
    // Initialize KnowledgeManager
    this.knowledgeManager = new KnowledgeManager();
  }

  /**
   * Get singleton instance of MCP server
   */
  public static getInstance(): MCPServer {
    if (!MCPServer.instance) {
      MCPServer.instance = new MCPServer();
    }
    return MCPServer.instance;
  }

  /**
   * Get all underlying McpServer instances
   */
  public getServers(): Map<string, McpServer> {
    return this.servers;
  }
  
  /**
   * Create a new McpServer instance with a unique ID
   */
  public createServer(id: string): McpServer {
    if (this.servers.has(id)) {
      logger.warn(`Server ${id} already exists, returning existing instance`);
      return this.servers.get(id)!;
    }
    
    const server = new McpServer({
      name: config.server.name,
      version: config.server.version,
    }, {
      capabilities: {
        
      }
    });
    
    // Register all existing tools with the new server
    this.tools.forEach(tool => {
      registerToolOnServer(server, tool);
    });
    
    this.servers.set(id, server);
    logger.info(`Created new McpServer instance: ${id}`);
    return server;
  }
  
  /**
   * Remove a McpServer instance
   */
  public removeServer(id: string): void {
    if (this.servers.delete(id)) {
      logger.info(`Removed McpServer instance: ${id}`);
    }
  }
  
  /**
   * Register a tool with all servers
   */
  public registerTool(tool: ToolBase) {
    if (this.tools.has(tool.name)) {
      logger.warn(`Tool ${tool.name} already registered, replacing`);
    }

    // Register tool with all existing McpServers
    this.servers.forEach(server => {
      registerToolOnServer(server, tool);
    });

    this.tools.set(tool.name, tool);
    logger.info(`Registered tool: ${tool.name}`);
  }

  /**
   * Get a registered tool by name
   */
  public getTool(name: string): ToolBase | undefined {
    return this.tools.get(name);
  }

  /**
   * Get all registered tools
   */
  public getAllTools(): ToolBase[] {
    return Array.from(this.tools.values());
  }

  /**
   * Get the BridgeManager instance
   */
  public getBridgeManager(): BridgeManager {
    return this.bridgeManager;
  }

  /**
   * Get the DatabaseManager instance
   */
  public getDatabaseManager(): DatabaseManager {
    return this.databaseManager;
  }

  /**
   * Get the KnowledgeManager instance
   */
  public getKnowledgeManager(): KnowledgeManager {
    return this.knowledgeManager;
  }

  private eventsForNotification = [
    "GameSwitched", "PlayerDoneTurn", "PlayerVictory",
    "DLLConnected", "DLLDisconnected", "PlayerLeftGame",
    "PlayerPanelSwitch", "AnimationStarted",
    "HumanDecision",
    "DiplomacyPanelOpened", "DiplomacyChatMessage", "DiplomacyDealAction", "DiplomacyTranscriptRequest",
    "NewspaperRequest",
  ];
  /**
   * Send a notification to all clients through MCP notification protocol.
   */
  public sendNotification(event: string, playerID: number, turn: number, latestID: number, data: Record<string, any> = {}) {
    if (this.eventsForNotification.indexOf(event) !== -1) {
      logger.info(`Sending server-side notification to ${this.servers.size} MCP clients about ${event} (Player ${playerID}) at turn ${turn}.`)
      // Send notification to all connected servers
      this.servers.forEach((server) => {
        this.sendNotificationTo(server, event, playerID, turn, latestID, data);
      });
    }
  }
  /**
   * Send a notification to a client through MCP notification protocol.
   */
  public sendNotificationTo(server: McpServer, event: string, playerID: number, turn: number, latestID: number, data: Record<string, any> = {}) {
    if (event === "GameSwitched" && this.announcedGames.has(server)) this.announcedGames.set(server, data.gameID);
    const rawServer = server.server;

    // Use the MCP notification protocol instead of elicitInput
    // We send a custom notification with our game event data
    rawServer.notification({
      method: "vox-deorum/game-event",
      params: {
        event: event,
        playerID: playerID,
        turn: turn,
        latestID: latestID,
        data: data
      }
    }).catch((_error: unknown) => { })
  }

  /**
   * Send GameSwitched to each listening client that has not been told about this game, such as one
   * that connected while no game was loaded. Like DLLConnected, it names no event ID.
   */
  public announceGame(turn: number, data: { gameID: string } & Record<string, any>): void {
    this.servers.forEach((server, id) => {
      if (!this.announcedGames.has(server) || this.announcedGames.get(server) === data.gameID) return;
      logger.info(`Sending GameSwitched for game ${data.gameID} at turn ${turn} to MCP client ${id}, which has not been told about it.`);
      this.sendNotificationTo(server, "GameSwitched", -1, turn, -1, data);
    });
  }

  /**
   * Note that a client can receive notices from now on, and soon tell it about the game already
   * loaded. The HTTP transport drops notices sent before the client opens its event stream, so
   * those do not count as told. A client that reopens its stream may have missed notices, so it is
   * told again.
   */
  public clientListening(serverId: string): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    this.announcedGames.set(server, undefined);
    void setTimeout(1000).then(() => this.knowledgeManager.announceGame());
  }

  /**
   * One-off heartbeat ping. Distinct method from `vox-deorum/game-event` so
   * clients don't need to filter it — the MCP SDK silently drops notifications
   * without a registered handler. Used to reset undici's bodyTimeout on the
   * SSE channel before a long synchronous block (e.g. the victory archive
   * flow).
   */
  public sendHeartbeat(): void {
    logger.info(`Broadcasting heartbeat to ${this.servers.size} MCP clients.`);
    this.servers.forEach((server) => {
      server.server.notification({
        method: "vox-deorum/heartbeat",
        params: { ts: Date.now() }
      }).catch((_error: unknown) => { });
    });
  }

  /**
   * Initialize the server (can be extended in the future)
   */
  public async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    logger.info('Initializing MCP server');
    
    // Initialize databases
    await this.databaseManager.initialize();
    await this.knowledgeManager.initialize();
    
    // Check Bridge Service health with a bounded retry while the bridge starts.
    let health;
    try {
      for (let attempt = 1; attempt <= 20; attempt++) {
        try {
          health = await this.bridgeManager.checkHealth();
          break;
        } catch (error) {
          if (attempt === 20) {
            throw error;
          }

          logger.warn(`Bridge Service health check failed (attempt ${attempt}/20), retrying in 3 seconds`);
          await setTimeout(3_000);
        }
      }
    } catch (error: unknown) {
      throw new Error('Failed to connect to Bridge Service: ' + (error instanceof Error ? error.message : "unknown error"), { cause: error });
    }

    logger.info('Bridge Service health:', health);

    // Connect to event stream (tries event pipe first if enabled, falls back to SSE)
    if (config.bridgeService.eventPipe?.enabled) {
      this.bridgeManager.connectEventPipe();
    } else {
      this.bridgeManager.connectSSE();
    }
    
    // Tool registration is performed by the transport bootstrap (stdio.ts / http.ts) via
    // registerDefaultTools(), not here: server.ts deliberately does not import the concrete
    // tool graph. That graph's ActionTool/LuaFunctionTool subclasses import server.js,
    // closing an import cycle; a static `import { getTools }` here made module evaluation
    // order-sensitive (a tool's `extends ActionTool` could run while the base was still
    // undefined). Keeping the catalog out of server.ts's import graph breaks that edge.

    // Start the always-on keepalive heartbeat. Without it, a long human pause
    // (human-control mode) could let the MCP client's 600s body timeout lapse
    // and drop the SSE channel. unref() so it never holds the process open.
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();

    this.initialized = true;
  }

  /**
   * Connect a specific server to a transport
   */
  public async connect(serverId: string, transport: StreamableHTTPServerTransport | StdioServerTransport): Promise<void> {
    const server = this.servers.get(serverId);
    if (!server) {
      throw new Error(`Server ${serverId} not found`);
    }
    await server.connect(transport);

    // Finish connecting once any game check in progress ends, so the client's first calls see its result
    await this.knowledgeManager.isGameVerified();
  }

  /**
   * Shutdown the server
   */
  public async close(): Promise<void> {
    logger.info('Shutting down MCP server');

    // Stop the keepalive heartbeat
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }

    // Shutdown databases
    await this.knowledgeManager.shutdown();
    await this.databaseManager.close();
    
    // Shutdown BridgeManager
    await this.bridgeManager.shutdown();
    
    this.initialized = false;
  }
}

// Resolve all three managers on first access so the server, managers and Lua functions
// finish their circular imports before MCPServer constructs its collaborators.
/** Shared bridge manager. */
export const bridgeManager = lazySingleton(() => MCPServer.getInstance().getBridgeManager());

/**
 * Export singleton database manager for easy access
 */
export const gameDatabase = lazySingleton(() => MCPServer.getInstance().getDatabaseManager());

/**
 * Export singleton knowledge manager for easy access
 */
export const knowledgeManager = lazySingleton(() => MCPServer.getInstance().getKnowledgeManager());
