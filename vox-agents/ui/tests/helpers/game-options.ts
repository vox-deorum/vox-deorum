import type { GameOption, GameOptions } from '@vox/game/game-settings'

/** Build options from key and name pairs. */
const list = (entries: Record<string, string>): GameOption[] => Object.entries(entries).map(([key, name]) => ({ key, name }))

/** What a modded game offers: an extra era, a civilization only a person can play, and a map that replaces an original. */
export function gameOptions(): GameOptions {
  return {
    civilizations: [
      { key: 'CIVILIZATION_ATLANTIS', name: 'Atlantis', computer: false },
      { key: 'CIVILIZATION_ROME', name: 'Rome', computer: true },
      { key: 'CIVILIZATION_ZULU', name: 'The Zulus', computer: true },
    ],
    maps: list({
      'Assets\\Maps\\Communitu_79a.lua': 'Communitu_79a v3', 'Assets\\Maps\\Highlands.lua': 'Highlands for VP',
      'Assets\\DLC\\Expansion\\Maps\\Lakes.lua': 'Great Lakes',
    }),
    otherMaps: list({
      'Assets\\DLC\\Expansion\\Maps\\Highlands.lua': 'Old Highlands',
      'C:\\Games\\MODS\\(2) Vox Populi\\Mapscripts\\Communitu_79a.lua': 'Communitu_79a v3',
    }),
    sizes: [
      { key: 'WORLDSIZE_TINY', name: 'Tiny', players: 4, cityStates: 8 },
      { key: 'WORLDSIZE_STANDARD', name: 'Standard', players: 8, cityStates: 16 },
      { key: 'WORLDSIZE_GIANT', name: 'Giant', players: 16, cityStates: 30 },
    ],
    difficulties: list({ HANDICAP_PRINCE: 'Prince', HANDICAP_EMPEROR: 'Emperor' }),
    speeds: list({ GAMESPEED_QUICK: 'Quick', GAMESPEED_STANDARD: 'Standard', GAMESPEED_EPIC: 'Epic' }),
    eras: list({ ERA_ANCIENT: 'Ancient Era', ERA_ENLIGHTENMENT: 'Enlightenment Era' }),
    climates: list({ CLIMATE_TEMPERATE: 'Temperate', CLIMATE_ARID: 'Arid' }),
    seaLevels: list({ SEALEVEL_LOW: 'Low', SEALEVEL_MEDIUM: 'Medium' }),
    victories: list({ VICTORY_TIME: 'Time', VICTORY_SPACE_RACE: 'Science' }),
    maxPlayers: 16,
    maxCityStates: 30,
    defaults: {
      mapScript: 'Assets\\Maps\\Communitu_79a.lua', difficulty: 'HANDICAP_PRINCE', speed: 'GAMESPEED_STANDARD',
      era: 'ERA_ANCIENT', climate: 'CLIMATE_TEMPERATE', seaLevel: 'SEALEVEL_MEDIUM',
    },
  }
}
