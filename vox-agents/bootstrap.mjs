import { existsSync } from 'node:fs';
import { register } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { prepareBuild } from './launch-build.mjs';

const entries = new Map([
  ['webui', 'index.js'], ['start', 'index.js'],
  ['strategist', 'strategist/console.js'], ['telepathist', 'telepathist/console.js'],
  ['oracle', 'oracle/console.js'], ['archivist', 'archivist/console.js'],
  ['workspace', 'agents/workspace/console.js'], ['narrator', 'narrators/console.js'],
]);

/** Prepare the Windows launch, or just its outputs while CMD still owns the services. */
export async function bootstrap(args, prepareOnly = false) {
  const rebuild = args.includes('--rebuild');
  const skip = args.includes('--no-build');
  if (skip && rebuild) throw new Error('Choose either --no-build or --rebuild.');
  const rest = args.filter(arg => arg !== '--rebuild' && arg !== '--no-build' && arg !== '--keep-open');
  const mode = rest.shift()?.replace(/^--/, '') || 'webui';
  const entry = entries.get(mode);
  if (!entry) throw new Error('Unknown mode. Choose ' + [...entries.keys()].join(', ') + '.');
  if (!existsSync(join(import.meta.dirname, '../node_modules'))) {
    throw new Error('Missing node_modules. Run npm install at the repository root or repair the installation.');
  }
  await prepareBuild(entry, rebuild, skip);
  if (prepareOnly) return;

  process.chdir(import.meta.dirname);
  const install = join(import.meta.dirname, '..');
  const { createInstance, reclaimInstances } = await import('./dist/game/instance.js');
  reclaimInstances(install);
  const headless = mode === 'strategist' && rest.includes('--headless');
  Object.assign(process.env, createInstance(install, headless).env);
  delete process.env.VD_LOAD_SAVE;
  delete process.env.VOX_SHUTDOWN_URL_FILE;
  process.env.VD_LAUNCH_MODE = headless ? 'headless' : mode;
  const file = join(import.meta.dirname, 'dist', entry);
  process.argv = [process.execPath, file, ...rest];
  if (mode !== 'workspace') {
    if (mode !== 'archivist') register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
    await import('./dist/instrumentation.js');
  }
  await import(pathToFileURL(file).href);
}

if (import.meta.main) {
  const prepareOnly = process.argv[2] === '--prepare-only';
  try {
    await bootstrap(process.argv.slice(prepareOnly ? 3 : 2), prepareOnly);
  } catch (error) {
    process.stderr.write('Vox Deorum startup failed. Check dependencies, folder permissions and locked files, then retry.\n' +
      (error.stack ?? error) + '\n');
    process.exitCode = 1;
    if (process.env.VD_LAUNCH_MODE) {
      const { stopServices } = await import('./dist/agents/runtime/services.js');
      await stopServices();
    }
    if (process.stdin.isTTY && !process.argv.includes('--headless') && !process.env.VD_ISOLATED_RUN_DIR && !process.env.CI) {
      const terminal = createInterface({ input: process.stdin, output: process.stderr });
      await terminal.question('Press Enter to close.');
      terminal.close();
    }
    process.exit(1);
  }
}
