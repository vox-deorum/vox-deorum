import { spawnWriter } from './instance.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { RandomSeedsConfig } from '../types/config.js';
import { createLogger } from '../utils/logger.js';
import { getStandaloneFolders, prepareStandalone, readSaveMods, type StandaloneGameData } from './standalone-config.js';
import type { ResolvedGameSettings } from './game-settings.js';
import { copiedRunFiles, type ResolvedRetention } from './retention.js';
import { isPortable, launcherOwnershipKey, portableLayout } from '../portable/layout.js';
import { loadShippedBuild, shippedBuildFix } from '../portable/validate.js';
import { ensureGameData, GameDataError, snapshotFiles, snapshotGameAssets } from '../gamedata/store.js';
import { modSelectionSetting } from '../gamedata/inputs.js';
import { stopWinePrefix, toWindowsPaths, wineCommandTimeoutMs, wineEnvironment } from '../portable/wine.js';

const logger = createLogger('StandaloneHost');

/**
 * Wine games run one at a time across hosts and repetitions. A start holds this slot from
 * before it prepares the game until that game's prefix is confirmed empty.
 */
let gameSlot: Promise<void> = Promise.resolve();

/** Set when a Wine game could not be confirmed stopped; no host in this process may start another. */
let stopFailure: Error | undefined;

/** Wait for every earlier Wine game to stop, then return the release for this one. */
function claimGameSlot(): Promise<() => void> {
  const previous = gameSlot;
  let release!: () => void;
  gameSlot = new Promise(done => { release = done; });
  return previous.then(() => release);
}

/** One Wine game and the single prefix stop that every caller shares. */
interface WineGame {
  env: NodeJS.ProcessEnv;
  stopped?: Promise<void>;
}

/** Stop the game's prefix once; the watchdog, close request and wrapper exit all await this same operation. */
function stopWineGame(game: WineGame): Promise<void> {
  game.stopped ??= stopWinePrefix(game.env).catch((error: unknown) => {
    stopFailure ??= new Error(`Cannot confirm that the Wine game stopped: ${error instanceof Error ? error.message : String(error)}`);
    logger.error(stopFailure.message);
    throw stopFailure;
  });
  return game.stopped;
}

/** Called when the game exits on its own or after a kill. An error means the session must stop. */
export type GameExitCallback = (code: number | null, error?: Error) => void;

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

