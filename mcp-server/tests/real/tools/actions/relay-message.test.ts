/** Relay report round trips through MCP into the live game's knowledge store. */
import { describe, it, expect } from 'vitest';
import { mcpClient } from '../../../setup.js';
import { advanceToRecordedTurn, majorPlayers, pausedTurn } from '../../live-game.js';

describe('relay-message in the live game', () => {
  it('should persist a 4000-character report with subject IDs and multiple categories', async () => {
    const turn = await advanceToRecordedTurn();
    const [to, from, about] = await majorPlayers();
    const content = `${crypto.randomUUID()} `.padEnd(4000, 'x');
    const relayed = await mcpClient.callTool({
      name: 'relay-message',
      arguments: {
        PlayerID: to, FromPlayerID: from, AboutPlayerIDs: [about], Message: 'Rumor', Content: content,
        Confidence: 4, Importance: 6, Categories: ['Military', 'Economy'], Memo: 'Monitor the reported buildup.'
      }
    });
    expect(relayed.isError).not.toBe(true);
    expect(relayed.structuredContent).toMatchObject({ Success: true, EventID: expect.any(Number) });
    const eventID = (relayed.structuredContent as Record<string, unknown>).EventID as number;

    const retrieved = await mcpClient.callTool({
      name: 'get-events',
      arguments: { PlayerID: to, Original: true, Type: 'RelayedMessage', After: eventID - 1, Before: eventID }
    });
    expect(retrieved.isError).not.toBe(true);
    expect(retrieved.structuredContent).toMatchObject({
      events: [expect.objectContaining({
        ID: eventID, Turn: turn, Type: 'RelayedMessage', ToPlayerID: to, FromPlayerID: from,
        AboutPlayerIDs: [about], Message: 'Rumor', Categories: ['Military', 'Economy'], Content: content
      })]
    });
    expect(await pausedTurn()).toBe(turn);
  }, 240_000);

  it('should reject content longer than 4000 characters', async () => {
    const [to, from] = await majorPlayers();
    const result = await mcpClient.callTool({
      name: 'relay-message',
      arguments: {
        PlayerID: to, FromPlayerID: from, Message: 'Rumor', Content: 'x'.repeat(4001),
        Confidence: 4, Importance: 6, Categories: ['Military'], Memo: 'Too long.'
      }
    });
    expect(result.isError).toBe(true);
  });
});
