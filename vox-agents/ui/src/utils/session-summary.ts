/** Says in words what a saved setup is: who leads the players, and which game it starts. */

import { automaticMapSize, majorSeats, type GameOptions } from '@vox/game/game-settings';
import { mapTitle, optionName, settingKey } from '@/presentation/game-options';
import type { PlayerConfig, StrategistSessionConfig } from '@/utils/types';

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

/** Says who plays: "You and 7 rivals, 3 LLM leaders". */
export function describePlayers(config: StrategistSessionConfig): string {
  const total = majorSeats(config);
  const leaders = describeLeaders(countLlmLeaders(config));
  if (!config.autoPlay) return `You and ${plural(total - 1, 'rival')}, ${leaders}`;
  if (Object.values(config.llmPlayers).some(player => leadOf(player) === 'direct')) {
    return `You set strategy against ${plural(total - 1, 'rival')}, ${leaders}`;
  }
  return `Watch ${plural(total, 'civilization')}, ${leaders}`;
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

/** Drops what the setups list adds to a setup, so it is not saved or started as part of one. */
export function plainConfig(config: StrategistSessionConfig & { filename?: string; updatedAt?: string; lastPlayed?: string }): StrategistSessionConfig {
  const { filename: _filename, updatedAt: _updatedAt, lastPlayed: _lastPlayed, ...sessionConfig } = config;
  return sessionConfig;
}
