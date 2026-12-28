/**
 * Run a short real Windows headless game beside occupied default ports.
 * Requires the matching Release server, readable activated mod inputs and a separate checkout.
 * Run from the repository root: node scripts/tests/isolated-headless-check.mjs
 */
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { stat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as z from 'zod';
import { defaultOwners, occupyDefaults, processesGone, processTree, launchOwner, stopOwner } from './isolated-check-helpers.mjs';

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

/** Accept addresses from the owner handle alone. */
async function discover(run) {
  const endpoints = await waitFor(run, 'service startup', 240_000, () => run.endpoints);
  for (const [url, suffix] of [[endpoints.bridge, ''], [endpoints.mcp, '/mcp']]) {
    assert.ok(new RegExp('^http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}' + suffix + '$').test(url));
    const port = Number(new URL(url).port);
    assert.ok(port > 0 && port <= 65535 && port !== 4000 && port !== 5000);
  }
  assert.match(endpoints.gamepipe, /^vd_[a-f0-9]{32}$/);
  assert.ok(Number.isInteger(endpoints.gameTcpPort) && endpoints.gameTcpPort > 0 && endpoints.gameTcpPort <= 65535);
  assert.equal(endpoints.pauseMutex, 'pause_' + endpoints.gamepipe);
  assert.match(endpoints.eventPipe, /^events_[a-f0-9-]{36}$/);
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

/** Check the Bridge's TCP peer and active MCP event feed against the discovered endpoints. */
function assertPairing(run, stats) {
  assert.equal(stats.dll.connected, true);
  assert.equal(stats.dll.instance, run.endpoints.gamepipe);
  assert.equal(stats.dll.pauseMutex, run.endpoints.pauseMutex);
  assert.equal(stats.dll.remotePort, run.endpoints.gameTcpPort);
  assert.equal(stats.eventPipe.pipeName, run.endpoints.eventPipe);
  assert.ok(stats.eventPipe.clients > 0);
  console.log('Pairing:', stats.dll, stats.eventPipe);
}

/** Verify the actual TCP peer and the active MCP event feed, before and after recovery. */
async function pairing(run) {
  assertPairing(run, await bridge(run, '/stats'));
}

/** Find a private, completed numbered checkpoint and the native configurations using it. */
async function privateState(run, prefix, expectedConfigs) {
  const user = join(run.dir, 'd', 'My Games', "Sid Meier's Civilization 5");
  const saves = join(user, 'ModdedSaves', 'single', 'auto');
  const capture = join(run.dir, 'rl', prefix, run.gameId);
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
  assert.equal(configs.length, expectedConfigs);
  const files = await Promise.all(configs.map(name => readFile(join(temp, name), 'utf8')));
  assert.ok(files.every(text => text.includes('autosave_dir=' + saves) && text.includes('autosave_prefix=' + prefix)));
  console.log('Private saves:', saves, checkpoints, 'recording:', capture, 'native configs:', configs);
}

/** Check the observed process tree after normal or abrupt owner exit. */
async function stop(run, abrupt = false) {
  await run.client?.close().catch(() => {});
  const observed = processTree(run.child.pid);
  if (abrupt) run.child.kill();
  const code = abrupt ? await run.exited : await stopOwner(run);
  await processesGone(observed);
  if (!abrupt) assert.equal(code, 0);
  console.log('Exited:', code, 'confirmed gone:', observed);
}

/** Return the latest completed slot from a particular game. */
async function checkpoint(run, prefix) {
  const dir = join(run.dir, 'd', 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves/single/auto');
  const names = (await readdir(dir)).filter(name => name.startsWith(prefix) && /-\d+\.Civ5Save$/.test(name));
  const files = await Promise.all(names.map(async name => {
    const path = join(dir, name);
    return { path, time: (await stat(path)).mtimeMs };
  }));
  return files.sort((a, b) => b.time - a.time)[0];
}

/** The game, not the launcher, checks decoder overrides. A refusal names the field and commits nothing. */
async function checkOverrides(run) {
  const result = await tool(run, 'lua-executor', { Target: 'client', Script: `
    Game.SetPausePlayer(Game.GetActivePlayer())
    local function try(...)
      local ok, value = pcall(Game.SetStrategistTactics, 0, 0, ...)
      return ok and "accepted" or tostring(value)
    end
    -- The beam selection is argument 9, after the handicap, the forced loop and the seat rows.
    local function beam(decoder, selection)
      local ok, first, second = pcall(Game.SetStrategistTactics, 0, 0, decoder, nil, nil, nil, false, nil, selection)
      return ok and tostring(first) .. " " .. tostring(second) or tostring(first)
    end
    local result = {
      try("outcome", nil, 2), try("row-outcome"), try("teacher"), try(""), try(nil, 8), try("greedy", nil, 1),
      try("outcome-beam", 2.5), try("outcome-beam", 0), try("outcome", nil, 0), try(2), try("outcome-beam", "8"),
      beam("outcome-beam", "quality"), beam("outcome-beam", "quality-diversity"), beam("outcome-beam", nil),
      beam(nil, "quality"), beam("greedy", "quality"), beam("sampled", "quality"), beam("outcome", "quality"),
      beam("outcome-beam", "diverse"), beam("outcome-beam", 1),
    }
    Game.SetPausePlayer(-1)
    return result
  ` });
  const onlyBeam = /tacticalBeamSelection is only for outcome-beam/;
  const expected = [/^accepted$/, /tacticalDecoder unknown decoder 'row-outcome'/, /tacticalDecoder unsupported decoder 'teacher'/,
    /tacticalDecoder unknown decoder ''/, /tacticalDecoder is required/, /tacticalTemperature is unavailable for greedy/,
    /tacticalCandidates must be/, /tacticalCandidates must be/, /tacticalTemperature must be/,
    /tacticalDecoder must be a string/, /tacticalCandidates must be a number/,
    /^true quality$/, /^true quality-diversity$/, /^true nil$/,
    /tacticalDecoder is required/, onlyBeam, onlyBeam, onlyBeam,
    /tacticalBeamSelection unknown mode 'diverse'/, /tacticalBeamSelection must be a string/];
  assert.equal(result.length, expected.length);
  expected.forEach((pattern, index) => assert.match(result[index], pattern));
  console.log('Decoder overrides:', result);
}

/** A gamecore without the selection ignores it, so the generated script must refuse its plain success. */
async function checkOldGamecore(run) {
  const { buildTacticsLua } = await import('../../vox-agents/dist/game/control-lua.js');
  for (const rows of [undefined, [{}, {}]]) {
    const script = buildTacticsLua({ tacticalDecoder: 'outcome-beam', tacticalBeamSelection: 'quality',
      playerDifficultyOverrides: !!rows, seatDifficulties: rows }, run.gameId);
    const success = rows ? rows.length : 'true';
    const [old, current] = await tool(run, 'lua-executor', { Target: 'client', Script: `
      local function apply(...)
        local results = { ... }
        local Game = { SetStrategistTactics = function() return unpack(results) end }
        local _, value = pcall(function() ${script} end)
        return tostring(value)
      end
      return { apply(${success}), apply(${success}, "quality") }
    ` });
    assert.match(old, /Update the Vox Deorum gamecore for tactical settings/);
    assert.equal(current, 'true');
    console.log('Older gamecore refused:', old);
  }
}

/** A typo stops the launcher during paused setup, before the game plays or takes any tactical setting. */
async function checkRefusedLaunch(config) {
  await writeFile(configFile, JSON.stringify({ ...config, game: { ...config.game, tacticalDecoder: 'outcme' } }));
  const refused = launchOwner(['--config', configName], 'pipe');
  let output = '';
  for (const stream of [refused.child.stdout, refused.child.stderr]) stream.on('data', chunk => { output += chunk; });
  const code = await Promise.race([refused.exited, delay(600_000, 'timeout', { ref: false })]);
  if (code === 'timeout') await stop(refused);
  assert.equal(code, 1, output.slice(-4000));
  assert.match(output, /tacticalDecoder unknown decoder 'outcme'/);
  const logs = (await readdir(join(refused.dir, 'tmp'), { recursive: true }))
    .filter(name => name.toLowerCase().endsWith('tacticalinference.log'));
  for (const name of logs) assert.doesNotMatch(await readFile(join(refused.dir, 'tmp', name), 'utf8'), / mode=\d/);
  console.log('Refused before play:', output.match(/tacticalDecoder unknown decoder 'outcme'/)[0]);
}

/** Exercise MCP's actual archive copier with the loaded game's private folders. */
async function verifyArchive(run, prefix, slot) {
  const previous = process.cwd();
  process.chdir(run.dir);
  Object.assign(process.env, {
    VD_INSTANCE_DIR: run.dir, DB_DOCUMENTS_PATH: join(run.dir, 'd'), VOX_RL_CAPTURE_ROOT: join(run.dir, 'rl'),
  });
  try {
    const { archiveGameData } = await import('../../mcp-server/dist/knowledge/helpers/archive.js');
    const result = await archiveGameData({
      gameId: run.gameId, experiment: 'check', hostPrefix: prefix,
      databasePath: join(run.dir, 'data', run.gameId + '.db'), telemetryRoot: join(run.dir, 'telemetry'),
      isLiveGame: async () => (await live(run)).prefix === prefix,
    });
    assert.ok(result);
    assert.ok((await readFile(slot.path)).equals(await readFile(result.savePath)), 'Archived a foreign save');
    console.log('Archive matched', slot.path, result.savePath);
  } finally {
    process.chdir(previous);
  }
}

/** Read both active handicap rows once per owner for tactical log expectations. */
async function tacticsData(run) {
  if (!run.tactics) {
    run.tactics = tool(run, 'lua-executor', { Target: 'client', Script: `
      local deity = GameInfo.HandicapInfos.HANDICAP_DEITY
      local prince = GameInfo.HandicapInfos.HANDICAP_PRINCE
      return { difficulty = GameInfo.HandicapInfos[Game.GetHandicapType()].Type,
        deityBranches = deity.TacticalSimMaxBranches, deityChoices = deity.TacticalSimMaxChoicesPerUnit,
        deityCompleted = deity.TacticalSimMaxCompletedPositions, princeBranches = prince.TacticalSimMaxBranches,
        princeChoices = prince.TacticalSimMaxChoicesPerUnit, princeCompleted = prince.TacticalSimMaxCompletedPositions }
    ` });
  }
  return run.tactics;
}

/** Compare the native helper's selection with the active mod data. */
async function expectedTactics(run, key, seat) {
  const data = await tacticsData(run);
  assert.equal(data.difficulty, 'HANDICAP_PRINCE');
  const row = key === 'HANDICAP_DEITY' ? 'deity' : 'prince';
  const limits = `branches=${data[row + 'Branches']} choices=${data[row + 'Choices']} completed=${data[row + 'Completed']}`;
  if (seat !== undefined) {
    const ai = seat === 0 ? 'HANDICAP_DEITY' : 'HANDICAP_PRINCE';
    return `seat=${seat} difficulty=${ai} search=${key} ${limits}`;
  }
  return `game=HANDICAP_PRINCE search=${key} ${limits} mode=3 mask=2`;
}

/** VP64 holds an exclusive lock on the current log until shutdown. */
async function checkTactics(temp, expected, count) {
  const logs = (await readdir(temp, { recursive: true })).filter(name => name.toLowerCase().endsWith('tacticalinference.log'));
  assert.equal(logs.length, count);
  const contents = await Promise.all(logs.map(name => readFile(join(temp, name), 'utf8')));
  for (const line of expected) {
    assert.ok(contents.every(log => log.includes(line)), line);
    console.log('Verified tactical settings:', line);
  }
}

let run, desktop, batch;
try {
  defaults = await occupyDefaults();
  console.log('Default listener identities:', defaults.original);
  const installed = await installedTextHashes();
  await mkdir(configDir, { recursive: true });
  const config = {
    name: checkId, type: 'strategist', autoPlay: true, repetition: 1,
    retention: { rlRecording: true },
    llmPlayers: {
      0: { strategist: 'none-strategist', difficulty: 'Deity', searchDifficulty: 'Prince' },
      1: { strategist: 'none-strategist', tacticalInference: true },
    },
    randomSeeds: { map: 12345, sync: 67890 },
    game: { difficulty: 'Prince', tacticalSearchDifficulty: 'Deity', tacticalDecoder: 'outcome', dllLogging: true,
      mapSize: 'Duel', mapScript: 'Assets\\Maps\\Continents.lua', cityStates: 0, speed: 'Quick' },
  };
  await writeFile(configFile, JSON.stringify(config, null, 2), { flag: 'wx' });
  desktop = launchOwner(['desktop']);
  await waitFor(desktop, 'desktop stand-in', 240_000, () => desktop.endpoints);
  run = launchOwner(['--config', configName]);
  const switched = await connect(run);
  // Compare real starting combat XP with both active handicap rows.
  const initial = await tool(run, 'lua-executor', { Target: 'client', Script: `
    local player = Players[0]
    for unit in player:Units() do
      if unit:IsCombatUnit() and unit:GetGameTurnCreated() == Game.GetStartTurn() then
        local base = GameInfo.HandicapInfos[player:GetHandicapType()].FreeXP
        -- Non-combat XP scales with speed. The result here is in hundredths.
        local scale = GameInfo.GameSpeeds[Game.GetGameSpeedType()].ExperiencePercent
        return { xp = unit:GetExperienceTimes100(),
          expected = scale * (base + GameInfo.HandicapInfos.HANDICAP_DEITY.AIFreeXP) }
      end
    end
  ` });
  assert.ok(initial?.expected > 0, 'Expected a starting combat unit with Deity bonus XP');
  assert.equal(initial.xp, initial.expected);
  console.log('Seat 0 starting XP (hundredths):', initial);
  const settings = await tool(run, 'get-game-settings', {});
  assert.equal(settings.MapType, 'Continents');
  console.log('Settings:', settings);
  const first = await live(run);
  await pairing(run);
  const later = await waitFor(run, 'later turn', 120_000, () => run.events.find(event => event.event === 'PlayerDoneTurn' && event.turn > switched.turn + 1));
  const advanced = await live(run);
  assert.ok(advanced.turn >= later.turn);
  console.log('Advanced:', { gameId: run.gameId, initialTurn: switched.turn, eventTurn: later.turn, liveTurn: advanced.turn });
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
  await privateState(run, first.prefix, 2);
  const deity = await expectedTactics(run, 'HANDICAP_DEITY');
  await waitFor(run, 'play after recovery', 120_000, () => run.events.some(event =>
    event.event === 'PlayerDoneTurn' && event.turn > recovered.turn));
  console.log('Recovered same game:', recovered);
  const seat0 = await expectedTactics(run, 'HANDICAP_PRINCE', 0);
  const seat1 = await expectedTactics(run, 'HANDICAP_DEITY', 1);
  const seed = await checkpoint(run, first.prefix);
  const normalDir = run.dir;
  await stop(run);
  run = undefined;
  await checkTactics(join(normalDir, 'tmp'), [deity, seat0, seat1], 2);

  delete config.llmPlayers[0];
  delete config.game.tacticalSearchDifficulty;
  // A loaded game has already assigned seats. Only a new game can override a seat's tactics.
  delete config.llmPlayers[1].tacticalInference;
  config.retention = { logs: true };
  await writeFile(configFile, JSON.stringify(config));
  run = launchOwner(['--config', configName, '--load', seed.path]);
  await connect(run);
  await pairing(run);
  assert.equal(run.gameId, gameId);
  const loaded = await live(run);
  const privateCopy = join(run.dir, 'd', 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves/single', seed.path.split(/[\\/]/).at(-1));
  assert.ok((await readFile(privateCopy)).equals(await readFile(seed.path)));
  await waitFor(run, 'loaded checkpoint', 120_000, () => checkpoint(run, loaded.prefix));
  await bridge(run, '/external/pause', 'POST');
  await delay(2000);
  const interrupted = await live(run);
  const slot = await checkpoint(run, loaded.prefix);
  config.llmPlayers[1].tacticalInference = true;
  await writeFile(configFile, JSON.stringify(config));
  batch = launchOwner(['--config', configName]);
  await connect(batch);
  await pairing(batch);
  const other = await live(batch);
  assert.notEqual(batch.gameId, gameId);
  for (const field of ['dashboard', 'bridge', 'mcp', 'eventPipe', 'gamepipe']) {
    assert.equal(new Set([desktop, run, batch].map(item => item.endpoints[field])).size, 3, field);
  }
  const newer = await waitFor(batch, 'newer competing save', 120_000, async () => {
    const candidate = await checkpoint(batch, other.prefix);
    return candidate?.time > slot.time && candidate;
  });
  console.log('Loaded', privateCopy, 'competing save', newer);
  await verifyArchive(run, loaded.prefix, slot);
  const before = run.endpoints;
  const shutdown = await fetch(before.bridge + '/shutdown', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert.ok(shutdown.ok);
  await waitFor(run, 'Bridge replacement', 120_000, () => run.endpoints !== before);
  assert.equal(run.endpoints.mcp, before.mcp);
  const stats = await waitFor(run, 'reconnected game and MCP subscription', 120_000, async () => {
    const current = await bridge(run, '/stats').catch(() => null);
    return current?.dll?.connected && current.eventPipe?.clients > 0 ? current : null;
  });
  assertPairing(run, stats);
  assert.equal((await live(run)).prefix, loaded.prefix);
  await bridge(run, '/external/resume', 'POST');
  await waitFor(run, 'turn after Bridge recovery', 120_000, () => run.events.some(event =>
    event.event === 'PlayerDoneTurn' && event.turn > interrupted.turn));
  console.log('After Bridge replacement:', interrupted, await live(run));
  await stop(run);
  run = undefined;
  assert.equal((await live(batch)).prefix, other.prefix);
  const prince = await expectedTactics(batch, 'HANDICAP_PRINCE');
  // Trigger victory in B without waiting for a full Duel. The normal batch must publish and exit.
  const observed = processTree(batch.child.pid);
  await tool(batch, 'lua-executor', { Target: 'client', Script: `
    assert(VoxDeorumHost == "${other.prefix}")
    Game.SetWinner(Players[0]:GetTeam(), GameInfoTypes.VICTORY_DOMINATION)
    return true
  ` });
  await batch.client.close();
  assert.equal(await Promise.race([batch.exited, delay(600_000, 'timeout', { ref: false })]), 0);
  await processesGone(observed);
  const archive = join(root, 'mcp-server', 'archive', checkId);
  const summary = JSON.parse(await readFile(join(archive, batch.gameId + '.json'), 'utf8'));
  assert.equal(summary.gameID, batch.gameId);
  assert.equal(summary.outcome.winner, 0);
  await checkTactics(join(archive, batch.gameId + '-logs'), [prince], 1);
  console.log('Completed batch exit 0:', summary.gameID);
  batch = undefined;
  assert.equal(desktop.child.exitCode, null);
  await bridge(desktop, '/stats');
  await stop(desktop);
  desktop = undefined;

  run = launchOwner(['--config', configName]);
  await connect(run);
  await pairing(run);
  await checkOverrides(run);
  await checkOldGamecore(run);
  await stop(run, true);
  run = undefined;
  await checkRefusedLaunch(config);
  assert.deepEqual(defaultOwners(), defaults.original);
  assert.deepEqual(await installedTextHashes(), installed);
  assert.equal(defaults.requests, 0);
  console.log('PASS: isolated live game, recovery and cleanup; defaults and installed text unchanged.');
} finally {
  for (const owner of [run, batch, desktop]) if (owner) await stop(owner).catch(error => { console.error('Cleanup:', error); process.exitCode = 1; });
  await rm(configFile, { force: true });
  defaults?.close();
}
