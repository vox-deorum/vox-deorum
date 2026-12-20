/** Relay and read one event at the paused live game's turn. */
import { describe, expect, it } from 'vitest';
import { mcpClient } from '../../../setup.js';
import { advanceToRecordedTurn, majorPlayers, pausedTurn } from '../../live-game.js';

describe('get-events in the live game', () => {
  it('should read a newly relayed report at the game turn and its exact event ID', async () => {
    const [to, from, about] = await majorPlayers();
    const turn = await advanceToRecordedTurn();
    const marker = `Border report ${crypto.randomUUID()}`;
    const relay = await mcpClient.callTool({
      name: 'relay-message',
      arguments: {
        PlayerID: to, FromPlayerID: from, AboutPlayerIDs: [about], Message: 'Rumor', Content: marker,
        Confidence: 4, Importance: 3, Categories: ['Military'], Memo: 'Check this report',
      },
    });
    expect(relay.isError).not.toBe(true);
    expect(relay.structuredContent).toMatchObject({ Success: true, EventID: expect.any(Number) });
    const eventID = (relay.structuredContent as Record<string, unknown>).EventID as number;
    // The game held still while the report was recorded.
    expect(await pausedTurn()).toBe(turn);

    /** Narrow the read to the one possible ID on the requested turn. */
    async function readAtTurn(Turn: number) {
      const result = await mcpClient.callTool({
        name: 'get-events',
        arguments: { PlayerID: to, Original: true, Type: 'RelayedMessage', Turn, After: eventID - 1, Before: eventID },
      });
      expect(result.isError).not.toBe(true);
      return result.structuredContent;
    }

    expect(await readAtTurn(turn)).toEqual({
      events: [expect.objectContaining({
        ID: eventID, Turn: turn, Type: 'RelayedMessage', Content: marker,
        FromPlayerID: from, ToPlayerID: to, AboutPlayerIDs: [about],
      })],
    });
    expect(await readAtTurn(turn + 1)).toEqual({ events: [] });
  }, 240_000);
});
