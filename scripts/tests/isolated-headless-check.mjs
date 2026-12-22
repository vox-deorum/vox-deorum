/**
 * Run a short real Windows headless game beside occupied default ports.
 * Requires the matching Release server, readable activated mod inputs and a separate checkout.
 * Run from the repository root: node scripts/tests/isolated-headless-check.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as z from 'zod';
import { defaultOwners, occupyDefaults, processesGone, processTree, terminateOwner } from './isolated-check-helpers.mjs';

const root = resolve(import.meta.dirname, '../..');
const checkId = 'headless-check-' + randomUUID();
const configDir = join(root, 'vox-agents', 'configs');
const configName = checkId + '.json';
const configFile = join(configDir, configName);
const notification = z.object({
  method: z.literal('vox-deorum/game-event'),
  params: z.object({
    event: z.string(), playerID: z.number(), turn: z.number(), latestID: z.number(),
    data: z.record(z.string(), z.unknown()),
  }),
});
let defaults;

/** Snapshot installed Vox Deorum text inputs without modifying them or the player's caches. */
async function installedTextHashes() {
  const folders = await readFile(join(process.env.LOCALAPPDATA, 'Vox Populi 64-bit patch', 'installer-folders.txt'), 'utf8');
  const user = folders.match(/^mygames\t(.+)$/m)?.[1].trim();
  assert.ok(user, 'Missing installed user directory');
  const files = await readdir(join(user, 'MODS'), { recursive: true, withFileTypes: true });
  const matches = files.filter(file => file.isFile() && file.name === 'VoxDeorum_Text.xml');
  return Object.fromEntries(await Promise.all(matches.map(async file => {
    const path = join(file.parentPath, file.name);
    return [path, createHash('sha256').update(await readFile(path)).digest('hex')];
  })));
}

/**
 * Keep the actual launcher process and the fresh directory associated with it. The name stays
 * short because the launcher limits the run directory to 108 characters for the game's paths.
 */
function launch(suffix) {
  const dir = join(root, 'temp', 'checks', 'hc' + randomUUID().slice(0, 6));
  console.log('Launch ' + suffix + ':', dir);
  const child = spawn(process.env.ComSpec, ['/d', '/c', 'scripts\\vox-deorum.cmd', 'strategist', '--config', configName, '--headless'], {
    cwd: root,
    env: { ...process.env, VD_ISOLATED_RUN_DIR: dir, VOX_RL_CAPTURE_PLAYERS: '0,1' },
    stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
  });
  console.log('Wrapper PID:', child.pid);
  return { child, dir, exited: new Promise(resolve => child.once('close', resolve)), disconnected: false, events: [] };
}

/** Wait with a deadline and fail on an early exit or client disconnect. */
async function waitFor(run, label, timeout, predicate) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    assert.equal(run.child.exitCode, null, 'Launcher exited before ' + label + '; see the logs in ' + run.dir);
    assert.equal(run.disconnected, false, 'MCP disconnected before ' + label);
    const value = await predicate();
    if (value) return value;
    await delay(250);
  }
  throw new Error('Timeout waiting for ' + label + '; see ' + run.dir);
}

/** Read only this launch's discovery file, validating all required fields before connecting. */
async function discover(run) {
  const text = await waitFor(run, 'endpoint discovery', 240_000, async () => {
    try { return await readFile(join(run.dir, 'endpoints.json'), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  });
  const endpoints = JSON.parse(text);
  for (const [url, suffix] of [[endpoints.bridge, ''], [endpoints.mcp, '/mcp']]) {
    assert.ok(new RegExp('^http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}' + suffix + '$').test(url));
    const port = Number(new URL(url).port);
    assert.ok(port > 0 && port <= 65535 && port !== 4000 && port !== 5000);
  }
  assert.match(endpoints.gamepipe, /^vd-[a-f0-9]{32}$/);
  assert.ok(Number.isInteger(endpoints.gameTcpPort) && endpoints.gameTcpPort > 0 && endpoints.gameTcpPort <= 65535);
  assert.equal(endpoints.pauseMutex, 'TurnByTurn_' + endpoints.gamepipe);
  assert.equal(endpoints.eventPipe, 'events_' + endpoints.gamepipe);
  assert.equal(run.child.exitCode, null);
  run.endpoints = endpoints;
  console.log('Discovery:', endpoints);
  return endpoints;
}

/** Wait for MCP's game readiness notification, including a replay on a fresh client connection. */
async function connect(run) {
  // A deliberately closed earlier client is not a disconnect of the new one.
  if (run.client) run.client.onclose = undefined;
  run.client = undefined;
  run.events = [];
  run.disconnected = false;
  const endpoints = await discover(run);
  const client = new Client({ name: 'isolated-headless-check', version: '1.0.0' });
  run.client = client;
  client.onclose = () => { run.disconnected = true; };
  client.setNotificationHandler(notification, ({ params }) => { run.events.push(params); });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoints.mcp)), { timeout: 30_000 });
  const switched = await waitFor(run, 'GameSwitched', 900_000, () => run.events.find(event => event.event === 'GameSwitched'));
  assert.ok(typeof switched.data.gameID === 'string' && switched.data.gameID.length > 0);
  run.gameId = switched.data.gameID;
  console.log('Game ready:', switched);
  return switched;
}

