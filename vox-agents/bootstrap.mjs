import { existsSync, readFileSync } from 'node:fs';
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

/** Prepare the Windows launch. */
export async function bootstrap(args, onInstance) {
  const rebuild = args.includes('--rebuild');
  const skip = args.includes('--no-build');
  if (skip && rebuild) throw new Error('Choose either --no-build or --rebuild.');
  const rest = args.filter(arg => arg !== '--rebuild' && arg !== '--no-build');
  const mode = rest.shift()?.replace(/^--/, '') || 'webui';
  const entry = entries.get(mode);
  if (!entry) throw new Error('Unknown mode. Choose ' + [...entries.keys()].join(', ') + '.');
  if (!existsSync(join(import.meta.dirname, '../node_modules'))) {
    throw new Error('Missing node_modules. Run npm install at the repository root or repair the installation.');
  }
  process.stdout.write('Checking the Vox Deorum build...\n');
  await prepareBuild(entry, rebuild, skip);

  process.chdir(import.meta.dirname);
  const install = join(import.meta.dirname, '..');
  const { createInstance, reclaimInstances } = await import('./dist/game/instance.js');
  reclaimInstances(install);
  const headless = mode === 'strategist' && rest.includes('--headless');
  Object.assign(process.env, createInstance(install, headless).env);
  onInstance?.(process.env.VD_INSTANCE_DIR);
  delete process.env.VD_LOAD_SAVE;
  delete process.env.VOX_SHUTDOWN_URL_FILE;
  process.env.VD_LAUNCH_MODE = headless ? 'headless' : mode;
  process.stdout.write(`Starting Vox Deorum (${mode})...\n`);
  const file = join(import.meta.dirname, 'dist', entry);
  process.argv = [process.execPath, file, ...rest];
  if (mode !== 'workspace') {
    if (mode !== 'archivist') register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
    await import('./dist/instrumentation.js');
  }
  await import(pathToFileURL(file).href);
}

/** Build an issue draft even when the application cannot load its configuration. */
function startupIssue() {
  let version = 'unknown';
  try {
    const { major, minor, revision } = JSON.parse(readFileSync(join(import.meta.dirname, '../version.json'), 'utf8'));
    const parts = [major, minor, revision];
    if (parts.every(Number.isSafeInteger)) version = parts.join('.');
  } catch {
    // A missing release file must not mask the startup error.
  }
  const params = new URLSearchParams({ template: 'bug_report.md', title: 'Vox Deorum startup failed', body: `Vox Deorum: ${version}\nPlatform: ${process.platform}` });
  return 'https://github.com/CIVITAS-John/vox-deorum/issues/new?' + params;
}

if (import.meta.main) {
  try {
    await bootstrap(process.argv.slice(2));
  } catch (error) {
    const logs = process.env.VD_INSTANCE_DIR;
    const remedy = ['EACCES', 'EPERM', 'EBUSY'].includes(error?.code)
      ? 'Check write access to the folder and close programs locking the file, then relaunch Vox Deorum.'
      : 'Correct the error above and relaunch Vox Deorum.';
    process.stderr.write('Vox Deorum startup failed: ' + (error?.message ?? error) +
      '\n' + remedy +
      (logs ? '\nLogs: ' + join(logs, 'vox-agents', 'logs') : '\nNo launch logs yet. Copy this message before closing.') +
      '\nReport on GitHub: ' + startupIssue() + '\n' +
      (error?.stack ? '\nTechnical details:\n' + error.stack + '\n' : ''));
    process.exitCode = 1;
    if (process.env.VD_LAUNCH_MODE) {
      try {
        const { stopServices } = await import('./dist/agents/runtime/services.js');
        await stopServices();
      } catch (cleanupError) {
        process.stderr.write('Could not finish cleanup: ' + cleanupError + '\n');
      }
    }
    if (process.stdin.isTTY && !process.argv.includes('--headless') && !process.env.CI) {
      const terminal = createInterface({ input: process.stdin, output: process.stderr });
      await terminal.question('Press Enter to close.');
      terminal.close();
    }
    process.exit(1);
  }
}
