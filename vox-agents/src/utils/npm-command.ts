/**
 * @module utils/npm-command
 *
 * Finds npm without a command shell. The Windows installer ships a portable Node that is not on
 * PATH, and Node cannot spawn npm's .cmd launchers directly.
 */

import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/** The parts of the running process that decide where npm is. */
export interface NpmCommandHost {
  platform?: NodeJS.Platform;
  execPath?: string;
  fileExists?: (path: string) => boolean;
}

/** Returns the executable and leading arguments that run npm or npx on this computer. */
export function npmCommand(tool: 'npm' | 'npx', host: NpmCommandHost = {}): { command: string; args: string[] } {
  const { platform = process.platform, execPath = process.execPath, fileExists = existsSync } = host;
  if (platform !== 'win32') return { command: tool, args: [] };
  const script = win32.join(win32.dirname(execPath), 'node_modules', 'npm', 'bin', `${tool}-cli.js`);
  if (!fileExists(script)) {
    throw Object.assign(new Error(`Could not find npm's ${tool} CLI at ${script}.`), { code: 'ENOENT' });
  }
  return { command: execPath, args: [script] };
}
