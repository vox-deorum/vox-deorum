/**
 * Manual round snapshot probe, alongside normal MCP.
 *
 * node scripts/tests/event-capture-probe.mjs --rounds 5 --stall 10
 * node scripts/tests/event-capture-probe.mjs --fail --rounds 2
 *
 * Use --bridge and --pipe for a non-default bridge. --mode selects a one-round
 * fault from event-capture-probe.lua. The allocation and serialization modes
 * need the game started with VOX_DEORUM_CAPTURE_FAULT set to the same word,
 * which fails the first capture after each game load that returns a value.
 * --timing omits hashing, --no-capture records baseline round times, --trace
 * logs neighboring IDs, and --split-check checks the rejected client
 * registration on split VP64.
 *
 * After each (re)connect, rounds may carry an older capture until one carries
 * the new registration. From then on a round without it fails the run.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({ options: {
  bridge: { type: 'string', default: 'http://127.0.0.1:5000' },
  pipe: { type: 'string', default: 'vox-deorum-events' },
  rounds: { type: 'string', default: '5' },
  stall: { type: 'string', default: '0' },
  mode: { type: 'string', default: 'normal' },
  fail: { type: 'boolean' },
  oversize: { type: 'boolean' },
  timing: { type: 'boolean' },
  'no-capture': { type: 'boolean' },
  'split-check': { type: 'boolean' },
  trace: { type: 'boolean' },
} });
const mode = args.fail ? 'fail' : args.oversize ? 'oversize' : args.mode;
assert(/^[a-z-]+$/.test(mode));
const targetRounds = Number(args.rounds);
const stallSeconds = Number(args.stall);
assert(Number.isSafeInteger(targetRounds) && targetRounds > 0);
assert(Number.isFinite(stallSeconds) && stallSeconds >= 0);
const delimiter = '!@#$%^!';
const name = '!CaptureGameEvent.PlayerDoneTurn';
const splitRejection = 'Event captures must be registered in gameplay Lua';
const pipePath = process.platform === 'win32' ? `\\\\.\\pipe\\tmp-app.${args.pipe}` : `/tmp/app.${args.pipe}`;
const run = randomUUID();
let stopped = false;
let socket;
let registration = Promise.resolve();
let marker;
let pendingMarker;
let confirmed = false; // A round carried the current marker since the last (re)connect
let previousID;
let lastRoundTime;
let rounds = 0;
let aiTurns = 0;
let stalled = false;
let faultPending = mode !== 'normal';
let peakMemory = 0;
const sizes = [];
const roundTimes = [];
let exitCode = 0;

/** Read an MCP script without changing its production registration. */
function readLua(file) {
  return readFile(new URL(`../../mcp-server/lua/${file}.lua`, import.meta.url), 'utf8');
}

const summary = await readLua('get-player-summary');
assert(summary.includes('Game.RegisterFunction("${Name}", function(${Arguments})'));
const playerReader = summary
  .replace('Game.RegisterFunction("${Name}", function(${Arguments})', 'return function()')
  .replace(/end\)\s*return true\s*$/, 'end');
assert(!playerReader.includes('Game.RegisterFunction('));
const readers = [
  `local readPlayers = (function()\n${playerReader}\nend)()`,
  `local function readCities()\n${await readLua('get-city-information')}\nend`,
  `local function readOptions(requestedPlayerID)\n${await readLua('get-player-options')}\nend`,
  `local function readVictory()\n${await readLua('get-victory-progress')}\nend`,
].join('\n');
const template = await readFile(new URL('./event-capture-probe.lua', import.meta.url), 'utf8');

