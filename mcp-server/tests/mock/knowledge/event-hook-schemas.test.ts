import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildHookSummary } from '../../../docs/events/extract-cpp-callhooks.js';
import { eventSchemas } from '../../../src/knowledge/schema/events/index.js';

const civ5DllPath = fileURLToPath(new URL('../../../../civ5-dll/', import.meta.url));
const summary = JSON.parse(readFileSync(new URL(
  '../../../docs/events/game-events-summary.json', import.meta.url,
), 'utf8')) as {
  forwarded: string[];
  missingNativeSchema: string[];
};

describe('DLL game hook inventory', () => {
  it('should have an MCP schema for each forwarded hook', () => {
    expect(summary.forwarded.length).toBeGreaterThan(0);
    expect(summary.forwarded.filter(name => !Object.hasOwn(eventSchemas, name))).toEqual([]);
  });

  it('should have a native schema for each hook the DLL does not blacklist', () => {
    expect(summary.missingNativeSchema).toEqual([]);
  });

  it.skipIf(!existsSync(join(civ5DllPath, 'CvGameCoreDLL_Expansion2')))(
    'should match the inventory rebuilt from the DLL sources', () => {
      expect(buildHookSummary(civ5DllPath),
        'Refresh the inventory with node mcp-server/docs/events/extract-cpp-callhooks.js --summary-only',
      ).toEqual(summary);
    },
  );
});
