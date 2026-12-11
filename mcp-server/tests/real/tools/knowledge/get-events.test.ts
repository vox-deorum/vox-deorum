/** Relay and read one event through the real MCP server in either transport. */
import { describe, expect, it } from 'vitest';
import { mcpClient } from '../../../setup.js';

describe('get-events through MCP', () => {
  it('reads a newly relayed report at its exact turn and event ID', async () => {
    const marker = `Border report ${crypto.randomUUID()}`;
    const relay = await mcpClient.callTool({
      name: 'relay-message',
      arguments: {
        PlayerID: 0,
        FromPlayerID: 1,
        AboutPlayerIDs: [2],
        Message: 'Rumor',
        Content: marker,
        Confidence: 4,
        Importance: 3,
        Categories: ['Military'],
        Memo: 'Check this report',
      },
    });
    expect(relay.isError).not.toBe(true);
    expect(relay.structuredContent).toMatchObject({ Success: true, EventID: expect.any(Number) });
    const eventID = relay.structuredContent!.EventID as number;

    /** Narrow the read to the one possible ID on the requested turn. */
    async function readAtTurn(Turn: number) {
      const result = await mcpClient.callTool({
        name: 'get-events',
        arguments: {
          PlayerID: 0, Original: true, Type: 'RelayedMessage', Turn, After: eventID - 1, Before: eventID,
        },
      });
      expect(result.isError).not.toBe(true);
      return result.structuredContent;
    }

    // Both transport fixtures start at turn 40.
    expect(await readAtTurn(40)).toEqual({
      events: [expect.objectContaining({
        ID: eventID, Turn: 40, Type: 'RelayedMessage', Content: marker,
        FromPlayerID: 1, ToPlayerID: 0, AboutPlayerIDs: [2],
      })],
    });
    expect(await readAtTurn(41)).toEqual({ events: [] });
  });
});
