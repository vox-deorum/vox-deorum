/** Exercise startup against real cache files without waiting five seconds per retry. */
import { expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';

const { deadline, probe, managerError } = vi.hoisted(() => ({ deadline: vi.fn(), probe: vi.fn(), managerError: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: deadline }));
vi.mock('child_process', () => ({ exec: probe }));
// Capture the errors DatabaseManager logs between retries.
vi.mock('../../../src/utils/logger.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/utils/logger.js')>();
  return {
    ...actual,
    createLogger: (context: string) => {
      const child = actual.createLogger(context);
      return context === 'DatabaseManager' ? Object.assign(child, { error: managerError }) : child;
    },
  };
});

it('should wait for readable caches under Documents before allowing read-only queries', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-db-startup-'));
  vi.stubEnv('DB_DOCUMENTS_PATH', '');
  vi.stubEnv('USERPROFILE', profile);
  probe.mockImplementation((_command, callback) => callback(new Error('Documents probe unavailable')));
  let advanceDeadline!: () => void;
  deadline.mockImplementation(() => new Promise<void>(resolve => { advanceDeadline = resolve; }));

  const { config } = await import('../../../src/utils/config.js');
  // Ignore a local config.json override so the Windows probe and fallback are exercised.
  delete config.database!.documentsPath;
  const { DatabaseManager } = await import('../../../src/database/manager.js');
  const manager = new DatabaseManager();
  manager.setLanguage('auto');
  const cache = path.join(profile, 'Documents', 'My Games', "Sid Meier's Civilization 5", 'cache');
  const mainPath = path.join(cache, 'Civ5DebugDatabase.db');
  const textPath = path.join(cache, 'Localization-Merged.db');
  try {
    await fs.mkdir(cache, { recursive: true });
    new Database(mainPath).exec("CREATE TABLE Units (ID INTEGER, Type TEXT); INSERT INTO Units VALUES (9, 'UNIT_FIXTURE');").close();

    const ready = manager.initialize();
    await vi.waitFor(() => expect(deadline.mock.calls).toEqual([[5000]]), { interval: 1 });
    expect(manager.isInitialized()).toBe(false);
    expect(() => manager.getDatabase()).toThrow();
    // A missing cache file is reported by SQLite when it opens the file.
    expect(managerError).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ code: 'SQLITE_CANTOPEN' }));

    // An existing file is still unusable if SQLite cannot read it.
    await fs.writeFile(textPath, 'Incomplete SQLite cache');
    advanceDeadline();
    await vi.waitFor(() => expect(deadline.mock.calls).toEqual([[5000], [5000]]), { interval: 1 });
    expect(manager.isInitialized()).toBe(false);

    await fs.unlink(textPath);
    new Database(textPath).exec(`
      CREATE TABLE LocalizedText (Language TEXT, Tag TEXT, Text TEXT);
      INSERT INTO LocalizedText VALUES ('en_US', 'TXT_KEY_FIXTURE_UNIT', 'Fixture unit');
    `).close();
    advanceDeadline();
    await ready;

    expect(probe).toHaveBeenCalledOnce();
    expect(manager.isInitialized()).toBe(true);
    const rules = manager.getDatabase();
    const units = rules.selectFrom('Units').select(['ID', 'Type']);
    expect(await units.execute()).toEqual([{ ID: 9, Type: 'UNIT_FIXTURE' }]);
    expect(await manager.localize('TXT_KEY_FIXTURE_UNIT')).toBe('Fixture unit');
    await expect(rules.deleteFrom('Units').execute()).rejects.toMatchObject({ code: 'SQLITE_READONLY' });
    expect(enumMappings).not.toHaveProperty('UnitType');

    await manager.close();
    expect(manager.isInitialized()).toBe(false);
    expect(() => manager.getDatabase()).toThrow();
    await expect(units.execute()).rejects.toThrow();
    await expect(manager.localize('TXT_KEY_FIXTURE_UNIT')).rejects.toThrow();
  } finally {
    await manager.close();
    vi.unstubAllEnvs();
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});
