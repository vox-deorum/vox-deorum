/** set-persona writes the live game's CvDiplomacyAI persona and reads it back through GetPersona. */
import { describe, it, expect } from 'vitest';
import { lua } from '../../../../../scripts/tests/real-tier-mcp.js';
import { mcpClient } from '../../../setup.js';
import { majorPlayers } from '../../live-game.js';

/** Read one player's full persona through the DLL's GetPersona(). */
async function getPersona(playerID: number): Promise<Record<string, number>> {
  return lua(mcpClient, `return Players[${playerID}]:GetPersona()`);
}

describe('set-persona in the live game', () => {
  it('should change DiplomaticBalance and leave it alone when the field is omitted', async () => {
    const [playerID] = await majorPlayers();
    const before = await getPersona(playerID);
    const diplomaticBalance = before.DiplomaticBalance === 9 ? 3 : 9;
    const boldness = before.Boldness === 8 ? 4 : 8;

    const set = await mcpClient.callTool({
      name: 'set-persona',
      arguments: { PlayerID: playerID, DiplomaticBalance: diplomaticBalance, Rationale: 'Verify diplomatic balance' }
    });
    expect(set.isError).not.toBe(true);
    expect(set.structuredContent).toMatchObject({ Success: true });
    expect((await getPersona(playerID)).DiplomaticBalance).toBe(diplomaticBalance);

    const omitted = await mcpClient.callTool({
      name: 'set-persona',
      arguments: { PlayerID: playerID, Boldness: boldness, Rationale: 'Omit diplomatic balance' }
    });
    expect(omitted.isError).not.toBe(true);
    expect(omitted.structuredContent).toMatchObject({ Success: true });
    const after = await getPersona(playerID);
    expect(after.Boldness).toBe(boldness);
    expect(after.DiplomaticBalance).toBe(diplomaticBalance);
  }, 240_000);
});
