/**
 * Tests for Civ 5 localization tag stripping.
 */
import { describe, it, expect } from 'vitest';
import { stripTags } from '../../../../src/database/helpers/localized.js';

describe('stripTags', () => {
  it('leaves ordinary game text unchanged', () => {
    expect(stripTags('Requires Bronze Working.')).toBe('Requires Bronze Working.');
  });

  it('turns formatted game text into readable lines with amounts and link labels intact', () => {
    const input =
      '[COLOR_YELLOW]Walls[ENDCOLOR][NEWLINE][NEWLINE]' +
      '[ICON_BULLET]+5 [ICON_STRENGTH] Defense[SPACE]and[TAB]+1 [ICON_GOLD]Gold[NEWLINE]' +
      '[ICON_BULLET]See [LINK=CONCEPT_CITY_DEFENSE]City Defense[\\LINK]';
    expect(stripTags(input)).toBe('Walls\n* +5 Defense and +1 Gold\n* See City Defense');
  });
});
