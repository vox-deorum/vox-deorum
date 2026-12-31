/** Says in words what a saved setup is: who leads the players, and which game it starts. */

import { automaticMapSize, majorSeats, type GameOptions } from '@vox/game/game-settings';
import { mapTitle, optionName, settingKey } from '@/presentation/game-options';
import type { Model, PlayerConfig, StrategistSessionConfig } from '@/utils/types';

/** Who leads a civilization: the person, an LLM, Vox Populi, or the person setting only its strategy. */
export type PlayerLead = 'you' | 'direct' | 'llm' | 'vp';

/** Reads who leads a configured player. */
export function leadOf({ strategist }: PlayerConfig): Exclude<PlayerLead, 'you'> {
  if (strategist === 'human-strategist') return 'direct';
  return strategist === 'none-strategist' || strategist === 'null-strategist' ? 'vp' : 'llm';
}

/** Counts the players an LLM leads. An entry for the seat a person plays does not count. */
export function countLlmLeaders(config: StrategistSessionConfig): number {
  return Object.entries(config.llmPlayers).filter(([seat, player]) => (config.autoPlay || seat !== '0') && leadOf(player) === 'llm').length;
}

/** Puts a number before a noun, as in "1 rival" and "7 rivals". */
export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Names the leaders a game has, by its number of LLM leaders. */
export function describeLeaders(llmLeaders: number): string {
  return llmLeaders ? plural(llmLeaders, 'LLM leader') : 'Vox Populi leaders';
}

/** Whether every civilization plays itself, so the person only watches. */
export function isWatchOnly(config: StrategistSessionConfig): boolean {
  return config.autoPlay && !Object.values(config.llmPlayers).some(player => leadOf(player) === 'direct');
}

/** Whether a setup has any LLM: a leader, or the diplomat that every listed Vox Populi leader has. */
export function usesLlm(config: StrategistSessionConfig): boolean {
  return Object.keys(config.llmPlayers).some(seat => config.autoPlay || seat !== '0');
}

/** The provider and name behind a model reference, following the names in the settings. */
function modelBehind(reference: Model | string | undefined, llms: Record<string, Model | string>): string | undefined {
  const seen = new Set<string>();
  let entry = reference;
  while (typeof entry === 'string' && llms[entry] !== undefined && !seen.has(entry)) {
    seen.add(entry);
    entry = llms[entry];
  }
  return typeof entry === 'object' ? `${entry.provider}/${entry.name}` : entry?.replace(/@[^@/]*$/, '');
}

/** Whether any LLM of a setup runs on the Main AI: a player without a default model of its own, or with the same one. */
export function usesMainAi(config: StrategistSessionConfig, settings: Record<string, Model | string>): boolean {
  const mainAi = modelBehind(settings.default, settings);
  return Object.entries(config.llmPlayers).some(([seat, { llms }]) => (config.autoPlay || seat !== '0')
    && (llms?.default === undefined || modelBehind(llms.default, { ...settings, ...llms }) === mainAi));
}

/** Counts the players Vox Populi leads, including the one that makes the number even. */
export function countVpLeaders(config: StrategistSessionConfig): number {
  return majorSeats(config) - countLlmLeaders(config) - (isWatchOnly(config) ? 0 : 1);
}

/**
 * Says who leads the players: "3 LLM leaders, the rest Vox Populi". The player can open a game of any size
 * with the setup, so Vox Populi leaders are only counted with `autoPlay`, which always starts a new game.
 */
export function describePlayers(config: StrategistSessionConfig): string {
  const llm = countLlmLeaders(config);
  const vp = countVpLeaders(config);
  const vpLeaders = config.autoPlay ? plural(vp, 'Vox Populi leader') : llm ? 'the rest Vox Populi' : 'Vox Populi leaders';
  const parts = [
    ...(llm ? [describeLeaders(llm)] : []),
    ...(vp ? [`${vpLeaders}${!llm && usesLlm(config) ? ' with LLM diplomats' : ''}`] : []),
  ].join(', ');
  return config.autoPlay && !isWatchOnly(config) ? `You set strategy: ${parts}` : parts;
}

/** Says which game starts: "Communitu 79a, Standard, Prince, Standard speed". Names come from the player's game once known. */
export function describeGame(config: StrategistSessionConfig, options?: GameOptions): string {
  const { game = {}, production, repetition } = config;
  const script = game.mapScript || config.mapScript;
  const difficulty = settingKey('difficulty', game.difficulty ?? '');
  const tactics = settingKey('difficulty', game.tacticalSearchDifficulty ?? '');
  const parts = [
    script ? mapTitle(options, script) : 'Last map used',
    optionName(options?.sizes, game.mapSize ? settingKey('mapSize', game.mapSize) : automaticMapSize(majorSeats(config))),
    difficulty ? optionName(options?.difficulties, difficulty) : 'last difficulty',
    ...(tactics && tactics !== difficulty ? [`${optionName(options?.difficulties, tactics)} tactics`] : []),
    `${game.speed ? optionName(options?.speeds, settingKey('speed', game.speed)) : 'last'} speed`,
  ];
  if (production && production !== 'none') parts.push(production.charAt(0).toUpperCase() + production.slice(1));
  if (repetition === 'auto') parts.push('repeats');
  else if (typeof repetition === 'number' && repetition > 1) parts.push(plural(repetition, 'game'));
  return parts.join(', ');
}

/** Names only what a setup chose about its game, leaving out what every game has: "Pangaea, Emperor, Quick speed, 3 games". */
export function describeChoices(config: StrategistSessionConfig, options?: GameOptions): string {
  const { game = {}, repetition } = config;
  const script = game.mapScript || config.mapScript;
  const size = settingKey('mapSize', game.mapSize ?? '');
  const difficulty = settingKey('difficulty', game.difficulty ?? '');
  const tactics = settingKey('difficulty', game.tacticalSearchDifficulty ?? '');
  const speed = settingKey('speed', game.speed ?? '');
  return [
    ...(script ? [mapTitle(options, script)] : []),
    ...(size && size !== automaticMapSize(majorSeats(config)) ? [optionName(options?.sizes, size)] : []),
    ...(difficulty ? [optionName(options?.difficulties, difficulty)] : []),
    ...(tactics && tactics !== difficulty ? [`${optionName(options?.difficulties, tactics)} tactics`] : []),
    ...(speed && speed !== 'GAMESPEED_STANDARD' ? [`${optionName(options?.speeds, speed)} speed`] : []),
    ...(repetition === 'auto' ? ['Repeats'] : typeof repetition === 'number' && repetition > 1 ? [plural(repetition, 'game')] : []),
  ].join(', ');
}

/** Names a model by its ID or by its name in the settings: "openai/gpt-5.6" is "gpt-5.6". */
export function modelName(reference: string, llms: Record<string, Model | string>): string {
  let current = reference;
  // The settings can chain names. A chain that never ends is an error the start reports.
  for (let step = 0; step < 10; step++) {
    const definition = llms[current];
    if (definition === undefined) break;
    if (typeof definition !== 'string') return definition.name;
    current = definition;
  }
  return current.slice(current.indexOf('/') + 1);
}

/** Drops what the setups list adds to a setup, so it is not saved or started as part of one. */
export function plainConfig(config: StrategistSessionConfig & { filename?: string; updatedAt?: string; lastPlayed?: string }): StrategistSessionConfig {
  const { filename: _filename, updatedAt: _updatedAt, lastPlayed: _lastPlayed, ...sessionConfig } = config;
  return sessionConfig;
}
