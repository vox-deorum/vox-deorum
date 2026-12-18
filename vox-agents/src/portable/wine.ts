/**
 * @module portable/wine
 *
 * The Wine boundary for the exported Linux folder. Every Wine command runs in the
 * package's own prefix, so stopping a game never touches other Wine programs.
 */

import { execFile } from 'node:child_process';
import { portableLayout } from './layout.js';

/** Host variables Wine needs. Display variables and model credentials stay out. */
const wineHostKeys = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'XDG_RUNTIME_DIR'];

/** Upper bound for one wineserver or winepath command. */
export const wineCommandTimeoutMs = 30_000;

/** Restricted environment for Wine commands, always pointed at the package's prefix. */
export function wineEnvironment(root?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of wineHostKeys) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.WINEPREFIX = portableLayout(root).prefix;
  // Without these defaults Wine logs every fixme and offers Mono and Gecko installs.
  env.WINEDEBUG = process.env.WINEDEBUG ?? '-all';
  env.WINEDLLOVERRIDES = process.env.WINEDLLOVERRIDES ?? 'mscoree,mshtml=';
  return env;
}

/** Run one Wine tool without a shell and return its standard output. */
export function run(command: string, args: string[], env: NodeJS.ProcessEnv, timeout = wineCommandTimeoutMs): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { env, timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${command} ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`));
      else resolve(String(stdout));
    });
  });
}

/** Convert native paths to the Windows paths the server reads, in one winepath call. */
export async function toWindowsPaths(paths: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  if (!paths.length) return [];
  const lines = (await run('winepath', ['-w', ...paths], env)).split(/\r?\n/).filter(Boolean);
  if (lines.length !== paths.length) throw new Error(`winepath returned ${lines.length} paths for ${paths.length}`);
  return lines;
}

/**
 * Stop every process left in the package prefix and wait until its wineserver exits.
 * Throws when quiescence cannot be confirmed in time, so no new game starts on top.
 */
export async function stopWinePrefix(env: NodeJS.ProcessEnv, timeout = wineCommandTimeoutMs): Promise<void> {
  // -k exits nonzero when no server is running, which already counts as stopped.
  await run('wineserver', ['-k'], env, timeout).catch(() => undefined);
  await run('wineserver', ['-w'], env, timeout);
}
