/**
 * Tests for configuration loading, covering the numeric settings where 0 is a real
 * value rather than "unset". Port 0 asks the OS for any free port, so it has to
 * survive the environment/file/default fallback chain.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadConfig } from '../../../src/utils/config.js';

describe('loadConfig', () => {
  describe('transport port', () => {
    const originalPort = process.env.MCP_PORT;
    const tempDirs: string[] = [];

    /**
     * Write a config.json into a throwaway directory and point process.cwd() at it,
     * so loadConfig reads that file instead of the repository's own config.json.
     */
    function useConfigFile(contents: unknown): void {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-mcp-config-'));
      tempDirs.push(dir);
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(contents), 'utf-8');
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
    }

    beforeEach(() => {
      // The vitest config pins MCP_PORT for the real tier; start from an unset value.
      delete process.env.MCP_PORT;
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      if (originalPort === undefined) {
        delete process.env.MCP_PORT;
      } else {
        process.env.MCP_PORT = originalPort;
      }
      tempDirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
    });

    it('should keep a port of 0 requested through MCP_PORT', () => {
      useConfigFile({});
      process.env.MCP_PORT = '0';

      expect(loadConfig().transport.port).toBe(0);
    });

    it('should keep a port of 0 requested through config.json', () => {
      useConfigFile({ transport: { port: 0 } });

      expect(loadConfig().transport.port).toBe(0);
    });

    it('should let MCP_PORT override a port from config.json', () => {
      useConfigFile({ transport: { port: 4321 } });
      process.env.MCP_PORT = '0';

      expect(loadConfig().transport.port).toBe(0);
    });

    it('uses the isolated origins, feed and database paths over a conflicting config', () => {
      useConfigFile({
        transport: { type: 'stdio', port: 4000 },
        bridge: { url: 'http://127.0.0.1:5000' },
        bridgeService: { endpoint: { host: 'localhost', port: 5000 }, eventPipe: { enabled: true, name: 'shared' } },
        database: { documentsPath: 'shared', gameDataPath: 'shared' },
      });
      const documents = path.join(tempDirs[0], 'Documents');
      const gameData = path.join(tempDirs[0], 'runs');
      vi.stubEnv('VD_ISOLATED_RUN_DIR', tempDirs[0]);
      vi.stubEnv('DB_DOCUMENTS_PATH', documents);
      vi.stubEnv('DB_GAME_DATA_PATH', gameData);
      vi.stubEnv('MCP_TRANSPORT', 'http');
      vi.stubEnv('MCP_HOST', '127.0.0.1');
      vi.stubEnv('MCP_PORT', '0');
      vi.stubEnv('BRIDGE_SERVICE_URL', 'http://127.0.0.1:52114');
      vi.stubEnv('BRIDGE_SERVICE_HOST', '127.0.0.1');
      vi.stubEnv('BRIDGE_SERVICE_PORT', '52114');
      vi.stubEnv('EVENTPIPE_ENABLED', 'true');
      vi.stubEnv('EVENTPIPE_NAME', 'events_private');
      expect(loadConfig()).toMatchObject({
        transport: { type: 'http', port: 0, host: '127.0.0.1' },
        bridge: { url: 'http://127.0.0.1:52114' },
        bridgeService: { endpoint: { host: '127.0.0.1', port: 52114 }, eventPipe: { enabled: true, name: 'events_private' } },
        database: { documentsPath: documents, gameDataPath: gameData },
      });
      vi.stubEnv('DB_DOCUMENTS_PATH', undefined);
      expect(() => loadConfig()).toThrow(/DB_DOCUMENTS_PATH/);
    });

    it('ignores the local config file during a private real-tier run', () => {
      useConfigFile({ database: { language: 'ko_KR' }, transport: { port: 4000 } });
      const dir = tempDirs[0];
      vi.stubEnv('VD_REAL_TEST_SUITE', 'mcp-server');
      vi.stubEnv('VD_ISOLATED_JOB', 'private-job');
      vi.stubEnv('VD_ISOLATED_RUN_DIR', dir);
      vi.stubEnv('DB_DOCUMENTS_PATH', path.join(dir, 'Documents'));
      vi.stubEnv('DB_GAME_DATA_PATH', path.join(dir, 'runs'));
      vi.stubEnv('DB_LANGUAGE', undefined);
      vi.stubEnv('MCP_PORT', '0');
      const readFile = vi.spyOn(fs, 'readFileSync');
      expect(loadConfig()).toMatchObject({ transport: { port: 0 }, database: { language: 'auto' } });
      expect(readFile).not.toHaveBeenCalledWith(path.join(dir, 'config.json'), expect.anything());
    });

    it('should fall back to the default port when nothing is configured', () => {
      useConfigFile({});

      expect(loadConfig().transport.port).toBe(4000);
    });

    it('should fall back to the default port when MCP_PORT is unparseable', () => {
      useConfigFile({});
      process.env.MCP_PORT = 'not-a-port';

      expect(loadConfig().transport.port).toBe(4000);
    });
  });
  describe('database language', () => {
    let directory: string;
    const originalLanguage = process.env.DB_LANGUAGE;

    beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-language-config-'));
      vi.spyOn(process, 'cwd').mockReturnValue(directory);
      delete process.env.DB_LANGUAGE;
    });

    afterEach(() => {
      vi.restoreAllMocks();
      if (originalLanguage === undefined) delete process.env.DB_LANGUAGE;
      else process.env.DB_LANGUAGE = originalLanguage;
      fs.rmSync(directory, { recursive: true, force: true });
    });

    it('follows the game automatically by default', () => {
      expect(loadConfig().database?.language).toBe('auto');
    });

    it('preserves an explicit file language and environment override', () => {
      fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({ database: { language: 'ko_KR' } }));
      expect(loadConfig().database?.language).toBe('ko_KR');
      process.env.DB_LANGUAGE = 'zh_CN';
      expect(loadConfig().database?.language).toBe('zh_CN');
    });
  });

});
