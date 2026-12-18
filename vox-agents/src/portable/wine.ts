/**
 * @module portable/wine
 *
 * The Wine boundary for the exported Linux folder. Every Wine command runs in the
 * package's own prefix, so stopping a game never touches other Wine programs.
 */

import { execFile } from 'node:child_process';
import { portableLayout } from './layout.js';
import type { PackageProblem } from './validate.js';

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

/** Ubuntu and WSL packages that give Wine its 32-bit loader. */
export const wine32Fix = 'sudo dpkg --add-architecture i386 && sudo apt update && sudo apt install -y wine32:i386';

/**
 * Check that Wine in the package prefix can run a 32-bit program. Microsoft's x64 C++
 * runtime installer is itself 32-bit, so without the loader setup cannot install it.
 */
export async function checkWine32(env: NodeJS.ProcessEnv, runCommand = run): Promise<PackageProblem | undefined> {
  try {
    await runCommand('wine', ['C:\\windows\\syswow64\\cmd.exe', '/c', 'exit'], env);
    return undefined;
  } catch (error) {
    return {
      problem: `Wine cannot run 32-bit programs, and the Microsoft C++ runtime installer is one: ${error instanceof Error ? error.message : String(error)}`,
      fix: `${wine32Fix}, then run bash setup.sh again.`,
    };
  }
}
