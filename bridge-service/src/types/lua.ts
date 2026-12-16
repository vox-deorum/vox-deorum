/**
 * Lua Operation Types
 *
 * @module bridge-service/types/lua
 *
 * @description
 * Type definitions for Lua function calls, script execution, and registry management.
 * These types are used for communication between the Bridge Service and the Community Patch DLL.
 */

import { APIResponse } from "./api.js";
import { IPCMessage } from "./event.js";

/**
 * Request to call a Lua function
 *
 * @interface LuaCallRequest
 *
 * @property function - Name of the Lua function to call
 * @property args - Arguments to pass to the function
 *
 * @example
 * ```typescript
 * const request: LuaCallRequest = {
 *   function: 'Game.GetGameTurn',
 *   args: {}
 * };
 * ```
 */
export interface LuaCallRequest {
  function: string;
  args: Record<string, unknown>;
}

/**
 * IPC message for Lua function call
 */
export interface LuaCallMessage extends IPCMessage {
  type: 'lua_call';
  function: string;
  args: Record<string, unknown>;
}

/**
 * Lua context that runs an executed script.
 *
 * @description
 * `gameplay` is the default when no target is sent. `client` runs the script in
 * the client context. The DLL rejects any other value with `INVALID_TARGET`.
 */
export type LuaTarget = 'gameplay' | 'client';

/**
 * Request to execute raw Lua script
 */
export interface LuaExecuteRequest {
  script: string;
  target?: LuaTarget;
}

/**
 * Batch request for multiple Lua function calls
 */
export type LuaBatchRequest = LuaCallRequest[];

/**
 * IPC message for Lua script execution
 */
export interface LuaExecuteMessage extends IPCMessage {
  type: 'lua_execute';
  script: string;
  target?: LuaTarget;
}

/**
 * Response from a Lua operation
 */
export type LuaResponse<T = any> = APIResponse<T>;

/**
 * IPC response from Lua operation
 */
export interface LuaResponseMessage<T = any> extends IPCMessage, LuaResponse<T> {
  type: 'lua_response';
}

/**
 * IPC message for Lua function registration
 */
export interface LuaRegisterMessage extends IPCMessage {
  type: 'lua_register';
  function: string;
  description?: string;
}
