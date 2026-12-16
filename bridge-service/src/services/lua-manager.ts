/**
 * Lua Manager Service
 *
 * @module bridge-service/services/lua-manager
 *
 * @description
 * Manages Lua function execution and registry. Handles single calls, batch operations,
 * and raw script execution. Maintains a local registry of available Lua functions
 * synchronized with the DLL.
 *
 * @example
 * ```typescript
 * import { luaManager } from './services/lua-manager.js';
 *
 * // Call a Lua function
 * const result = await luaManager.callFunction({
 *   function: 'Game.GetGameTurn',
 *   args: {}
 * });
 *
 * // Execute batch of calls
 * const results = await luaManager.callBatch([
 *   { function: 'Game.GetGameTurn', args: {} },
 *   { function: 'Game.GetCurrentEra', args: {} }
 * ]);
 * ```
 */

import { createLogger } from '../utils/logger.js';
import { dllConnector } from './dll-connector.js';
import { 
  LuaCallRequest, 
  LuaExecuteRequest, 
  LuaResponse, 
  LuaBatchRequest,
  LuaRegisterMessage,
  LuaCallMessage,
  LuaExecuteMessage,
  LuaTarget
} from '../types/lua.js';
import { ErrorCode, respondError } from '../types/api.js';

const logger = createLogger('LuaManager');

/**
 * Check that a script target is absent or a context the DLL accepts.
 *
 * @description
 * Absent means the DLL's gameplay default. An explicit null or any other value
 * is refused before a message leaves the bridge, so a request cannot be read as
 * absent and silently run on gameplay.
 */
function isValidLuaTarget(target: unknown): target is LuaTarget | undefined {
  return target === undefined || target === 'gameplay' || target === 'client';
}

/**
 * Lua Manager class for handling Lua operations
 *
 * @class LuaManager
 *
 * @description
 * Service class that manages all Lua-related operations including function calls,
 * batch execution, script execution, and function registry management.
 * Listens to DLL events for registry updates.
 */
export class LuaManager {
  private registeredFunctions = new Set<string>();

  constructor() {
    // Mirror the DLL's function registry, which the DLL owns
    dllConnector.on('lua_register', (message: LuaRegisterMessage) => {
      logger.info(`Registering Lua function: ${message.function}`);
      this.registeredFunctions.add(message.function);
    });

    dllConnector.on('lua_unregister', (message: { function: string }) => {
      logger.info(`Unregistering Lua function: ${message.function}`);
      this.registeredFunctions.delete(message.function);
    });

    dllConnector.on('lua_clear', () => {
      logger.info('Clearing all registered functions');
      this.registeredFunctions.clear();
    });
  }

  /**
   * Call a Lua function
   *
   * @template T - Type of the expected response data
   * @param request - Lua function call request
   * @returns Promise resolving to Lua response
   *
   * @example
   * ```typescript
   * const response = await luaManager.callFunction({
   *   function: 'Players[0]:GetCivilizationShortDescription',
   *   args: {}
   * });
   * ```
   */
  public async callFunction<T>(request: LuaCallRequest): Promise<LuaResponse<T>> {
    logger.debug(`Calling Lua function: ${request.function}`);
    const message: LuaCallMessage = {
      type: 'lua_call',
      function: request.function,
      args: request.args
    };
    const result = await dllConnector.send<T>(message);
    if (!result.success) {
      logger.warn(`Calling Lua function failed: ${result.error?.message ?? "unknown"}`);
    }
    return result;
  }

  /**
   * Execute a batch of Lua function calls
   *
   * @description
   * Executes multiple Lua function calls in a single batch operation.
   * This is more efficient than individual calls when you need to execute
   * multiple functions (reduces IPC overhead).
   *
   * @param requests - Array of Lua function call requests
   * @returns Promise resolving to array of Lua responses
   *
   * @example
   * ```typescript
   * const results = await luaManager.callBatch([
   *   { function: 'Game.GetGameTurn', args: {} },
   *   { function: 'Game.GetCurrentEra', args: {} },
   *   { function: 'Players[0]:GetGold', args: {} }
   * ]);
   * ```
   */
  public async callBatch(requests: LuaBatchRequest): Promise<LuaResponse[]> {
    logger.info(`Executing batch of ${requests.length} Lua calls`);

    // Prepare all messages for batch sending
    const messages: LuaCallMessage[] = requests.map(request => ({
      type: 'lua_call',
      function: request.function,
      args: request.args
    }));

    // Send all messages in a single batch
    const responses = await dllConnector.sendBatch<any>(messages);

    logger.info(`Executed batch of ${requests.length} Lua calls`);
    return responses;
  }

  /**
   * Execute raw Lua script
   */
  public async executeScript<T = any>(request: LuaExecuteRequest): Promise<LuaResponse<T>> {
    // Basic script validation
    if (!request.script || typeof request.script !== 'string') {
      return respondError(ErrorCode.INVALID_SCRIPT);
    }

    if (!isValidLuaTarget(request.target)) {
      return respondError(ErrorCode.INVALID_TARGET);
    }

    const message: LuaExecuteMessage = {
      type: 'lua_execute',
      script: request.script,
      ...(request.target !== undefined ? { target: request.target } : {})
    };

    return dllConnector.send<T>(message);
  }

  /**
   * Get list of available Lua functions
   */
  public getFunctions(): string[] {
    return Array.from(this.registeredFunctions);
  }

  /**
   * Get manager statistics
   */
  public getStats() {
    return {
      registeredFunctions: this.registeredFunctions.size
    };
  }
}

// Export singleton instance
export const luaManager = new LuaManager();