/** Windows launch storage. Safe to import before configuration and logging. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ChildProcess } from 'node:child_process';

/** Top-level copies VP64 never uses for diagnostics. */
export const copiedRunFiles = /^(game|cache|Civ5DebugDatabase\.db.*|Localization-Merged\.db.*)$/i;

/** Create the environment to apply before importing Vox Agents and starting its services. */
export function createInstance(install: string, headless: boolean) {
  const parent = resolve(install, 'temp', 'instances');
  mkdirSync(parent, { recursive: true });
  const prefix = join(parent, '/');
  // Reserve 151 characters for host, campaign and RL baseline filenames.
  if (headless && prefix.length + 6 + 151 > 259) throw new Error(`Shorten the installation path for VP64 saves and captures: ${install}`);
  const root = mkdtempSync(prefix);
  if (process.env.VD_TEST_RUN === '1') writeFileSync(join(root, 'test-run'), '');
  const tmp = join(root, 'tmp');
  const env: NodeJS.ProcessEnv = { VD_INSTANCE_DIR: root, TEMP: tmp, TMP: tmp };
  const folders = ['tmp', 'data', 'telemetry', 'vox-agents/logs', 'bridge-service/logs', 'mcp-server/logs'];
  if (headless) {
    env.DB_DOCUMENTS_PATH = join(root, 'd');
    env.DB_GAME_DATA_PATH = join(root, 'runs');
    env.VOX_RL_CAPTURE_ROOT = join(root, 'rl');
    folders.push('runs', 'rl', "d/My Games/Sid Meier's Civilization 5/ModdedSaves/single/auto");
  }
  for (const folder of folders) {
    const dir = join(root, folder);
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, '.probe');
    writeFileSync(probe, '');
    rmSync(probe);
  }
  writeFileSync(join(root, 'owner'), String(process.pid));
  return { root, env };
}

/** Leave an unknown writer marker if the owner dies between spawning a child and recording its PID. */
export function spawnWriter<T extends ChildProcess>(spawn: () => T): T {
  const root = process.env.VD_INSTANCE_DIR;
  if (!root) return spawn();
  const marker = join(root, 'starting');
  writeFileSync(marker, '', { flag: 'wx' });
  let child: T;
  try { child = spawn(); }
  catch (error) {
    rmSync(marker);
    throw error;
  }
  // Even on a disk error the owner needs the handle for shutdown. Leave the marker on failure.
  try {
    if (child.pid) writeFileSync(join(root, 'child-' + child.pid), String(child.pid));
    rmSync(marker);
  } catch { /* Cleanup must skip uncertain launches. */ }
  return child;
}

/** Treat inaccessible or reused PIDs as live. */
function gone(file: string): boolean {
  const pid = Number(readFileSync(file, 'utf8'));
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

/** Call only after writers stop. Keep saves, databases, recordings, failed publications and diagnostics. */
export function finishInstance(root: string) {
  renameSync(join(root, 'owner'), join(root, 'inactive'));
  rmSync(join(root, 'runs'), { recursive: true, force: true });
  // VP64 can leave diagnostics and retained game logs in vd-* directories.
  const tmp = join(root, 'tmp');
  for (const entry of readdirSync(tmp, { withFileTypes: true })) {
    const file = join(tmp, entry.name);
    if (entry.isDirectory() && entry.name.startsWith('vd-')) {
      for (const name of readdirSync(file)) {
        if (copiedRunFiles.test(name)) rmSync(join(file, name), { recursive: true, force: true });
      }
    } else rmSync(file, { recursive: true, force: true });
  }
  return root;
}

/** Skip cleanup while any child may still be writing. */
export function finishStoppedInstance(root: string) {
  const files = readdirSync(root);
  if (files.includes('starting') || files.some(f => f.startsWith('child-') && !gone(join(root, f)))) return;
  return finishInstance(root);
}

/** Reclaim only positively abandoned siblings. Return paths with surviving recovery files. */
export function reclaimInstances(install: string): string[] {
  const parent = resolve(install, 'temp', 'instances');
  if (!existsSync(parent)) return [];
  const recovered: string[] = [];
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const root = join(parent, entry.name);
    try {
      if (!gone(join(root, 'owner'))) continue;
      if (finishStoppedInstance(root)) recovered.push(root);
    } catch { /* Missing evidence or another launch already claimed cleanup. */ }
  }
  return recovered;
}
