/** Tests for finding npm and npx without a command shell. */

import { describe, expect, it, vi } from 'vitest';
import { npmCommand } from '../../../src/utils/npm-command.js';

describe('npmCommand', () => {
  it('should run the tool from PATH outside Windows', () => {
    const fileExists = vi.fn(() => false);

    expect(npmCommand('npx', { platform: 'linux', execPath: '/usr/bin/node', fileExists })).toEqual({ command: 'npx', args: [] });
    expect(fileExists).not.toHaveBeenCalled();
  });

  it.each(['npm', 'npx'] as const)('should run the %s script next to Node on Windows', (tool) => {
    expect(npmCommand(tool, { platform: 'win32', execPath: 'C:\\Vox Deorum\\node\\node.exe', fileExists: () => true })).toEqual({
      command: 'C:\\Vox Deorum\\node\\node.exe',
      args: [`C:\\Vox Deorum\\node\\node_modules\\npm\\bin\\${tool}-cli.js`],
    });
  });

  it('should name the missing script on Windows', () => {
    expect(() => npmCommand('npx', { platform: 'win32', execPath: 'C:\\node\\node.exe', fileExists: () => false }))
      .toThrow('C:\\node\\node_modules\\npm\\bin\\npx-cli.js');
  });
});
