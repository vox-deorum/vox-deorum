/** Helpers shared by the isolated launcher checks: default-port listeners, process identity and player launches. */
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** Get the owner PIDs of listeners on a port without connecting to them. */
export function owners(port) {
  return execFileSync('netstat.exe', ['-ano', '-p', 'tcp'], { encoding: 'utf8' }).split(/\r?\n/)
    .map(line => line.match(new RegExp('^\\s*TCP\\s+\\S+:' + port + '\\s+\\S+\\s+LISTENING\\s+(\\d+)\\s*$')))
    .filter(Boolean).map(match => Number(match[1])).sort();
}

/** The listener PIDs and start times on the default ports, 4000 and 5000. */
export function defaultOwners() {
  const ports = [owners(4000), owners(5000)];
  const processes = snapshot();
  return ports.map(pids => pids.map(pid => {
    const process = processes.find(p => p.ProcessId === pid);
    assert.ok(process && Number.isFinite(process.created), `Cannot identify default listener PID ${pid}`);
    return { pid, created: process.created };
  }));
}

/**
 * Hold each default port that is free with a local listener, so a run that falls back to a default port fails.
 * A port someone else already holds is only observed, never connected to. `requests` counts what the check's own
 * listeners received, and `original` holds the listener identities to compare after the runs.
 */
export async function occupyDefaults() {
  const servers = [];
  const defaults = { requests: 0, original: [], close: () => servers.forEach(server => server.close()) };
  for (const port of [4000, 5000]) {
    if (owners(port).length) continue;
    const server = createServer((req, res) => {
      defaults.requests++;
      res.end('default fixture');
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    servers.push(server);
  }
  defaults.original = defaultOwners();
  return defaults;
}

/** List all processes with their creation time in milliseconds. */
export function snapshot() {
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate,Name | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })).map(p => ({ ...p, created: Number(/\d+/.exec(p.CreationDate ?? '')?.[0]) }));
}

/**
 * Capture a process and its descendants with their start times, for teardown evidence without killing by image name.
 * A child must start after its parent: an older process whose exited parent's PID was reused is not ours.
 */
export function processTree(pid) {
  const all = snapshot();
  const created = new Map(all.filter(p => p.ProcessId === pid).map(p => [p.ProcessId, p.created]));
  for (let changed = true; changed;) {
    changed = false;
    for (const p of all) {
      if (!created.has(p.ProcessId) && created.has(p.ParentProcessId) && p.created >= created.get(p.ParentProcessId)) {
        created.set(p.ProcessId, p.created);
        changed = true;
      }
    }
  }
  return all.filter(p => created.has(p.ProcessId));
}

/** Wait until every observed process, matched by PID and start time, has exited. */
export async function processesGone(observed, ms = 10_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const now = snapshot();
    const remaining = observed.filter(o => now.some(p => p.ProcessId === o.ProcessId && p.created === o.created));
    if (!remaining.length) return;
    assert.ok(Date.now() < deadline, 'Processes remain: ' + JSON.stringify(remaining));
    await delay(500);
  }
}

/** Retain the actual owner handle. Never discover or kill a launcher by PID. */
export function launchOwner(args, output = 'inherit') {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(VD_(?!GAMEDATA_MODS$)|VOX_|FIXTURE_|BRIDGE_|MCP_|TEST_|DB_|gamepipe_|EVENTPIPE_|PORT$|HOST$|WEBUI_PORT$|USE_MOCK$)/i.test(key)) delete env[key];
  }
  env.CI = '1';
  env.VD_TEST_RUN = '1';
  env.gamepipe_ID = 'fixture_' + process.pid;
  env.VOX_RL_CAPTURE_PLAYERS = '0,1';
  const child = fork(join(import.meta.dirname, 'check-owner.mjs'), args, {
    env, windowsHide: true, stdio: ['ignore', output, output, 'ipc'],
  });
  const run = { child, exited: new Promise(resolve => child.once('exit', resolve)), disconnected: false, events: [] };
  child.on('message', message => {
    Object.assign(run, message);
    console.log('Owner', child.pid, message);
  });
  return run;
}

/** Give normal session teardown its deadline, then stop this handle alone. */
export async function stopOwner(run) {
  if (run.child.connected) run.child.send('stop');
  if (await Promise.race([run.exited.then(() => false), delay(210_000, true, { ref: false })])) {
    run.child.kill();
    await run.exited;
    throw new Error('Graceful shutdown exceeded its bound');
  }
  return run.exited;
}
