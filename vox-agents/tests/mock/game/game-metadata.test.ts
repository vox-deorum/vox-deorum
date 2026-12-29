/**
 * Tests for the session-level metadata wrappers (src/game/metadata.ts) over the MCP
 * get-metadata / set-metadata tools. Uses the shared mcpClient fixture — no live server.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { errorResult, installMockMcpClient, textResult } from '../../helpers/mock-mcp-client.js';

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

import { getMetadata, isGameGone, MetadataError, setMetadata } from '../../../src/game/metadata.js';

let mcp: ReturnType<typeof installMockMcpClient>;
beforeEach(() => {
  mcp = installMockMcpClient();
});

describe('getMetadata', () => {
  it('passes the key and reads content[0].text', async () => {
    mcp.respondWith('get-metadata', textResult('cycle-3'));

    expect(await getMetadata('seating')).toBe('cycle-3');
    expect(mcp.calls('get-metadata')[0].args).toEqual({ Key: 'seating' });
  });

  it('returns "" when the value is absent or the shape is unexpected', async () => {
    mcp.respondWith('get-metadata', {}); // no content array
    expect(await getMetadata('missing')).toBe('');
  });
});

describe('setMetadata', () => {
  it('stringifies numeric values and passes Key/Value', async () => {
    mcp.respondWith('set-metadata', textResult('ok'));

    await setMetadata('seed', 12345);

    expect(mcp.calls('set-metadata')[0].args).toEqual({ Key: 'seed', Value: '12345' });
  });
});

describe('a refusal', () => {
  it.each([
    ['The game is closing; try again once the next game is loaded.', true],
    ['No knowledge store was open when the operation began', true],
    ['set-metadata expected game G1, but the store belongs to game G2', true],
    ['database is read-only', false],
  ])('"%s" tells whether the game itself is gone', async (message, gone) => {
    mcp.respondWith('set-metadata', errorResult(message));
    const error = await setMetadata('setup', 'Friday', 'G1').catch((refusal: unknown) => refusal);
    expect(error).toBeInstanceOf(MetadataError);
    expect(isGameGone(error)).toBe(gone);
  });

  it('is recognized from any other tool while the game closes', () => {
    expect(isGameGone(new Error('lua-executor failed: The game is closing; try again once the next game is loaded.'))).toBe(true);
    expect(isGameGone(new Error('Not connected to MCP server'))).toBe(false);
  });
});
