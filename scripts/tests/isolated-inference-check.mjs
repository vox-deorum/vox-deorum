/** Check the first scorer startup in each of three fresh isolated Windows games. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchOwner, stopOwner } from './isolated-check-helpers.mjs';

const root = resolve(import.meta.dirname, '../..');
const bin = join(root, 'temp/vp64/release/bin');
const target = join(bin, 'inference');
const cleanup = { recursive: true, force: true, maxRetries: 5 };

/** Ignore incomplete writes and normal background loading, but never skip a failed startup. */
function ready(log, selection) {
  for (const line of log.split(/\r?\n/).slice(0, -1)) {
    if (line.startsWith('Tactical scorer ready:')) {
      const expected = ' decoder=outcome-beam candidates=8 temperature=1 batchAPI=1 beamSelection=' + selection;
      assert.ok(line.endsWith(expected), 'Expected' + expected + '; got ' + line);
      return line;
    }
    if (line.startsWith('Tactical scorer unusable:') || /attempt \d+ native (?!loading$)/.test(line)) {
      throw new Error('Scorer fallback: ' + line);
    }
  }
}

/** Read only this launcher's live VP64 log. */
async function waitForScorer(run, selection) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    assert.equal(run.child.exitCode, null, 'Launcher exited before scorer ready: ' + selection);
    if (run.dir) {
      const tmp = join(run.dir, 'tmp');
      const games = (await readdir(tmp)).filter(name => name.startsWith('vd-'));
      assert.ok(games.length <= 1, 'Unexpected VP64 restart');
      if (games.length) {
        const file = join(tmp, games[0], 'Logs/TacticalInference.log');
        try {
          const line = ready(await readFile(file, 'utf8'), selection);
          if (line) return line;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    }
    await delay(150);
  }
  throw new Error('No Tactical scorer ready line within 240 seconds for ' + selection);
}

/** After owner exit, let the launcher's writer markers gate removal even on forced shutdown. */
async function removeInstance(run) {
  if (!run.dir) return;
  assert.equal(dirname(run.dir), join(root, 'temp/instances'));
  const { finishStoppedInstance } = await import('../../vox-agents/dist/game/instance.js');
  const deadline = Date.now() + 10_000;
  while (!(await readdir(run.dir)).includes('inactive')) {
    assert.equal(await readFile(join(run.dir, 'owner'), 'utf8'), String(run.child.pid));
    if (finishStoppedInstance(run.dir)) break;
    assert.ok(Date.now() < deadline, 'Cannot confirm writers stopped; kept ' + run.dir);
    await delay(250);
  }
  await rm(run.dir, cleanup);
}

/** Start a seeded Duel and stop the retained owner as soon as the scorer reports. */
async function play(selection, override) {
  const name = 'inference-' + randomUUID() + '.json';
  const file = join(root, 'vox-agents/configs', name);
  const player = { strategist: 'none-strategist', tacticalInference: true };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({
    name, type: 'strategist', autoPlay: true, repetition: 1, retention: {},
    llmPlayers: { 0: player, 1: player }, randomSeeds: { map: 12345, sync: 67890 },
    game: { difficulty: 'Prince', dllLogging: true, mapSize: 'Duel',
      mapScript: 'Assets\\Maps\\Continents.lua', cityStates: 0, speed: 'Quick', ...override },
  }), { flag: 'wx' });
  try {
    const run = launchOwner(['--config', name]);
    try {
      console.log(await waitForScorer(run, selection));
    } finally {
      try {
        assert.equal(await stopOwner(run), 0, 'Launcher or shutdown failed for ' + selection);
      } finally {
        await run.exited;
        await removeInstance(run);
      }
    }
  } finally {
    await rm(file, { force: true });
  }
}

await access(join(bin, 'VP64Server.exe'));
await mkdir(target); // Exclusive: never replace or remove an existing package.
try {
  const work = await mkdtemp(join(root, 'temp/inference-'));
  try {
    execFileSync('python', ['-B', join(import.meta.dirname, 'stage-inference.py'), work],
      { cwd: resolve(root, '../vox-deorum-rl'), stdio: 'inherit' });
    await cp(join(work, 'inference'), target, { recursive: true });
    await play('quality', {});
    const beam = { tacticalDecoder: 'outcome-beam', tacticalCandidates: 8 };
    await play('quality-diversity', beam);
    await play('quality', { ...beam, tacticalBeamSelection: 'quality' });
  } finally {
    await rm(work, cleanup);
  }
} finally {
  await rm(target, cleanup);
}
