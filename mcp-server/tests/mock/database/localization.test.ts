/** Test localization against one immutable SQLite fixture. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import type { DB as LocalizationDB } from '../../../src/database/localization.js';
import { DatabaseManager } from '../../../src/database/manager.js';

describe('DatabaseManager localization', () => {
  const manager = new DatabaseManager();

  beforeAll(() => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE LocalizedText (Language TEXT, Tag TEXT, Text TEXT);
      INSERT INTO LocalizedText VALUES
        ('en_US', 'TXT_KEY_FILLED', 'Filled [NEWLINE]text'),
        ('en_US', 'TXT_KEY_LABEL', 'English label'),
        ('de_DE', 'TXT_KEY_LABEL', 'Deutsche Bezeichnung'),
        ('en_US', 'TXT_KEY_EMPTY_HELP', 'English help'),
        ('de_DE', 'TXT_KEY_EMPTY_HELP', ''),
        ('de_DE', 'TXT_KEY_FILLED', NULL),
        ('en_US', 'TXT_KEY_WRAPPER', 'See {TXT_KEY_LABEL}');
    `);
    Object.assign(manager, { localizationDb: new Kysely<LocalizationDB>({ dialect: new SqliteDialect({ database: sqlite }) }) });
  });
  beforeEach(() => manager.setLanguage('en_US'));
  afterAll(() => manager.close());

  it('should use the newly selected language for nested objects and arrays', async () => {
    const input = { Panel: { Label: 'TXT_KEY_LABEL' }, Rows: ['TXT_KEY_LABEL'] };
    expect(await manager.localizeObject(input)).toEqual({ Panel: { Label: 'English label' }, Rows: ['English label'] });
    manager.setLanguage('de_DE');
    expect(await manager.localizeObject(input)).toEqual({ Panel: { Label: 'Deutsche Bezeichnung' }, Rows: ['Deutsche Bezeichnung'] });
  });

  it('should fall back for missing and null text while preserving empty translations', async () => {
    manager.setLanguage('de_DE');
    expect(await manager.localize('TXT_KEY_FILLED')).toBe('Filled [NEWLINE]text');
    expect(await manager.localize('TXT_KEY_EMPTY_HELP')).toBe('');
    expect(await manager.localize('TXT_KEY_MISSING')).toBe('TXT_KEY_MISSING');
    expect(await manager.localizeObject({
      MissingRow: 'TXT_KEY_WRAPPER', NullText: 'TXT_KEY_FILLED', MissingKey: 'TXT_KEY_MISSING',
      Empty: 'TXT_KEY_EMPTY_HELP', Embedded: 'See {TXT_KEY_EMPTY_HELP}.',
    })).toEqual({
      MissingRow: 'See Deutsche Bezeichnung', NullText: 'Filled \ntext', MissingKey: 'TXT_KEY_MISSING',
      Empty: '', Embedded: 'See .',
    });
  });

  it('should use English until auto is verified', async () => {
    manager.setLanguage('de_DE');
    manager.setLanguage('auto');
    expect(await manager.localize('TXT_KEY_LABEL')).toBe('English label');
  });

  it('should keep a pending response in its starting language', async () => {
    manager.setLanguage('de_DE');
    const pending = manager.localizeObject({ Label: 'TXT_KEY_WRAPPER' });
    manager.setLanguage('en_US');
    expect(await pending).toEqual({ Label: 'See Deutsche Bezeichnung' });
  });
});