/** Execute a script in the named Lua context and return the DLL's response. */
async function execute(script, target = 'gameplay') {
  const response = await fetch(`${args.bridge}/lua/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ script, target }),
    signal: AbortSignal.timeout(600000),
  });
  assert(response.ok, `Lua execute HTTP ${response.status}`);
  return response.json();
}

/** End the run with a failure; the finally block still unregisters the capture. */
function failRun(message) {
  console.error(message);
  exitCode = 1;
  stopped = true;
  socket?.destroy();
}

/** Register after each DLL connection; a new marker distinguishes a replacement. */
function register() {
  if (args['no-capture'] || stopped) return;
  confirmed = false;
  registration = registration.catch(() => undefined).then(async () => {
    if (stopped) return;
    const next = randomUUID();
    pendingMarker = next;
    const script = template.replace('${Readers}', () => readers)
      .replace('${Marker}', next).replace('${Mode}', mode);
    const result = await execute(script);
    assert(result.success && result.result === next, `Registration failed: ${result.error?.message}`);
    marker = next;
    pendingMarker = undefined;
    faultPending = mode !== 'normal';
    console.log(JSON.stringify({ run, registration: marker }));
    if (args['split-check']) {
      let rejected;
      try {
        rejected = await execute(`Game.RegisterFunction("${name}", function() return "wrong VM" end)`, 'client');
      } catch (error) {
        failRun(`Split check could not run: ${error.message}`);
        return;
      }
      // A client function may now own the capture; cleanup still unregisters it.
      const { code, message } = rejected.error ?? {};
      if (rejected.success) failRun('Split check failed: a client capture registration succeeded');
      // A timeout or disconnect is not evidence that the gameplay-owner check ran.
      else if (code !== 'LUA_EXECUTION_ERROR' || !message?.includes(splitRejection))
        failRun(`Split check did not reach the owner check: ${code} ${message?.slice(0, 200)}`);
      else console.log(JSON.stringify({ run, splitCheck: 'rejected', error: message.slice(0, 200) }));
    }
  }).catch(error => {
    pendingMarker = undefined;
    console.error('Registration:', error.message);
  });
}

/** Empty Lua tables encode as objects. Accept only that special case as an empty list. */
function rows(value) {
  if (Array.isArray(value)) return value;
  assert(value && Object.keys(value).length === 0, 'Expected a list');
  return [];
}

/** Stable content digest for comparing the probe and MCP event listener. */
function digest(value) {
  const canonical = JSON.stringify(value, (_, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v))
      return Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]]));
    return v;
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** The exact values of the first eight probe numbers, which no floating-point setting changes. */
const exactNumbers = [-0.5, 2 ** 53, 2 ** 53 + 2, -(2 ** 53 + 2),
  Number.MAX_VALUE, -Number.MAX_VALUE, 2 ** -1022, Number.MIN_VALUE];

/** Check that every probe number arrived as the same double that Lua wrote as exact text. */
function checkNumbers(numbers) {
  const list = rows(numbers);
  assert.deepEqual(list.slice(0, exactNumbers.length).map(number => number.Value), exactNumbers);
  for (const { Value, Text } of list)
    assert(Number.isFinite(Value) && Value === Number(Text), `Number changed in transit: ${Text} arrived as ${Value}`);
}

/** Validate all four reads against independent capture-time game identities. */
function checkSnapshot(snapshot, event) {
  assert.equal(snapshot.Turn, Math.floor(event.id / 1000000));
  const players = rows(snapshot.Players);
  const cities = rows(snapshot.Cities);
  const options = rows(snapshot.Options);
  const checks = snapshot.Checks;
  assert.deepEqual(players.map(player => player.Key), rows(checks.Players));
  assert.deepEqual(options.map(player => player.PlayerID), rows(checks.Majors));
  const cityKey = city => `${city.Key}:${city.X}:${city.Y}`;
  assert.deepEqual(cities.map(cityKey).sort(), rows(checks.Cities).map(cityKey).sort());
  assert.equal(cities.reduce((sum, city) => sum + city.Population, 0), checks.Population);
  assert.equal(players.reduce((sum, player) => sum + player.Population, 0), checks.PlayerPopulation);
  assert(rows(snapshot.Victory).length === 1);
  for (const player of options) {
    assert(player.Technologies && player.EconomicStrategies && player.MilitaryStrategies);
  }
  checkNumbers(snapshot.Numbers);
  return { players: players.length, cities: cities.length, majors: options.length, population: checks.Population };
}

/** Verify the first injected result, without confusing false with absence. */
function checkFault(event) {
  const expected = ['oversize', 'pool'].includes(mode) ? 'SNAPSHOT_TOO_LARGE' :
    ['fail', 'cycle', 'depth', 'unsupported', 'metatable', 'collision', 'invalid-string',
      'allocation', 'serialization'].includes(mode) ? 'CAPTURE_FAILED' : undefined;
  if (expected) {
    assert.equal(event.snapshotError?.code, expected);
    assert.equal(Object.hasOwn(event, 'snapshot'), false);
    assert(Buffer.byteLength(event.snapshotError.message) <= 256);
  } else {
    assert.equal(Object.hasOwn(event, 'snapshotError'), false);
    if (mode === 'nil') assert.equal(Object.hasOwn(event, 'snapshot'), false);
    else if (mode === 'false') assert.equal(event.snapshot, false);
    else if (mode === 'boundary') assert.equal(Buffer.byteLength(JSON.stringify(event.snapshot)), 16 * 1024 * 1024);
    else if (mode === 'delimiter') assert.deepEqual(event.snapshot, { [delimiter]: delimiter + '@#$%^! café' });
    else assert.fail(`Unknown fault mode ${mode}`);
  }
  console.log(JSON.stringify({ run, id: event.id, verifiedFault: mode }));
}

/** Observe ordered game events and count rounds; stop after the requested successes. */
function observe(raw, source) {
  if (stopped || source !== socket || !raw.trim()) return;
  const event = JSON.parse(raw);
  if (event.type === 'dll_status') {
    previousID = undefined;
    lastRoundTime = undefined;
    confirmed = false;
    if (event.payload.connected) register();
    return;
  }
  if (typeof event.id !== 'number') return;
  if (args.trace) console.log(JSON.stringify({ run, id: event.id, type: event.type }));
  if (previousID !== undefined) assert(event.id > previousID, `Out of order: ${previousID}, ${event.id}`);
  previousID = event.id;
  if (event.type !== 'PlayerDoneTurn') return;
  if (event.payload.PlayerID !== 63) {
    aiTurns++;
    return;
  }
  const now = performance.now();
  if (lastRoundTime !== undefined) roundTimes.push(now - lastRoundTime);
  lastRoundTime = now;
  if (!args['no-capture']) {
    if (!marker || pendingMarker) return;
    if (faultPending) {
      checkFault(event);
      faultPending = false;
      return;
    }
    if (event.snapshot?.Marker !== marker) {
      // Rounds queued before the new registration took effect may carry an older capture or
      // none. Once the current marker has arrived, every later round on this run must carry it.
      const outcome = event.snapshotError ? `${event.snapshotError.code}: ${event.snapshotError.message}` :
        event.snapshot === undefined ? 'no snapshot' : `marker ${event.snapshot?.Marker ?? null}`;
      assert(!confirmed, `Round ${event.id} lost its capture: ${outcome}`);
      console.log(JSON.stringify({ run, id: event.id, oldRegistration: event.snapshot?.Marker ?? null }));
      return;
    }
    assert.equal(event.snapshotError, undefined);
    const counts = checkSnapshot(event.snapshot, event);
    confirmed = true;
    const bytes = Buffer.byteLength(JSON.stringify(event.snapshot));
    sizes.push(bytes);
    console.log(JSON.stringify({ run, id: event.id, turn: event.snapshot.Turn, ...counts,
      bytes, wireBytes: Buffer.byteLength(raw), digest: args.timing ? undefined : digest(event.snapshot) }));
  }
  peakMemory = Math.max(peakMemory, process.memoryUsage().rss);
  rounds++;
  if (rounds >= targetRounds) stopped = true;
  else if (!stalled && stallSeconds) {
    stalled = true;
    source.pause();
    console.log(`Stalling this subscriber for ${stallSeconds} seconds`);
    setTimeout(() => source.resume(), stallSeconds * 1000).unref();
  }
}

/** Consume one connection with bounded delimiter overlap and incremental UTF-8 decoding. */
async function connect() {
  const source = net.createConnection(pipePath);
  socket = source;
  source.setEncoding('utf8');
  let parts = [];
  let tail = '';
  previousID = undefined;
  source.on('connect', register);
  source.on('data', chunk => {
    try {
      const input = tail + chunk;
      let start = 0;
      let index;
      while ((index = input.indexOf(delimiter, start)) !== -1) {
        parts.push(input.slice(start, index));
        observe(parts.join(''), source);
        parts = [];
        start = index + delimiter.length;
      }
      const split = Math.max(start, input.length - delimiter.length + 1);
      if (split > start) parts.push(input.slice(start, split));
      tail = input.slice(split);
    } catch (error) {
      failRun(error.message);
    }
    if (stopped) source.destroy();
  });
  source.on('error', error => console.error('Event pipe:', error.message));
  await new Promise(resolve => source.once('close', resolve));
  if (socket === source) socket = undefined;
}

/** Unregister even if the transport was interrupted during the run. */
async function cleanup() {
  if (args['no-capture']) return;
  await registration;
  for (;;) {
    try {
      const response = await execute(`Game.UnregisterFunction("${name}"); return true`);
      if (response.success) return;
      console.error('Waiting to unregister:', response.error?.message);
    } catch (error) {
      console.error('Waiting to unregister:', error.message);
    }
    await sleep(1000);
  }
}

process.on('SIGINT', () => {
  stopped = true;
  socket?.destroy();
});
try {
  while (!stopped) {
    await connect();
    if (!stopped) await sleep(1000);
  }
} finally {
  await cleanup();
  sizes.sort((a, b) => a - b);
  console.log(JSON.stringify({ run, rounds, aiTurns, peakMemory, min: sizes[0],
    median: sizes[Math.floor(sizes.length / 2)], max: sizes.at(-1), roundTimes }));
  process.exitCode = exitCode;
}
