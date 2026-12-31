/**
 * @module tests/mock/web/debug-routes
 *
 * Supertest coverage for the Debug page routes. Temp folders stand in for the four log
 * sources, Civ 5's config.ini, and its MODS folder, so no real install is touched.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { listenForTest } from '../../../../../scripts/tests/loopback-server.js';
import express from 'express';
import fs, { type FileHandle } from 'fs/promises';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { Readable } from 'stream';

import { createDebugRoutes, type DebugPaths } from '../../../../src/web/routes/debug.js';
import { createLogBundle } from '../../../../src/utils/debug/log-bundle.js';
import * as runtime from '../../../../src/agents/runtime/services.js';
import * as saving from '../../../../src/game/save-game.js';
import { processManager } from '../../../../src/agents/runtime/process-manager.js';
import { sessionRegistry } from '../../../../src/agents/runtime/session-registry.js';

let root: string;
let paths: DebugPaths;

/** Serve debug routes that read from the temp folders, until the test ends. */
function serveDebug() {
  const app = express();
  app.use(express.json());
  app.use('/api/debug', createDebugRoutes(async () => paths));
  return listenForTest(app);
}

/** Collect a binary response body into a Buffer. */
function binaryParser(res: NodeJS.ReadableStream, callback: (error: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

/** Read every entry of a zip through its central directory. Supports stored and deflated entries. */
function unzip(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);

  for (let i = 0; i < count; i++) {
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8'));

    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'vd-debug-'));
  paths = {
    dirs: {
      agents: path.join(root, 'vox-agents', 'logs'),
      bridge: path.join(root, 'bridge-service', 'logs'),
      mcp: path.join(root, 'mcp-server', 'logs'),
      civ5: path.join(root, 'civ5', 'Logs')
    },
    civConfigPath: path.join(root, 'civ5', 'config.ini'),
    civModsDir: path.join(root, 'civ5', 'MODS')
  };
  await fs.mkdir(paths.dirs.agents, { recursive: true });
  await fs.mkdir(paths.dirs.civ5, { recursive: true });
  await fs.mkdir(path.join(paths.civModsDir, 'Vox Deorum (v1)'), { recursive: true });
  await fs.writeFile(path.join(paths.dirs.agents, 'combined.log'), '{"level":"info","message":"hello"}\n');
  await fs.writeFile(path.join(paths.dirs.agents, 'notes.txt'), 'not a log');
  await fs.writeFile(path.join(paths.dirs.civ5, 'Lua.log'), '[1.0] Vox Deorum: loaded\n');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

describe('debug routes', () => {
  describe('POST /api/debug/exit', () => {
    const closer = vi.fn(async () => {});
    let shutdown: ReturnType<typeof vi.spyOn>;
    let save: ReturnType<typeof vi.spyOn>;

    /** Exit with a choice made about what was open at that moment. */
    async function exit(choice: object) {
      const server = await serveDebug();
      const { launch, game } = (await request(server).get('/api/debug/exit')).body;
      return request(server).post('/api/debug/exit').send({ launch, game, ...choice });
    }

    beforeEach(() => {
      shutdown = vi.spyOn(processManager, 'shutdown').mockResolvedValue();
      save = vi.spyOn(saving, 'saveOpenGame').mockResolvedValue({ name: 'Rome' });
      vi.spyOn(runtime, 'desktopCloser').mockResolvedValue(closer);
      vi.spyOn(runtime, 'closableGame').mockResolvedValue({ pid: 100, inGame: true, connection: 1 });
    });

    it('saves the game, then closes Civ V', async () => {
      const res = await exit({ closeDesktop: true });
      expect(res.status).toBe(202);
      expect(res.body.saveName).toBe('Rome');
      expect(runtime.desktopCloser).toHaveBeenCalledWith(100, undefined, true);
      expect(shutdown).toHaveBeenCalledWith('K', expect.any(Function));
    });

    it('closes nothing after a failed save, unless the player accepts that', async () => {
      save.mockResolvedValue({ problem: 'Not now.' });
      const refused = await exit({ closeDesktop: true });
      expect(refused.status).toBe(409);
      expect(refused.body.reason).toBe('saveFailed');
      expect(shutdown).not.toHaveBeenCalled();

      expect((await exit({ closeDesktop: true, withoutSaving: true })).status).toBe(202);
      expect(shutdown).toHaveBeenCalledWith('K', expect.any(Function));
    });

    it('only asks Civ V to close outside a game with the mods, where nothing was saved', async () => {
      vi.mocked(runtime.closableGame).mockResolvedValue({ pid: 100, inGame: false, connection: 1 });
      expect((await exit({ closeDesktop: true })).status).toBe(202);
      expect(save).not.toHaveBeenCalled();
      expect(runtime.desktopCloser).toHaveBeenCalledWith(100, undefined, false);
    });

    it('leaves Civ V alone when only Vox Deorum exits', async () => {
      expect((await exit({ closeDesktop: false })).status).toBe(202);
      expect(save).not.toHaveBeenCalled();
      expect(shutdown).toHaveBeenCalledWith('Q', undefined);
    });

    it('lets the Bridge identify a connected game without a session PID', async () => {
      vi.mocked(runtime.closableGame).mockResolvedValue({ pid: null, inGame: true, connection: 1 });
      expect((await exit({ closeDesktop: true })).status).toBe(202);
      expect(runtime.desktopCloser).toHaveBeenCalledWith(null, undefined, true);
      expect(save).toHaveBeenCalledOnce();
    });

    it('exits Vox Deorum if Civ V already closed while the dialog was open', async () => {
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValueOnce({ getStatus: () => ({ id: 'ended' }) } as never);
      vi.mocked(runtime.closableGame).mockResolvedValueOnce({ pid: 100, inGame: true, connection: 1 })
        .mockResolvedValue(undefined);
      expect((await exit({ closeDesktop: true })).status).toBe(202);
      expect(save).not.toHaveBeenCalled();
      expect(runtime.desktopCloser).not.toHaveBeenCalled();
      expect(shutdown).toHaveBeenCalledWith('Q', undefined);
    });

    it('skips the save if the process is gone before Bridge disconnects', async () => {
      vi.mocked(runtime.desktopCloser).mockResolvedValue(undefined);
      expect((await exit({ closeDesktop: true })).status).toBe(202);
      expect(save).not.toHaveBeenCalled();
      expect(shutdown).toHaveBeenCalledWith('Q', undefined);
    });

    it('closes nothing when another game was loaded since the choice', async () => {
      vi.mocked(runtime.closableGame).mockResolvedValueOnce({ pid: 100, inGame: true, connection: 0 });
      expect((await exit({ closeDesktop: true })).status).toBe(409);
      expect(shutdown).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/debug/status', () => {
    it('lists .log files per source and gives empty lists for missing folders', async () => {
      const res = await request(await serveDebug()).get('/api/debug/status');

      expect(res.status).toBe(200);
      expect(res.body.civLogging).toBe(false);
      expect(res.body.sources.agents.map((file: { name: string }) => file.name)).toEqual(['combined.log']);
      expect(res.body.sources.civ5.map((file: { name: string }) => file.name)).toEqual(['Lua.log']);
      expect(res.body.sources.bridge).toEqual([]);
      expect(res.body.sources.mcp).toEqual([]);
    });
  });

  describe('PUT /api/debug/civ-logging', () => {
    it('writes LoggingEnabled on and off, creating config.ini when missing', async () => {
      const server = await serveDebug();

      const on = await request(server).put('/api/debug/civ-logging').send({ enabled: true });
      expect(on.status).toBe(200);
      expect(on.body).toEqual({ civLogging: true });
      expect((await request(server).get('/api/debug/status')).body.civLogging).toBe(true);

      const off = await request(server).put('/api/debug/civ-logging').send({ enabled: false });
      expect(off.body).toEqual({ civLogging: false });
      expect((await request(server).get('/api/debug/status')).body.civLogging).toBe(false);
    });

    it('keeps unrelated config.ini settings', async () => {
      await fs.writeFile(paths.civConfigPath, '[CONFIG]\nSyncRandSeed = 7\n[DEBUG]\nLoggingEnabled = 0\n');

      await request(await serveDebug()).put('/api/debug/civ-logging').send({ enabled: true });

      const content = await fs.readFile(paths.civConfigPath, 'utf-8');
      expect(content).toContain('SyncRandSeed = 7');
      expect(content).toMatch(/LoggingEnabled\s*=\s*1/);
    });

    it('leaves config.ini untouched when it exists but cannot be read', async () => {
      const original = '[CONFIG]\nSyncRandSeed = 7\n[DEBUG]\nLoggingEnabled = 0\n';
      await fs.writeFile(paths.civConfigPath, original);
      vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));

      const res = await request(await serveDebug()).put('/api/debug/civ-logging').send({ enabled: true });

      expect(res.status).toBe(500);
      expect(await fs.readFile(paths.civConfigPath, 'utf-8')).toBe(original);
    });

    it('rejects a non-boolean value', async () => {
      const res = await request(await serveDebug()).put('/api/debug/civ-logging').send({ enabled: 'yes' });
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/debug/logs/:source/:file', () => {
    it('returns a listed file in full', async () => {
      const res = await request(await serveDebug()).get('/api/debug/logs/civ5/Lua.log');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ source: 'civ5', name: 'Lua.log', truncated: false });
      expect(res.body.content).toContain('loaded');
    });

    it('returns 404 for unknown sources, unlisted files, and paths outside the folder', async () => {
      const server = await serveDebug();
      expect((await request(server).get('/api/debug/logs/secrets/combined.log')).status).toBe(404);
      expect((await request(server).get('/api/debug/logs/agents/notes.txt')).status).toBe(404);
      expect((await request(server).get(`/api/debug/logs/agents/${encodeURIComponent('../../civ5/config.ini')}`)).status).toBe(404);
    });

    it('returns only the tail of a large file, starting at a whole line', async () => {
      // G3 allows the last 512 KB of a log.
      const tailLimit = 512 * 1024;
      const line = `${'x'.repeat(99)}\n`;
      const lineCount = Math.ceil(tailLimit / line.length) + 50;
      await fs.writeFile(path.join(paths.dirs.agents, 'combined.log'), line.repeat(lineCount) + 'last line\n');

      const res = await request(await serveDebug()).get('/api/debug/logs/agents/combined.log');

      expect(res.status).toBe(200);
      expect(res.body.truncated).toBe(true);
      expect(res.body.content.length).toBeLessThanOrEqual(tailLimit);
      expect(res.body.content.startsWith('x'.repeat(99))).toBe(true);
      expect(res.body.content.endsWith('last line\n')).toBe(true);
    });
  });

  describe('GET /api/debug/bundle', () => {
    it('streams a zip with each source folder and a setup summary', async () => {
      const res = await request(await serveDebug()).get('/api/debug/bundle').buffer(true).parse(binaryParser);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/zip');
      expect(res.headers['content-disposition']).toMatch(/attachment; filename="vox-deorum-logs-.*\.zip"/);

      const entries = unzip(res.body as Buffer);
      expect([...entries.keys()].sort()).toEqual(['civ5/Lua.log', 'setup.txt', 'vox-agents/combined.log']);
      expect(entries.get('civ5/Lua.log')).toContain('loaded');
      expect(entries.get('setup.txt')).toContain('Vox Deorum (v1)');
    });

    it('bundles only the newest service logs but every Civ 5 log', async () => {
      const old = new Date(Date.UTC(2026, 0, 1));
      await fs.writeFile(path.join(paths.dirs.agents, 'combined1.log'), 'newer\n');
      await fs.utimes(path.join(paths.dirs.agents, 'combined.log'), old, old);
      await fs.writeFile(path.join(paths.dirs.agents, 'error1.log'), 'newer error\n');
      await fs.writeFile(path.join(paths.dirs.agents, 'error.log'), 'older error\n');
      await fs.utimes(path.join(paths.dirs.agents, 'error.log'), old, old);
      await fs.writeFile(path.join(paths.dirs.civ5, 'xml.log'), 'xml\n');
      await fs.utimes(path.join(paths.dirs.civ5, 'xml.log'), old, old);

      const res = await request(await serveDebug()).get('/api/debug/bundle').buffer(true).parse(binaryParser);

      const entries = unzip(res.body as Buffer);
      expect([...entries.keys()].sort()).toEqual([
        'civ5/Lua.log', 'civ5/xml.log', 'setup.txt', 'vox-agents/combined1.log', 'vox-agents/error1.log',
      ]);
      expect(entries.has('vox-agents/error.log')).toBe(false);
    });

    it('takes only the newest bytes of an oversized file', async () => {
      await fs.writeFile(path.join(paths.dirs.civ5, 'Lua.log'), 'old line\nnew line\n');

      const bundle = await createLogBundle({ dirs: paths.dirs, modsDir: paths.civModsDir, civLogging: true, version: 'test', tailBytes: 9 });
      const chunks: Buffer[] = [];
      for await (const chunk of bundle.stream) chunks.push(chunk as Buffer);

      expect(unzip(Buffer.concat(chunks)).get('civ5/Lua.log')).toBe('new line\n');
    });

    it('fails the zip stream and closes every file when a read breaks mid-download', async () => {
      const realOpen = fs.open;
      const opened: Readable[] = [];
      vi.spyOn(fs, 'open').mockImplementation(async (file, ...rest) => {
        if (String(file).endsWith('combined.log')) {
          const broken = new Readable({ read() { this.destroy(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })); } });
          opened.push(broken);
          return { createReadStream: () => broken } as unknown as FileHandle;
        }
        const handle = await realOpen(file, ...rest);
        const createReadStream = handle.createReadStream.bind(handle);
        handle.createReadStream = (options) => {
          const stream = createReadStream(options);
          opened.push(stream);
          return stream;
        };
        return handle;
      });

      const bundle = await createLogBundle({ dirs: paths.dirs, modsDir: paths.civModsDir, civLogging: true, version: 'test' });
      const drain = async () => {
        for await (const _chunk of bundle.stream) { /* discard */ }
      };

      await expect(drain()).rejects.toThrow('EIO');
      expect(opened).toHaveLength(2);
      expect(opened.every(stream => stream.destroyed)).toBe(true);
    });

    it('skips a file it cannot open and notes it in the summary', async () => {
      const realOpen = fs.open;
      vi.spyOn(fs, 'open').mockImplementation(async (file, ...rest) => {
        if (String(file).endsWith('Lua.log')) throw new Error('EBUSY: resource busy or locked');
        return realOpen(file, ...rest);
      });

      const res = await request(await serveDebug()).get('/api/debug/bundle').buffer(true).parse(binaryParser);

      expect(res.status).toBe(200);
      const entries = unzip(res.body as Buffer);
      expect(entries.has('civ5/Lua.log')).toBe(false);
      expect(entries.has('vox-agents/combined.log')).toBe(true);
      expect(entries.get('setup.txt')).toContain('civ5/Lua.log');
    });
  });
});
