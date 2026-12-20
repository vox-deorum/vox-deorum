/**
 * Vitest global setup for the Bridge Service and MCP Server real tiers. Starts this run's private headless game
 * once, waits until an MCP Server binds it, and closes it after the tests. The game stays paused as it started.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveGameSettings } from '../../vox-agents/src/game/game-settings.js';
import { StandaloneHost } from '../../vox-agents/src/game/standalone-host.js';
import { bridgeRequest, connectMcp, realTierRun, verifyBridgePairing, verifyGame } from './real-tier-mcp.js';

/** A fixed small game: four major seats on a Tiny Continents map, no city-states, Quick speed. */
const settings = resolveGameSettings({
  llmPlayers: { 3: {} } as never,
  game: { mapSize: 'Tiny', mapScript: 'Assets/Maps/Continents.lua', cityStates: 0, speed: 'Quick' },
});
const seeds = { map: 12345, sync: 67890 };

/** Start and verify the game, then return the teardown that closes it. */
export default async function setup(): Promise<() => Promise<void>> {
  const run = realTierRun();
  const host = new StandaloneHost();
  let exited: string | undefined;
  host.onGameExit(code => {
    exited = `The test game exited unexpectedly (code ${code})`;
    console.error(exited);
  });

  /** Close the game through its own Lua, falling back to the host's kill, and report an unexpected exit. */
  const teardown = async () => {
    const prefix = JSON.stringify(host.prefix);
    await host.close(() => bridgeRequest(run, '/lua/execute', 'POST', {
      script: `if VoxDeorumHost == ${prefix} then Events.UserRequestClose() end`, target: 'client',
    }));
    if (exited) throw new Error(exited);
  };

  try {
    console.log(`Starting the test game ${host.prefix} for ${run.transport} real-tier tests`);
    if (!await host.startGame('StartGame.lua', false, seeds, settings)) throw new Error('The test game did not start');
    // The game connects, then MCP checks its mappings before announcing it. The first launch also loads the game data.
    const connection = await connectMcp(run, 'real-tier-setup', 600_000);
    try {
      // Record the store's game first, so a failed run can report where the store is kept.
      await writeFile(join(run.dir, 'real-game.json'), JSON.stringify({ gameId: connection.gameId, prefix: host.prefix }));
      const live = await verifyGame(connection, host.prefix);
      await verifyBridgePairing(run);
      if (live.pausePlayer === -1) throw new Error('The test game is not paused');
      console.log(`Test game ${connection.gameId} is ready at turn ${live.turn}`);
    } finally {
      await connection.close();
    }
    process.env.VD_REAL_GAME_ID = connection.gameId;
    process.env.VD_REAL_GAME_PREFIX = host.prefix;
  } catch (error) {
    await teardown().catch(cleanup => console.error('Closing the test game failed:', cleanup));
    throw error;
  }
  return teardown;
}
