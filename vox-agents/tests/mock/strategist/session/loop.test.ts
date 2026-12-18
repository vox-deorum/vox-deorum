import { expect, it, vi } from 'vitest';
import type { SeatingClaim } from '../../../../src/game/seating/types.js';
import type { StrategistSessionConfig } from '../../../../src/types/config.js';
import { runStrategistLoop } from '../../../../src/strategist/session/loop.js';

const events: unknown[] = [];

vi.mock('../../../../src/strategist/session/strategist-session.js', () => ({
  StrategistSession: class {
    /** Capture the launch mode before the loop changes it for the next game. */
    constructor(config: StrategistSessionConfig, _manager: unknown, claim: SeatingClaim | null, headless: boolean) {
      events.push({ mode: config.gameMode, claim, headless });
    }

    /** Simulate a completed game. */
    async start() {}

    /** Mark shutdown so a second launch cannot sneak in before cleanup. */
    async shutdown() {
      events.push('shutdown');
    }
  },
}));

it('keeps headless selected when a loaded game is followed by a fresh seeded game', async () => {
  await runStrategistLoop({
    config: {
      name: 'self-play',
      type: 'strategist',
      autoPlay: true,
      gameMode: 'load',
      repetition: 2,
      randomSeeds: { sync: 12, map: 34 },
      llmPlayers: { 7: { strategist: 'none-strategist' } },
    },
    headless: true,
    maxRepetitions: 2,
  });

  expect(events).toEqual([
    { mode: 'load', claim: null, headless: true },
    'shutdown',
    {
      mode: 'start',
      claim: expect.objectContaining({ seatingMap: { 7: 7 }, seeds: { sync: 12, map: 34 } }),
      headless: true,
    },
    'shutdown',
  ]);
});