/** Call a tool only on a ready, still connected game. */
async function tool(run, name, args) {
  assert.ok(run.gameId && !run.disconnected && run.child.exitCode === null);
  const response = await run.client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 });
  assert.equal(run.disconnected, false);
  assert.ok(!response.isError, JSON.stringify(response));
  const result = response.structuredContent ?? JSON.parse(response.content[0].text);
  assert.equal(result.Success, true, JSON.stringify(result));
  return result.Result;
}

/** Query the actual live game's identity, turn and settings type keys. */
async function live(run) {
  const result = await tool(run, 'lua-executor', { Target: 'client', Script: `
    local gameId = ""
    for row in Modding.OpenSaveData().Query("SELECT Value FROM Deorum WHERE Key = 'GameID'") do gameId = row.Value end
    return { gameId = gameId, prefix = VoxDeorumHost, turn = Game.GetGameTurn(),
      size = GameInfo.Worlds[Map.GetWorldSize()].Type, speed = GameInfo.GameSpeeds[Game.GetGameSpeedType()].Type }
  ` });
  assert.equal(result.gameId, run.gameId);
  assert.match(result.prefix, /^VD-[a-f0-9-]+$/i);
  assert.equal(result.size, 'WORLDSIZE_DUEL');
  assert.equal(result.speed, 'GAMESPEED_QUICK');
  return result;
}

