import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { createInstance, finishInstance } from '../../../src/game/instance.js';
import { createTelepathistParameters } from '../../../src/telepathist/telepathist-parameters.js';

it('reopens the same recording with both sibling and previous private turn summaries', async () => {
  const install = mkdtempSync(join(tmpdir(), 'analysis-'));
  const legacy = join(install, 'telemetry');
  mkdirSync(legacy);
  vi.stubEnv('VD_LEGACY_TELEMETRY', legacy);
  const seat = join(legacy, 'game-player-1.db');
  new Database(seat).exec('CREATE TABLE spans(turn INTEGER, name TEXT, startTime INTEGER)').close();

  /** Read cached turns and optionally summarize one more in this launch. */
  async function open(turn?: number) {
    const params = await createTelepathistParameters(seat, { gameID: 'game', playerID: 1 });
    try {
      const rows = await params.telepathistDb.selectFrom('turn_summaries').select('narrative').orderBy('turn').execute();
      if (turn) await params.telepathistDb.insertInto('turn_summaries').values({
        turn, narrative: 'Turn ' + turn, model: 'fixture', createdAt: turn,
        situation: '', situationAbstract: '', decisions: '', decisionAbstract: '',
      }).execute();
      return rows.map(row => row.narrative);
    } finally { await params.close?.(); }
  }

  try {
    vi.stubEnv('VD_INSTANCE_DIR', undefined);
    expect(await open(1)).toEqual([]);
    const first = createInstance(install, false).root;
    vi.stubEnv('VD_INSTANCE_DIR', first);
    expect(await open(2)).toEqual(['Turn 1']);
    finishInstance(first);
    vi.stubEnv('VD_INSTANCE_DIR', createInstance(install, false).root);
    expect(await open()).toEqual(['Turn 1', 'Turn 2']);
    vi.stubEnv('VD_INSTANCE_DIR', undefined);
    expect(await open()).toEqual(['Turn 1']);
  } finally {
    vi.unstubAllEnvs();
    rmSync(install, { recursive: true, force: true });
  }
});