/** Select once from the desktop profile and closed instances, then preserve a private original. */
export async function copyInitialSave(root: string, saveDir: string, requested?: string): Promise<string> {
  let source = requested && resolve(requested);
  if (!source) {
    const { userDir } = await getStandaloneFolders();
    const directories = [join(userDir, 'ModdedSaves', 'single')];
    for (const entry of await readdir(dirname(root), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sibling = join(dirname(root), entry.name);
      const files = await readdir(sibling);
      if (files.includes('inactive') && !files.includes('test-run')) {
        directories.push(join(sibling, 'd', 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single', 'auto'));
      }
    }
    let newest = -Infinity;
    for (const dir of directories) {
      try {
        const candidate = await newestSave(dir);
        if (!candidate) continue;
        const time = (await stat(candidate)).mtimeMs;
        if (time > newest) { newest = time; source = candidate; }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  if (!source) throw new Error('No completed checkpoint found. Specify --load <file.Civ5Save>.');
  const info = await stat(source);
  if (!info.isFile() || !info.size || !/\.Civ5Save$/i.test(source) || /-Victory\.Civ5Save$/i.test(source)) {
    throw new Error(`Choose a nonempty, non-victory .Civ5Save file: ${source}`);
  }
  const target = join(saveDir, basename(source));
  if (target.length > 259) throw new Error(`Shorten the save name for VP64: ${target}`);
  await copyFile(source, target);
  logger.info(`Copied ${source} to ${target} for recovery`);
  return target;
}

/**
 * Refuse to load a save whose mods differ from the game data's. A loaded game keeps its save's mod
 * list in every later save, so only then do its saves list the mod versions its game data used.
 * Mods are compared by ID and version, in any order. The fix follows how the snapshot chose its
 * mods, never the current environment.
 */
async function checkSaveMods(save: string, gameData: StandaloneGameData): Promise<void> {
  let listed: string[];
  try {
    listed = await readSaveMods(save);
  } catch (error) {
    throw new GameDataError(`Game data: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const { saveMods } = gameData;
  const key = (mod: string) => mod.split('|', 2).join('|');
  const describe = (mods: string[]) => mods.map(mod => {
    const [, version, ...name] = mod.split('|');
    return `${name.join('|')} v${version}`;
  }).join(', ') || 'none';
  const saveOnly = listed.filter(mod => !saveMods.some(other => key(other) === key(mod)));
  const buildOnly = saveMods.filter(mod => !listed.some(other => key(other) === key(mod)));
  if (!saveOnly.length && !buildOnly.length) return;
  const fix = isPortable()
    ? 'export again on Windows with the mod versions the save lists, then copy the folder over, or start a new game.'
    : gameData.selection
      ? `this game data came from ${modSelectionSetting}. List the save's mods there and make the versions the save lists ` +
        `the highest installed in MODS, or unset ${modSelectionSetting}, enable those versions in Civ V's Mods menu and exit Civ V. ` +
        'Then launch again, or start a new game.'
      : 'enable the mod versions the save lists in Civ V\'s Mods menu, then exit, or start a new game.';
  throw new GameDataError(`Game data: ${save} was saved with other mods than the installed ones ` +
    `(only in the save: ${describe(saveOnly)}; only installed: ${describe(buildOnly)}). A loaded game keeps its save's ` +
    `mod list, so its saves would not match its game data. Fix: ${fix}`);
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

/** Remove a retained game's copied assets and caches, keeping its logs and timings until publication. */
async function pruneRun(runDir: string): Promise<void> {
  try {
    for (const name of await readdir(runDir)) {
      if (copiedRunFiles.test(name)) await rm(join(runDir, name), { recursive: true, force: true, maxRetries: 3 });
    }
  } catch (error) {
    logger.warn(`Cannot remove copied files from ${runDir}`, error);
  }
}

/** Keep model credentials out of the game and recordings outside the disposable run directory. */
function gameEnvironment(userDir: string, portable: boolean, retention?: ResolvedRetention): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...(portable ? wineEnvironment() : {}),
    // The DLL reads this switch at load. Never inherit the parent's recording choice.
    VOX_RL_CAPTURE: retention?.rlRecording ? '1' : '0',
    VOX_RL_CAPTURE_ROOT: process.env.VOX_RL_CAPTURE_ROOT
      ? resolve(process.env.VOX_RL_CAPTURE_ROOT) : join(userDir, 'VoxDeorumRL'),
    VOX_DEORUM_PIPE_NAME: process.env.gamepipe_ID || process.env.VOX_DEORUM_PIPE_NAME,
    VOX_DEORUM_TCP_PORT: process.env.gamepipe_TCP_PORT || process.env.VOX_DEORUM_TCP_PORT,
    VOX_DEORUM_PAUSE_MUTEX_NAME: process.env.VOX_DEORUM_PAUSE_MUTEX_NAME,
  };
  const keys = portable ? [] : ['COMSPEC', 'PATHEXT', 'PATH', 'SystemDrive', 'SystemRoot', 'TEMP', 'TMP', 'windir'];
  const captureKeys = ['VOX_RL_CAPTURE_PLAYERS', 'VOX_RL_CAPTURE_TIMINGS', 'VOX_RL_DANGER_TRACE', 'VOX_RL_BORDER_TRACE'];
  for (const key of [...keys, ...captureKeys]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/** Own a single game across process restarts. Only an explicit --load may select another game's save. */
export class StandaloneHost {
  readonly prefix = `VD-${randomUUID()}`;
  private readonly portable = isPortable();
  private child?: ChildProcess;
  private wine?: WineGame;
  private exited = Promise.resolve();
  private initialSave?: string;
  private gameSeeds?: Required<RandomSeedsConfig>;
  private gameSettings?: ResolvedGameSettings;
  private autosaveDir?: string;
  private launched = false;
  private closing = false;
  private readonly callbacks = new Set<GameExitCallback>();
  /** A retained game's run folders in launch order, kept until the session publishes or fails the game. */
  private readonly runDirs: string[] = [];
  /** Copied files still being removed from exited retained runs. */
  private readonly pruning: Promise<void>[] = [];
  /**
   * The game data snapshot under `temp/runs/<prefix>`, taken at the first launch. Every recovery
   * copies from it, even after the mods change, and MCP reads it for this host's game.
   */
  private gameData?: StandaloneGameData;

  /** With `retention`, capture follows the config and each run's logs wait for the session's decision. */
  constructor(private readonly retention?: ResolvedRetention) {}

  /** Wait for exited runs to drop their copied files, then list this game's run folders in launch order. */
  async retainedRuns(): Promise<string[]> {
    await Promise.all(this.pruning);
    return [...this.runDirs];
  }

  /**
   * Remove this game's run folders and its numbered and victory saves after the game was published,
   * including the `.tmp` copy the server leaves when it cannot replace a locked save.
   * Saves of other prefixes, including a `--load` input save, are never touched.
   */
  async discardGameFiles(): Promise<void> {
    await Promise.all(this.pruning);
    for (const runDir of this.runDirs.splice(0)) await rm(runDir, { recursive: true, force: true, maxRetries: 3 });
    if (!this.autosaveDir) return;
    for (const name of await readdir(this.autosaveDir)) {
      const slot = name.startsWith(this.prefix) ? name.slice(this.prefix.length) : '';
      if (/^-(\d+|Victory)\.Civ5Save(\.tmp)?$/.test(slot)) await rm(join(this.autosaveDir, name), { force: true, maxRetries: 3 });
    }
  }

  /** Notify the session of unexpected exits and watchdog kills, or of a game that could not be confirmed stopped. */
  onGameExit(callback: GameExitCallback): void {
    this.callbacks.add(callback);
  }

  /** Distinguish an interrupted fresh start from a game with an owned recovery slot. */
  async hasCheckpoint(): Promise<boolean> {
    return !!this.autosaveDir && !!await newestSave(this.autosaveDir, this.prefix);
  }

  /** Launch VP64 directly, through Wine on Linux; MCP handles game readiness once the server connects. */
  async startGame(luaName: string, _visualMode?: boolean,
    seeds?: RandomSeedsConfig, settings?: ResolvedGameSettings, dllLogging?: boolean): Promise<boolean> {
    if (this.child || this.closing) return false;
    if (this.portable && !process.env[launcherOwnershipKey]) {
      throw new Error('Start headless games on Linux with scripts/vox-deorum.sh, which owns the Wine prefix');
    }
    const release = this.portable ? await claimGameSlot() : () => undefined;
    let spawned = false;
    try {
      if (stopFailure) throw stopFailure;
      if (this.child || this.closing) return false;
      spawned = await this.launch(luaName, release, seeds, settings, dllLogging);
      return spawned;
    } finally {
      if (!spawned) release();
    }
  }

  /** Prepare and spawn one game. The slot release passes to the game's exit once it spawns. */
  private async launch(luaName: string, release: () => void,
    seeds?: RandomSeedsConfig, settings?: ResolvedGameSettings, dllLogging?: boolean): Promise<boolean> {
    let userDir: string;
    if (!this.portable && process.env.VD_INSTANCE_DIR) {
      const documents = process.env.DB_DOCUMENTS_PATH;
      if (!documents || !isAbsolute(documents)) throw new Error('Isolated headless game requires a private DB_DOCUMENTS_PATH');
      userDir = join(documents, 'My Games', "Sid Meier's Civilization 5");
    } else {
      ({ userDir } = await getStandaloneFolders());
    }
    const saveDir = join(userDir, 'ModdedSaves', 'single');
    const autosaveDir = join(saveDir, 'auto');
    await mkdir(autosaveDir, { recursive: true });
    this.autosaveDir = autosaveDir;
    let loadSave: string | undefined;
    if (this.launched) {
      loadSave = await newestSave(autosaveDir, this.prefix) ?? this.initialSave;
    } else if (luaName === 'LoadGame.lua') {
      this.initialSave ??= process.env.VD_INSTANCE_DIR && !this.portable
        ? await copyInitialSave(process.env.VD_INSTANCE_DIR, saveDir, process.env.VD_LOAD_SAVE)
        : await newestSave(saveDir);
      loadSave = this.initialSave;
    }
    if (!loadSave && luaName !== 'StartGame.lua') {
      throw new Error(`No completed ${this.launched ? this.prefix : 'Civ V'} checkpoint in ${this.launched ? autosaveDir : saveDir}`);
    }
    if (!loadSave) {
      this.gameSettings ??= settings;
      this.gameSeeds ??= {
        map: seeds?.map ?? randomInt(1, 0x100000000),
        sync: seeds?.sync ?? randomInt(1, 0x100000000),
      };
    }
    if (!this.gameData) {
      this.gameData = this.portable ? await this.takePortableSnapshot() : await this.takeSnapshot();
      if (this.closing) {
        await this.discardSnapshot();
        return false;
      }
    }
    if (loadSave) await checkSaveMods(loadSave, this.gameData);

    let runRoot = tmpdir();
    if (this.portable) {
      runRoot = portableLayout().runs;
      await mkdir(runRoot, { recursive: true });
    }
    const runDir = await mkdtemp(join(runRoot, 'vd-'));
    const env = gameEnvironment(userDir, this.portable, this.retention);
    let spawned = false;
    try {
      const toGamePaths = this.portable ? (paths: string[]) => toWindowsPaths(paths, env) : undefined;
      const { executable, configPath } = await prepareStandalone({
        runDir, seeds: this.gameSeeds, settings: this.gameSettings, loadSave, autosaveDir, prefix: this.prefix,
        toGamePaths, dllLogging, retention: this.retention, gameData: this.gameData,
      });
      if (this.closing) return false;
      let command = executable;
      let args = ['--config', configPath];
      if (toGamePaths) {
        const [exe, config, capture] = await toGamePaths([executable, configPath, env.VOX_RL_CAPTURE_ROOT as string]);
        command = 'wine';
        args = [exe, '--config', config];
        env.VOX_RL_CAPTURE_ROOT = capture;
        if (this.closing) return false;
      }
      logger.info(`Starting VP64 in ${runDir}`, { loadSave, prefix: this.prefix });
      if (process.env.VD_INSTANCE_DIR && !this.portable) {
        env.VOX_RL_CAPTURE_ROOT = join(env.VOX_RL_CAPTURE_ROOT!, this.prefix);
        await mkdir(env.VOX_RL_CAPTURE_ROOT, { recursive: true });
      }
      if (process.env.VD_LAUNCH_MODE === 'headless') {
        if (!this.portable) env.VD_PARENT_PID = String(process.pid);
        const { releaseGamePort } = await import('../agents/runtime/services.js');
        await releaseGamePort();
        if (this.closing) return false;
      }
      const child = spawnWriter(() => spawn(command, args, {
        cwd: runDir, env, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
      }));
      spawned = true;
      this.child = child;
      if (this.retention) this.runDirs.push(runDir);
      const game: WineGame | undefined = this.portable ? { env } : undefined;
      this.wine = game;
      this.exited = new Promise(done => {
        child.once('close', code => {
          const finish = (error?: Error) => {
            this.child = undefined;
            this.wine = undefined;
            // Wine may still hold the run files when its stop is unconfirmed, so keep them.
            if (error) logger.error(`Keeping ${runDir}: the game may still be using it.`);
            else if (this.retention) this.pruning.push(pruneRun(runDir));
            else void cleanup(runDir, !this.closing || code !== 0);
            done();
            release();
            if (!this.closing && child.pid !== undefined) {
              for (const callback of this.callbacks) error ? callback(code, error) : callback(code);
            }
          };
          if (!game) return finish();
          // Under Wine the wrapper can close before the game; the prefix is the authority.
          stopWineGame(game).then(() => finish(), (error: Error) => finish(error));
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

  /** Kill only the supervised game, keeping crash recovery enabled during play. */
  async killGame(): Promise<boolean> {
    const child = this.child;
    if (!child) return !stopFailure;
    if (this.wine) {
      // Killing the Wine wrapper alone can leave the game running in the prefix.
      child.kill('SIGKILL');
      void stopWineGame(this.wine).catch(() => undefined);
    } else {
      // Windows can refuse termination while the process is already exiting. Wait for close either way.
      child.kill();
    }
    const bound = this.portable ? 3 * wineCommandTimeoutMs : 5000;
    await Promise.race([this.exited, delay(bound, undefined, { ref: false })]);
    return this.child !== child && !stopFailure;
  }

  /**
   * A close request can lose its IPC reply. The child exit is authoritative. Once the game has
   * stopped for good, the host removes its game data snapshot.
   */
  async close(requestClose: () => Promise<unknown>): Promise<void> {
    this.closing = true;
    const child = this.child;
    if (!child) {
      if (stopFailure) throw stopFailure;
      await this.discardSnapshot();
      return;
    }
    void Promise.resolve().then(requestClose).catch(error => logger.debug('VP64 close request disconnected', error));
    // Native VP64 can spend more than ten seconds releasing game databases and GPU resources after victory.
    const graceMs = this.portable ? 10000 : 60000;
    await Promise.race([this.exited, delay(graceMs, undefined, { ref: false })]);
    if (this.child === child && !await this.killGame()) throw stopFailure ?? new Error('VP64 failed to exit');
    if (stopFailure) throw stopFailure;
    await this.discardSnapshot();
  }

  /**
   * Copy the current game data build into this host's own folder, which serves the whole game, and
   * keep the save list and runtime assets of the mod versions the build used.
   */
  private async takeSnapshot(): Promise<StandaloneGameData> {
    const dir = join(process.env.VD_INSTANCE_DIR ? join(process.env.VD_INSTANCE_DIR, 'runs') : portableLayout().runs, this.prefix);
    try {
      const { manifest } = await ensureGameData(dir);
      await snapshotGameAssets(manifest, dir);
      return { dir, saveMods: manifest.saveMods, selection: manifest.selection };
    } catch (error) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      if (error instanceof GameDataError) throw error;
      throw new GameDataError(`Game data: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  /**
   * Copy the validated shipped build and its prepared runtime game folder into this host's own
   * folder. Linux uses the build as shipped and never builds or reads a desktop cache.
   */
  private async takePortableSnapshot(): Promise<StandaloneGameData> {
    const layout = portableLayout();
    const dir = join(layout.runs, this.prefix);
    const { build, problems } = await loadShippedBuild(layout.root);
    if (!build) {
      const details = problems.map(entry => entry.problem).join(' ');
      throw new GameDataError(`Game data: The shipped game data build in ${layout.gamedata} is incomplete. ${details} ` +
        `Fix: ${shippedBuildFix}`);
    }
    try {
      await mkdir(dir, { recursive: true });
      for (const file of snapshotFiles) await copyFile(join(build.folder, file), join(dir, file));
      await cp(join(layout.game), join(dir, 'game'), { recursive: true });
      return { dir, saveMods: build.manifest.saveMods };
    } catch (error) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      if (error instanceof GameDataError) throw error;
      throw new GameDataError(`Game data: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  /**
   * Remove the snapshot after the game's final exit. MCP closes its readers when the game
   * disconnects, so Windows may refuse the delete for a few seconds; the retries wait for that.
   */
  private async discardSnapshot(): Promise<void> {
    const gameData = this.gameData;
    if (!gameData) return;
    this.gameData = undefined;
    try {
      await rm(gameData.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (error) {
      logger.warn(`Cannot remove the game data snapshot ${gameData.dir}; delete it when no game is running`, error);
    }
  }

  /** Detach session callbacks after shutdown. */
  destroy(): void {
    this.closing = true;
    this.callbacks.clear();
  }
}
