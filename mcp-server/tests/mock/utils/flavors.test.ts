/** Focused checks for hidden flavor rules in resolveFlavors. */

import { describe, expect, it } from 'vitest';
import type { FlavorConfig } from '../../../src/utils/strategies/loader.js';
import { resolveFlavors } from '../../../src/utils/strategies/flavors.js';

const config: FlavorConfig = {
  Expansion: {
    NavalGrowth: 'Naval growth',
    NavalTileImprovement: { deriveFrom: 'NavalGrowth' },
    Infrastructure: { hidden: true },
    Visible: ['Label', 'Alias description'],
  },
  Military: {
    Offense: { default: 'Default offense', whenPresent: { Risk: 'Risk offense', Infrastructure: 'Hidden offense' } },
    Risk: 'Risk',
  },
};

describe('resolveFlavors hidden entries', () => {
  it('omits hidden keys from listings, aliases, grouped values and conditional visibility', () => {
    const catalog = resolveFlavors(config, false);

    expect(catalog.rows.map(row => row.Name)).toEqual(['NavalGrowth', 'Label', 'Offense']);
    expect(catalog.keys.has('Label')).toBe(true);
    expect(catalog.keys.has('NavalTileImprovement')).toBe(false);
    expect(catalog.keys.has('Infrastructure')).toBe(false);
    expect(catalog.names.has('NavalGrowth')).toBe(true);
    expect(catalog.names.has('NavalTileImprovement')).toBe(false);
    expect(catalog.descriptions.Expansion).toEqual({ NavalGrowth: 'Naval growth', Label: 'Alias description' });
    expect(catalog.grouped({
      NavalGrowth: 80,
      NavalTileImprovement: 80,
      Infrastructure: 50,
      Visible: 70,
    })).toEqual({ Expansion: { NavalGrowth: 80, Label: 70 } });
    expect(catalog.rows.find(row => row.Name === 'Offense')?.Description).toBe('Default offense');

    // Tactical visibility still applies, while hidden entries stay omitted.
    const tactical = resolveFlavors(config, true);
    expect(tactical.rows.map(row => row.Name)).toEqual(['NavalGrowth', 'Label', 'Offense', 'Risk']);
    expect(tactical.rows.find(row => row.Name === 'Offense')?.Description).toBe('Risk offense');
  });

  it('computes fixed 50 and derived values from effective visible values', () => {
    const catalog = resolveFlavors(config, false);

    expect(catalog.hiddenValues({ NavalGrowth: 80 })).toEqual({ NavalTileImprovement: 80, Infrastructure: 50 });
    expect(catalog.hiddenValues({ NavalGrowth: 0 })).toEqual({ NavalTileImprovement: 0, Infrastructure: 50 });
    expect(catalog.hiddenValues({})).toEqual({ NavalTileImprovement: 50, Infrastructure: 50 });
  });

  it('rejects unknown and chained derivation sources', () => {
    expect(() => resolveFlavors({ Group: { Target: { deriveFrom: 'Missing' } } }, false))
      .toThrow(/visible canonical flavor/);
    expect(() => resolveFlavors({
      Group: { Source: 'Source', Middle: { deriveFrom: 'Source' }, Target: { deriveFrom: 'Middle' } },
    }, false)).toThrow(/visible canonical flavor/);
  });
});
