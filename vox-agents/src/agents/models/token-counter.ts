/**
 * @module agents/models/token-counter
 *
 * Local token counting utility using tiktoken for accurate token estimation.
 * Provides consistent token counting across different model types without relying on API responses.
 */

import { get_encoding, type Tiktoken } from 'tiktoken';
import { ModelMessage } from 'ai';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('TokenCounter');

let encoder: Tiktoken | undefined;

/**
 * Return the shared encoder, built on first use. Building one loads the whole vocabulary (over
 * 0.1 seconds, on the event loop), so one encoder serves every count and is never freed.
 */
function sharedEncoder(): Tiktoken {
  return encoder ??= get_encoding('o200k_base');
}

/**
 * Count tokens in a string
 * @param text - The text to count tokens for
 * @returns The number of tokens
 */
export function countTokens(text: string): number {
  if (!text) return 0;

  try {
    return sharedEncoder().encode(text).length;
  } catch (error) {
    logger.error(`Error counting tokens:`, error);
    // Fallback to rough estimation (1 token ≈ 4 characters)
    return Math.ceil(text.length / 4);
  }
}

/**
 * Count tokens in a message
 * @param message - The message to count tokens for
 * @returns The number of tokens
 */
export function countMessageTokens(message: ModelMessage, reasoningOnly: boolean): number {
  let totalTokens = 0;

  // Count role tokens (typically 1 token)
  if (!reasoningOnly) totalTokens += 1;

  // Count content tokens
  if (typeof message.content === 'string') {
    if (!reasoningOnly) totalTokens += countTokens(message.content);
  } else if (Array.isArray(message.content)) {
    // Handle multi-part content
    for (const part of message.content) {
      if (reasoningOnly) {
        if (part.type === 'reasoning') {
          totalTokens += countTokens(part.text as string);
        }
        continue;
      }
      switch (part.type) {
        case 'text':
          totalTokens += countTokens(part.text as string);
          break;
        
        case 'tool-call':
          if ('toolName' in part) {
            totalTokens += countTokens(part.toolName as string);
          }
          if ('input' in part && part.input) {
            totalTokens += countTokens(JSON.stringify(part.input));
          }
          break;
      }
    }
  }

  // Add message separator tokens (typically 3-4 tokens)
  if (!reasoningOnly) totalTokens += 3;

  return totalTokens;
}

/**
 * Estimate the size of a whole request for compaction decisions. Unlike the telemetry counters,
 * this includes tool results (outputs and errors) and retained reasoning, plus a fixed overhead
 * per message. All text is joined and encoded once, so a long history costs one encoder pass.
 * A local estimate, not the provider's exact count.
 * @param messages - The request messages
 * @returns The estimated number of tokens
 */
export function countRequestTokens(messages: ModelMessage[]): number {
  const pieces: string[] = [];
  for (const message of messages) {
    if (typeof message.content === 'string') {
      pieces.push(message.content);
      continue;
    }
    for (const part of message.content) {
      switch (part.type) {
        case 'text':
        case 'reasoning':
          pieces.push(part.text);
          break;
        case 'tool-call':
          pieces.push(part.toolName, JSON.stringify(part.input ?? null));
          break;
        case 'tool-result':
          pieces.push(part.toolName, JSON.stringify(part.output ?? null));
          break;
      }
    }
  }
  // Role and separator tokens, as in countMessageTokens.
  return countTokens(pieces.join('\n')) + messages.length * 4;
}

/**
 * Count tokens in a list of messages
 * @param messages - The messages to count tokens for
 * @returns The total number of tokens
 */
export function countMessagesTokens(messages: ModelMessage[], reasoningOnly: boolean): number {
  if (!messages || messages.length === 0) return 0;

  let totalTokens = 0;
  for (const message of messages) {
    totalTokens += countMessageTokens(message, reasoningOnly);
  }

  return totalTokens;
}
