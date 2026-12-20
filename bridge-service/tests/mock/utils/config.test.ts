/**
 * Game transport configuration - the named pipe stays the default, and a TCP port
 * comes from config.json or the environment. A present but malformed port stops startup.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../src/utils/config.js';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-config-'));
const configPath = path.join(folder, 'config.json');

/** Write a config.json whose gamepipe section is the given JSON text, or no gamepipe at all. */
function writeConfig(gamepipeJson?: string): void {
  const gamepipe = gamepipeJson === undefined ? '' : `"gamepipe": ${gamepipeJson},`;
  fs.writeFileSync(configPath, `{ ${gamepipe} "logging": { "level": "error" } }`);
}

beforeEach(() => {
  // The suite's setup may export these; each case sets only what it tests
  vi.stubEnv('gamepipe_TCP_PORT', undefined);
  vi.stubEnv('gamepipe_ID', undefined);
  vi.stubEnv('VOX_DEORUM_PAUSE_MUTEX_NAME', undefined);
});

describe('private pause mutex', () => {
  it('requires TCP and accepts an explicit private name', () => {
    writeConfig();
    vi.stubEnv('VOX_DEORUM_PAUSE_MUTEX_NAME', 'TurnByTurn_private');
    expect(() => loadConfig(configPath)).toThrow(/TCP port/);
    vi.stubEnv('gamepipe_TCP_PORT', '7805');
    expect(loadConfig(configPath).gamepipe.pauseMutex).toBe('TurnByTurn_private');
  });

  it.each(['', 'TurnByTurn', 'Global\\TurnByTurn', 'invalid name'])('rejects unsafe override %j', name => {
    writeConfig();
    vi.stubEnv('gamepipe_TCP_PORT', '7805');
    vi.stubEnv('VOX_DEORUM_PAUSE_MUTEX_NAME', name);
    expect(() => loadConfig(configPath)).toThrow(/VOX_DEORUM_PAUSE_MUTEX_NAME/);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('game TCP port', () => {
  it('defaults to the named pipe when nothing sets a port', () => {
    writeConfig();
    expect(loadConfig(configPath).gamepipe.tcpPort).toBeUndefined();
    writeConfig('{ "id": "game-a" }');
    expect(loadConfig(configPath).gamepipe).toEqual({ id: 'game-a', tcpPort: undefined });
    vi.stubEnv('gamepipe_TCP_PORT', '');
    expect(loadConfig(configPath).gamepipe.tcpPort).toBeUndefined();
  });

  it('reads the port from config.json', () => {
    writeConfig('{ "id": "game-a", "tcpPort": 7801 }');
    expect(loadConfig(configPath).gamepipe).toEqual({ id: 'game-a', tcpPort: 7801 });
  });

  it('lets the environment override config.json', () => {
    writeConfig('{ "id": "game-a", "tcpPort": 7801 }');
    vi.stubEnv('gamepipe_TCP_PORT', '7803');
    vi.stubEnv('gamepipe_ID', 'game-b');
    expect(loadConfig(configPath).gamepipe).toEqual({ id: 'game-b', tcpPort: 7803 });
  });

  it('ignores the local config file during a private real-tier run', () => {
    writeConfig('{ "id": "shared", "tcpPort": "invalid" }');
    vi.stubEnv('VD_REAL_TEST_SUITE', 'bridge-service');
    vi.stubEnv('VD_ISOLATED_JOB', 'private-job');
    vi.stubEnv('VD_ISOLATED_RUN_DIR', folder);
    vi.stubEnv('gamepipe_TCP_PORT', '7803');
    vi.stubEnv('gamepipe_ID', 'private-game');
    const readFile = vi.spyOn(fs, 'readFileSync');
    try {
      expect(loadConfig(configPath).gamepipe).toEqual({ id: 'private-game', tcpPort: 7803 });
      expect(readFile).not.toHaveBeenCalledWith(configPath, expect.anything());
    } finally {
      readFile.mockRestore();
    }
  });

  it.each([['null'], ['""'], ['"7801"'], ['[7801]'], ['0'], ['65536'], ['1.5'], ['-1'], ['true'], ['{}']])(
    'stops startup on gamepipe.tcpPort %s in config.json',
    (value) => {
      writeConfig(`{ "tcpPort": ${value} }`);
      expect(() => loadConfig(configPath)).toThrow(/gamepipe\.tcpPort/);
    }
  );

  it.each([['0'], ['65536'], ['78o1'], ['-1'], ['1.5'], ['07801'], ['0007801'], [' 7801'], ['7801 '], ['+7801']])(
    'stops startup on gamepipe_TCP_PORT %j',
    (value) => {
      writeConfig();
      vi.stubEnv('gamepipe_TCP_PORT', value);
      expect(() => loadConfig(configPath)).toThrow(/gamepipe_TCP_PORT/);
    }
  );

  it('accepts the edges of the port range from the environment', () => {
    writeConfig();
    vi.stubEnv('gamepipe_TCP_PORT', '1');
    expect(loadConfig(configPath).gamepipe.tcpPort).toBe(1);
    vi.stubEnv('gamepipe_TCP_PORT', '65535');
    expect(loadConfig(configPath).gamepipe.tcpPort).toBe(65535);
  });
});
