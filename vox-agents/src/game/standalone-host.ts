import { spawn, type ChildProcess } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { RandomSeedsConfig } from '../types/config.js';
import { createLogger } from '../utils/logger.js';
import { getStandaloneFolders, prepareStandalone } from './standalone-config.js';

const logger = createLogger('StandaloneHost');

/** VP64 publishes numbered slots atomically. Never resume a temporary file or frozen victory. */
async function newestSave(directory: string, prefix?: string): Promise<string | undefined> {
  let latest: string | undefined;
  let newest = -Infinity;
  const files = await readdir(directory, { withFileTypes: true, recursive: !prefix });
  const victories = new Set(files.filter(entry => entry.isFile() && /^VD-.+-Victory\.Civ5Save$/i.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name).toLowerCase()));
  for (const entry of files) {
    if (!entry.isFile()) continue;
    if (prefix) {
      if (!entry.name.startsWith(prefix) || !/^-\d+\.Civ5Save$/.test(entry.name.slice(prefix.length))) continue;
    } else if (!/\.Civ5Save$/i.test(entry.name) || /-Victory\.Civ5Save$/i.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    if (!prefix && victories.has(path.toLowerCase().replace(/-\d+\.civ5save$/, '-victory.civ5save'))) continue;
    const { size, mtimeMs } = await stat(path);
    if (size && mtimeMs > newest) {
      newest = mtimeMs;
      latest = path;
    }
  }
  return latest;
}

/** Keep crash diagnostics in place while removing private databases and copied assets. */
async function cleanup(runDir: string, crashed = false): Promise<void> {
  try {
    if (crashed) {
      const files = await readdir(runDir);
      const diagnostics = /^(logs|.+\.(log|dmp))$/i;
      if (files.some(name => diagnostics.test(name))) {
        logger.warn(`VP64 exited unexpectedly. Diagnostics: ${runDir}`);
        for (const name of files) {
          if (!diagnostics.test(name)) {
            await rm(join(runDir, name), { recursive: true, force: true, maxRetries: 3 });
          }
        }
        return;
      }
    }
    await rm(runDir, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    logger.warn(`Cannot clean up ${runDir}`, error);
  }
}

/** Keep model credentials out of the game and recordings outside the disposable run directory. */
function gameEnvironment(userDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    VOX_RL_CAPTURE_ROOT: process.env.VOX_RL_CAPTURE_ROOT
      ? resolve(process.env.VOX_RL_CAPTURE_ROOT) : join(userDir, 'VoxDeorumRL'),
    VOX_DEORUM_PIPE_NAME: process.env.gamepipe_ID || process.env.VOX_DEORUM_PIPE_NAME,
    VOX_DEORUM_TCP_PORT: process.env.gamepipe_TCP_PORT || process.env.VOX_DEORUM_TCP_PORT,
  };
  for (const key of ['COMSPEC', 'PATHEXT', 'PATH', 'SystemDrive', 'SystemRoot', 'TEMP', 'TMP', 'windir',
    'VOX_RL_CAPTURE', 'VOX_RL_CAPTURE_PLAYERS', 'VOX_RL_CAPTURE_TIMINGS', 'VOX_RL_DANGER_TRACE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/** Own a single game across process restarts. Only an explicit --load may select another game's save. */
export class StandaloneHost {
  readonly prefix = `VD-${randomUUID()}`;
  private child?: ChildProcess;
  private exited = Promise.resolve();
  private initialSave?: string;
  private gameSeeds?: Required<RandomSeedsConfig>;
  private autosaveDir?: string;
  private launched = false;
  private closing = false;
  private readonly callbacks = new Set<(code: number | null) => void>();

  /** Notify the session of unexpected exits and watchdog kills. */
  onGameExit(callback: (code: number | null) => void): void {
    this.callbacks.add(callback);
  }

  /** Distinguish an interrupted fresh start from a game with an owned recovery slot. */
  async hasCheckpoint(): Promise<boolean> {
    return !!this.autosaveDir && !!await newestSave(this.autosaveDir, this.prefix);
  }

  /** Launch VP64 directly; MCP handles game readiness once the server connects. */
  async startGame(luaName: string, playerCount?: number, _visualMode?: boolean,
    seeds?: RandomSeedsConfig, mapScript?: string): Promise<boolean> {
    if (this.child || this.closing) return false;
    const { userDir } = await getStandaloneFolders();
    const saveDir = join(userDir, 'ModdedSaves', 'single');
    const autosaveDir = join(saveDir, 'auto');
    await mkdir(autosaveDir, { recursive: true });
    this.autosaveDir = autosaveDir;
    let loadSave: string | undefined;
    if (this.launched) {
      loadSave = await newestSave(autosaveDir, this.prefix) ?? this.initialSave;
    } else if (luaName === 'LoadGame.lua') {
      this.initialSave = loadSave = await newestSave(saveDir);
    }
    if (!loadSave && luaName !== 'StartGame.lua') {
      throw new Error(`No completed ${this.launched ? this.prefix : 'Civ V'} checkpoint in ${this.launched ? autosaveDir : saveDir}`);
    }
    if (!loadSave) {
      this.gameSeeds ??= {
        map: seeds?.map ?? randomInt(1, 0x100000000),
        sync: seeds?.sync ?? randomInt(1, 0x100000000),
      };
    }

    const runDir = await mkdtemp(join(tmpdir(), 'vd-'));
    let spawned = false;
    try {
      const { executable, configPath } = await prepareStandalone({
        runDir, playerCount, seeds: this.gameSeeds, mapScript, loadSave, autosaveDir, prefix: this.prefix,
      });
      if (this.closing) return false;
      logger.info(`Starting VP64 in ${runDir}`, { loadSave, prefix: this.prefix });
      const child = spawn(executable, ['--config', configPath], {
        cwd: runDir, env: gameEnvironment(userDir), windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
      });
      spawned = true;
      this.child = child;
      this.exited = new Promise(done => {
        child.once('close', code => {
          this.child = undefined;
          done();
          void cleanup(runDir, !this.closing || code !== 0);
          if (!this.closing && child.pid !== undefined) {
            for (const callback of this.callbacks) callback(code);
          }
        });
      });
      child.on('error', error => logger.error('VP64 child process error', error));
      await once(child, 'spawn');
      this.launched = true;
      return true;
    } finally {
      if (!spawned) await cleanup(runDir);
    }
  }

  /** Kill only the supervised process, keeping crash recovery enabled during play. */
  async killGame(): Promise<boolean> {
    const child = this.child;
    if (!child) return true;
    if (!child.kill()) return false;
    await Promise.race([this.exited, delay(5000, undefined, { ref: false })]);
    return this.child !== child;
  }

  /** A close request can lose its IPC reply. The child exit is authoritative. */
  async close(requestClose: () => Promise<unknown>): Promise<void> {
    this.closing = true;
    const child = this.child;
    if (!child) return;
    void Promise.resolve().then(requestClose).catch(error => logger.debug('VP64 close request disconnected', error));
    await Promise.race([this.exited, delay(10000, undefined, { ref: false })]);
    if (this.child === child && !await this.killGame()) throw new Error('VP64 failed to exit');
  }

  /** Detach session callbacks after shutdown. */
  destroy(): void {
    this.closing = true;
    this.callbacks.clear();
  }
}
