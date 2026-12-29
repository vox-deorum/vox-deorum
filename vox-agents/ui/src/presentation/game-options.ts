/** Names what a setup stores, such as `HANDICAP_EMPEROR` or a map's path, as the player's game does. */

import { findMap, gameSettingKey, mapName, normalizeMapScript, type GameOption, type GameOptions, type NamedGameSetting } from '@vox/game/game-settings';
import type { SelectOption } from '@/utils/types';

/** The key a setup's value stands for. A value that is neither a key nor a short name stays as written. */
export function settingKey(field: NamedGameSetting, value: string): string {
  return gameSettingKey(field, value) ?? value;
}

/** Read a name from a key while the game's own is unknown, such as Space Race from `VICTORY_SPACE_RACE`. */
export function keyName(key: string): string {
  if (!key.includes('_')) return key;
  return key.split('_').slice(1).map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ');
}

/** The game's name for a key, or one read from the key. */
export function optionName(listed: readonly GameOption[] | undefined, key: string): string {
  return listed?.find(option => option.key === key)?.name ?? keyName(key);
}

/** The file name of a map script. */
const fileOf = (script: string): string => normalizeMapScript(script).split('\\').pop()!;

/**
 * The map a setup's path starts, found the way the launch does it. An original that a mod replaces is
 * found by its own path. Any other path, such as a mod's folder on another computer, goes by its file name.
 */
export function mapOf(options: GameOptions, script: string): GameOption | undefined {
  const exact = findMap(options, script);
  if (exact && !normalizeMapScript(script).includes('\\mods\\')) return exact;
  return options.maps.find(map => fileOf(map.key) === fileOf(script)) ?? exact;
}

/** The name of a setup's map. */
export function mapTitle(options: GameOptions | undefined, script: string): string {
  return (options && mapOf(options, script)?.name) ?? mapName(script);
}

/** The choice for a value the list lacks, marked once the player's game is known. */
function missingChoice(label: string, value: string, known: boolean): SelectOption {
  return known ? { label, value, description: 'Not in your game' } : { label, value };
}

/** The choices of one list. The setup's own values stay among them when the list lacks them. */
export function choicesOf(listed: readonly GameOption[] | undefined, own: string[]): SelectOption[] {
  const missing = [...new Set(own)].filter(key => key && !listed?.some(option => option.key === key));
  return [
    ...(listed ?? []).map(({ key, name }) => ({ label: name, value: key })),
    ...missing.map(key => missingChoice(keyName(key), key, !!listed)),
  ];
}

/** The maps to choose from. The setup's own maps stay among them, such as an original that a mod replaces. */
export function mapChoices(options: GameOptions | undefined, own: string[]): SelectOption[] {
  const choices = choicesOf(options?.maps ?? [], []);
  for (const script of own.filter(Boolean)) {
    const map = options && mapOf(options, script);
    const value = map?.key ?? script;
    if (!choices.some(choice => choice.value === value)) choices.push(map ? { label: map.name, value } : missingChoice(mapName(script), value, !!options));
  }
  return choices;
}
