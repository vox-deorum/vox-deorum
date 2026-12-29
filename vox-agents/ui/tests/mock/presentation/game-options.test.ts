import { describe, expect, it } from 'vitest';
import { choicesOf, mapChoices, mapTitle, optionName, tacticalDifficulties } from '@/presentation/game-options';
import { gameOptions } from '../../helpers/game-options.js';

const options = gameOptions();

describe('names of the player\'s game', () => {
  it('uses the game\'s name, and one read from the key until it is known', () => {
    expect(optionName(options.eras, 'ERA_ENLIGHTENMENT')).toBe('Enlightenment Era');
    expect(optionName(undefined, 'VICTORY_SPACE_RACE')).toBe('Space Race');
  });

  it.each([
    ['the short path', 'assets/maps/highlands.lua', 'Highlands for VP'],
    ['an original that a mod replaces', 'Assets\\DLC\\Expansion\\Maps\\Highlands.lua', 'Old Highlands'],
    ['the installed path of a mod\'s map', 'C:\\Games\\MODS\\(2) Vox Populi\\Mapscripts\\Communitu_79a.lua', 'Communitu_79a v3'],
    ['a mod folder of another computer', 'D:/Other/MODS/(2) Vox Populi/Mapscripts/Communitu_79a.lua', 'Communitu_79a v3'],
    ['the short path of a map from an expansion', 'Assets/Maps/Lakes.lua', 'Great Lakes'],
    ['a map the game lacks', 'Assets\\Maps\\Inland_Sea.lua', 'Inland Sea'],
  ])('names the map behind %s', (_case, script, name) => {
    expect(mapTitle(options, script)).toBe(name);
  });

  it('keeps a value the game lacks, and marks it only once the game is known', () => {
    const lost = (listed: typeof options.eras | undefined) => choicesOf(listed, ['ERA_LOST', 'ERA_LOST', '']).filter(choice => choice.value === 'ERA_LOST');
    expect(lost(undefined)).toEqual([{ label: 'Lost', value: 'ERA_LOST' }]);
    expect(lost(options.eras)).toEqual([{ label: 'Lost', value: 'ERA_LOST', description: 'Not in your game' }]);
  });

  it('offers only the difficulties whose tactics differ, plus the one a setup already uses', () => {
    const difficulties = ['PRINCE', 'KING', 'EMPEROR', 'DEITY'].map(level => ({ key: `HANDICAP_${level}`, name: `The ${level}` }));
    const offered = (known: boolean, ...own: string[]) => tacticalDifficulties(known ? { ...options, difficulties } : undefined, own);
    const first = { label: 'Same as difficulty', value: '' };
    expect(offered(false, '').map(choice => choice.value)).toEqual(['', 'HANDICAP_WARLORD', 'HANDICAP_EMPEROR', 'HANDICAP_DEITY']);
    expect(offered(true, '')).toEqual([first, { label: 'The EMPEROR', value: 'HANDICAP_EMPEROR' }, { label: 'The DEITY', value: 'HANDICAP_DEITY' }]);
    expect(offered(true, 'HANDICAP_KING')[1]).toEqual({ label: 'The KING', value: 'HANDICAP_KING' });
    expect(offered(true, 'HANDICAP_LOST').at(-1)).toMatchObject({ value: 'HANDICAP_LOST', description: 'Not in your game' });
  });

  it('adds only maps that the list does not have yet', () => {
    const extra = (...own: string[]) => mapChoices(options, own).slice(options.maps.length);
    expect(extra('', 'Assets/Maps/Lakes.lua', 'C:\\Games\\MODS\\(2) Vox Populi\\Mapscripts\\Communitu_79a.lua')).toEqual([]);
    expect(extra('Assets\\DLC\\Expansion\\Maps\\Highlands.lua')).toMatchObject([{ label: 'Old Highlands' }]);
    expect(extra('Assets\\Maps\\Gone.lua')).toMatchObject([{ label: 'Gone', description: 'Not in your game' }]);
  });
});