/** Call only the discovered Bridge origin, with a bounded request and no redirects. */
async function bridge(run, path, method = 'GET') {
  assert.equal(run.child.exitCode, null);
  const response = await fetch(run.endpoints.bridge + path, { method, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  assert.ok(response.ok, 'Bridge HTTP ' + response.status);
  const payload = await response.json();
  assert.equal(payload.success, true, JSON.stringify(payload));
  return payload.result;
}

/** Verify the actual TCP peer and the active MCP event feed, before and after recovery. */
async function pairing(run) {
  const stats = await bridge(run, '/stats');
  assert.equal(stats.dll.connected, true);
  assert.equal(stats.dll.instance, run.endpoints.gamepipe);
  assert.equal(stats.dll.pauseMutex, run.endpoints.pauseMutex);
  assert.equal(stats.dll.remotePort, run.endpoints.gameTcpPort);
  assert.equal(stats.eventPipe.pipeName, run.endpoints.eventPipe);
  assert.ok(stats.eventPipe.clients > 0);
  console.log('Pairing:', stats.dll, stats.eventPipe);
}

/** Find a private, completed numbered checkpoint and the native configuration using it. */
async function privateState(run, prefix) {
  const user = join(run.dir, 'Documents', 'My Games', "Sid Meier's Civilization 5");
  const saves = join(user, 'ModdedSaves', 'single', 'auto');
  const capture = join(user, 'VoxDeorumRL', run.gameId);
  const checkpoints = await waitFor(run, 'private checkpoint', 120_000, async () => {
    const files = (await readdir(saves)).filter(name => name.startsWith(prefix) && /-\d+\.Civ5Save$/.test(name));
    return files.length ? files : null;
  });
  await waitFor(run, 'private recording', 120_000, async () => {
    // RL capture can be disabled by the game's initial setup until its first turn.
    return (await readdir(capture, { recursive: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })).length > 0;
  });
  const temp = join(run.dir, 'tmp');
  const configs = (await readdir(temp, { recursive: true })).filter(name => name.endsWith('server.cfg'));
  assert.ok(configs.length);
  const files = await Promise.all(configs.map(name => readFile(join(temp, name), 'utf8')));
  assert.ok(files.some(text => text.includes('autosave_dir=' + saves) && text.includes('autosave_prefix=' + prefix)));
  console.log('Private saves:', saves, checkpoints, 'recording:', capture, 'native configs:', configs);
}

/** End the actual owner only after comparing its recorded start time to the live process. */
async function endOwner(run) {
  const owner = JSON.parse(await readFile(join(run.dir, 'owner.json'), 'utf8'));
  terminateOwner(run.dir);
  console.log('Terminated owned helper:', owner);
}

/**
 * Stop the run and prove its observed descendants have ended. A launcher that already exited on its
 * own keeps its exit code; the check reports the failure that ended it.
 */
async function stop(run, abrupt = false) {
  await run.client?.close().catch(() => {});
  const observed = processTree(run.child.pid);
  const requested = run.child.exitCode === null;
  if (requested) {
    if (abrupt) await endOwner(run);
    else {
      await waitFor({ ...run, disconnected: false }, 'run directory for stop', 30_000,
        async () => access(run.dir).then(() => true, () => false));
      await writeFile(join(run.dir, 'stop'), '');
      const timeout = await Promise.race([run.exited.then(() => false), delay(210_000, true, { ref: false })]);
      if (timeout) {
        await endOwner(run);
        await run.exited;
        throw new Error('Graceful shutdown exceeded its bound');
      }
    }
  }
  const code = await Promise.race([run.exited, delay(15_000, null, { ref: false })]);
  assert.notEqual(code, null, 'Launcher did not exit');
  // Match PID and creation time, so a PID reused after exit does not count as a survivor.
  await processesGone(observed);
  console.log('Exited:', code, 'confirmed gone:', observed);
  if (!abrupt) {
    if (requested) assert.equal(code, 0);
    await assert.rejects(access(join(run.dir, 'endpoints.json')));
  } else {
    assert.notEqual(code, 0);
    // The owner cannot remove its transient files after a forced kill. Do so only after teardown.
    for (const name of ['endpoints.json', 'endpoints.tmp', 'bridge-service.url', 'mcp-server.url', 'vox-agents.url', 'stop', 'owner.json']) {
      await rm(join(run.dir, name), { force: true });
    }
  }
}

/** Compare the native helper's selection with the active mod data. */
async function expectedTactics(run, key) {
  const limits = await tool(run, 'lua-executor', { Target: 'client', Script: `
    local row = GameInfo.HandicapInfos[${JSON.stringify(key)}]
    return { difficulty = GameInfo.HandicapInfos[Game.GetHandicapType()].Type,
      branches = row.TacticalSimMaxBranches, choices = row.TacticalSimMaxChoicesPerUnit,
      completed = row.TacticalSimMaxCompletedPositions }
  ` });
  assert.equal(limits.difficulty, 'HANDICAP_PRINCE');
  return `game=HANDICAP_PRINCE search=${key} branches=${limits.branches} choices=${limits.choices} completed=${limits.completed} mode=3 mask=2`;
}

/** VP64 holds an exclusive lock on the current log until shutdown. */
async function checkTactics(dir, expected, count) {
  const temp = join(dir, 'tmp');
  const logs = (await readdir(temp, { recursive: true })).filter(name => name.toLowerCase().endsWith('tacticalinference.log'));
  assert.equal(logs.length, count);
  const contents = await Promise.all(logs.map(name => readFile(join(temp, name), 'utf8')));
  assert.ok(contents.every(log => log.includes(expected)), expected);
  console.log('Verified tactical settings:', expected);
}

let run;
try {
  defaults = await occupyDefaults();
  console.log('Default listener identities:', defaults.original);
  const installed = await installedTextHashes();
  await mkdir(configDir, { recursive: true });
  const config = {
    name: checkId, type: 'strategist', autoPlay: true, repetition: 1,
    retention: { rlRecording: true },
    llmPlayers: { 1: { strategist: 'none-strategist', tacticalInference: true } },
    randomSeeds: { map: 12345, sync: 67890 },
    game: { difficulty: 'Prince', tacticalSearchDifficulty: 'Deity', tacticalDecoder: 'outcome', dllLogging: true,
      mapSize: 'Duel', mapScript: 'Assets\\Maps\\Continents.lua', cityStates: 0, speed: 'Quick' },
  };
  await writeFile(configFile, JSON.stringify(config, null, 2), { flag: 'wx' });
  run = launch('normal');
  const switched = await connect(run);
  const settings = await tool(run, 'get-game-settings', {});
  assert.equal(settings.MapType, 'Continents');
  console.log('Settings:', settings);
  const first = await live(run);
  await pairing(run);
  const later = await waitFor(run, 'later turn', 120_000, () => run.events.find(event => event.event === 'PlayerDoneTurn' && event.turn > switched.turn + 1));
  const advanced = await live(run);
  assert.ok(advanced.turn >= later.turn);
  console.log('Advanced:', { gameId: run.gameId, initialTurn: switched.turn, eventTurn: later.turn, liveTurn: advanced.turn });
  await privateState(run, first.prefix);
  await bridge(run, '/external/pause', 'POST');
  assert.equal((await bridge(run, '/external/paused-players')).isGamePaused, true);
  // Give the game core a chance to reach its external-pause poll.
  await delay(1000);
  const paused = await live(run);
  await delay(3000);
  assert.equal((await live(run)).turn, paused.turn);
  await bridge(run, '/external/resume', 'POST');
  await waitFor(run, 'play after private resume', 120_000, () => run.events.find(event => event.event === 'PlayerDoneTurn' && event.turn > paused.turn));
  // Close only the owned game, simulating a process exit after a checkpoint. Vox Agents recovers it.
  const from = run.events.length;
  await tool(run, 'lua-executor', {
    Target: 'client', Script: `if VoxDeorumHost == "${first.prefix}" then Events.UserRequestClose() end`,
  }).catch(error => console.log('Close reply may be lost during recovery:', String(error)));
  await waitFor(run, 'game recovery', 180_000, () => {
    const events = run.events.slice(from);
    const disconnected = events.findIndex(event => event.event === 'DLLDisconnected');
    return disconnected !== -1 && events.slice(disconnected + 1).find(event => event.event === 'DLLConnected');
  });
  const gameId = run.gameId;
  run.client.onclose = undefined;
  await run.client.close();
  await connect(run); // A new client must receive the ready game's GameSwitched as well.
  assert.equal(run.gameId, gameId);
  const recovered = await live(run);
  assert.equal(recovered.prefix, first.prefix);
  assert.ok(recovered.turn > first.turn);
  await pairing(run);
  await privateState(run, first.prefix);
  const deity = await expectedTactics(run, 'HANDICAP_DEITY');
  await waitFor(run, 'play after recovery', 120_000, () => run.events.some(event =>
    event.event === 'PlayerDoneTurn' && event.turn > recovered.turn));
  console.log('Recovered same game:', recovered);
  const normalDir = run.dir;
  await stop(run);
  run = undefined;
  await checkTactics(normalDir, deity, 2);
  assert.deepEqual(defaultOwners(), defaults.original);

  delete config.game.tacticalSearchDifficulty;
  await writeFile(configFile, JSON.stringify(config, null, 2));
  // A forced kill discards buffered DLL logs, so finish this comparison normally.
  run = launch('prince');
  await connect(run);
  await pairing(run);
  const prince = await expectedTactics(run, 'HANDICAP_PRINCE');
  const princeDir = run.dir;
  await stop(run);
  run = undefined;
  await checkTactics(princeDir, prince, 1);

  run = launch('abrupt');
  await connect(run);
  await pairing(run);
  await stop(run, true);
  run = undefined;
  assert.deepEqual(defaultOwners(), defaults.original);
  assert.deepEqual(await installedTextHashes(), installed);
  assert.equal(defaults.requests, 0);
  console.log('PASS: isolated live game, recovery and cleanup; defaults and installed text unchanged.');
} finally {
  if (run) await stop(run).catch(error => { console.error('Cleanup:', error); process.exitCode = 1; });
  await rm(configFile, { force: true });
  defaults?.close();
}
