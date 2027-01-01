/** The setup editor's form, and its conversion from and to a saved setup. */

import { automaticMapSize, majorSeats, normalizeMapScript, suggestedSize, type GameOptions } from '@vox/game/game-settings';
import { settingKey } from '@/presentation/game-options';
import { leadOf, type PlayerLead } from '@/utils/session-summary';
import type { AgentInfo, PlayerConfig, ProductionMode, RandomSeedsConfig, StrategistSessionConfig } from '@/utils/types';

/** How LLM leaders think. A player's own options hold only what differs from the shared ones. */
export interface LeaderOptions {
  /** A model ID, '' for the player's default model, or {@link customModel}. */
  model: string;
  /** Strategist agent name. */
  style: string;
  everyTurns: number;
  /** Event strategy that also triggers a decision, or 'none'. */
  interruption: string;
}

/** Marks a player whose models are written by hand in the setup file. They are kept as they are. */
export const customModel = 'choice:custom';

/** The event strategy behind "after big events". */
export const bigEvents = 'importantEvents';

/** What LLM leaders start with. */
export const defaultLeaderOptions: LeaderOptions = {
  model: '', style: 'simple-strategist', everyTurns: 5, interruption: bigEvents,
};

/** One row of the player table. */
export interface PlayerRow {
  /** Stays with the row when others are removed. */
  id: number;
  lead: PlayerLead;
  /** Civilization type key, or '' for a random one. */
  civilization: string;
  own: Partial<LeaderOptions>;
  /** The player as loaded, for the fields the editor has no control for. */
  loaded?: PlayerConfig;
  /** The seat this row had when the file left it out. */
  unlisted?: number;
}

/** Everything the setup editor can change. Rules are the game's own keys, and an empty choice leaves the setting to Civ V. */
export interface SetupForm {
  name: string;
  players: PlayerRow[];
  shared: LeaderOptions;
  game: {
    /** The map script's path as the setup has it. */
    map: string;
    size: string;
    difficulty: string;
    /** The difficulty whose tactical AI computer players use, or '' for the game's own. */
    tacticalDifficulty: string;
    speed: string;
    era: string;
    climate: string;
    seaLevel: string;
    cityStates: number | null;
    /** None leaves the ones last chosen in Civ V. */
    victories: string[];
  };
  run: {
    production: ProductionMode;
    repeats: number;
    /** Repeat until every seat and seed is played. */
    untilDone: boolean;
    rotate: boolean;
    mapSeeds: string;
    gameSeeds: string;
  };
}

/** The game's own value for a rule the setup leaves out. */
const ruleDefaults = { era: 'ERA_ANCIENT', climate: 'CLIMATE_TEMPERATE', seaLevel: 'SEALEVEL_MEDIUM' };

/** The player entry for an LLM leader with these options. */
function llmPlayer({ model, style, everyTurns, interruption }: LeaderOptions): PlayerConfig {
  return {
    strategist: style,
    pacing: { everyTurns, interruption: interruption as NonNullable<PlayerConfig['pacing']>['interruption'] },
    ...(model ? { llms: { default: model } } : {}),
  };
}

/** Seats 1 to `count` led by LLMs with these options. */
export function llmPlayers(count: number, options: LeaderOptions): Record<number, PlayerConfig> {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [index + 1, llmPlayer(options)]));
}

/**
 * A new setup: the player, their LLM leaders, then Vox Populi leaders up to at least 8 players.
 * Its rules come from {@link applyDefaults}. Without them, Civ V picks random civilizations and uses its last settings.
 */
export function newSetup(name: string, count: number, options: LeaderOptions): StrategistSessionConfig {
  const total = Math.max(8, count + 1 + (count + 1) % 2);
  const players = llmPlayers(count, options);
  for (let seat = count + 1; seat < total; seat++) players[seat] = { strategist: 'none-strategist' };
  return {
    name,
    type: 'strategist',
    autoPlay: false,
    llmPlayers: players,
    game: {},
  };
}

/** Read how a player's leader thinks. Models set for more than the whole player count as custom. */
function optionsOf(player: PlayerConfig): LeaderOptions {
  const { default: main, ...others } = player.llms ?? {};
  const custom = Object.keys(others).length > 0 || (main !== undefined && typeof main !== 'string');
  return {
    model: custom ? customModel : (main as string | undefined) ?? '',
    style: player.strategist,
    everyTurns: player.pacing?.everyTurns ?? 1,
    interruption: player.pacing?.interruption ?? 'none',
  };
}

/** The value most players have, or the fallback without players. The first one wins a tie. */
function mostCommon<T>(values: T[], fallback: T): T {
  const count = (value: T): number => values.filter(other => other === value).length;
  return values.reduce((best, value) => count(value) > count(best) ? value : best, values[0] ?? fallback);
}

/** The options a row can differ in. A person who sets strategy only has a pace. */
export function optionKeys(lead: PlayerLead): Array<keyof LeaderOptions> {
  if (lead === 'llm') return ['model', 'style', 'everyTurns', 'interruption'];
  return lead === 'direct' ? ['everyTurns', 'interruption'] : [];
}

/** A style's short name: "Simple LLM Strategist" is Simple. */
export function styleName(strategists: readonly AgentInfo[], name: string): string {
  const agent = strategists.find(candidate => candidate.name === name);
  return (agent?.displayName ?? name).replace(/ LLM Strategist$/, '');
}

/** Whether seats change between games. Every number is a rotation order, including 0. */
function rotates({ randomizeSeating }: StrategistSessionConfig): boolean {
  return randomizeSeating !== undefined && randomizeSeating !== false;
}

/** Read a saved setup into the form. */
export function readSetup(config: StrategistSessionConfig): SetupForm {
  const { game = {} } = config;
  const total = majorSeats(config);
  const players = Array.from({ length: total }, (_, seat): PlayerRow => {
    const loaded = config.llmPlayers[seat];
    const configured = loaded ? leadOf(loaded) : 'vp';
    // Without observing, the person plays the first civilization themselves.
    const lead = seat === 0 && !config.autoPlay && configured !== 'direct' ? 'you' : configured;
    return { id: seat, lead, civilization: game.civilizations?.[seat] ?? '', own: {}, ...(loaded ? { loaded } : lead === 'vp' ? { unlisted: seat } : {}) };
  });

  const paced = players.filter(row => optionKeys(row.lead).length > 0).map(row => optionsOf(row.loaded!));
  const llms = players.filter(row => row.lead === 'llm').map(row => optionsOf(row.loaded!));
  const shared: LeaderOptions = {
    model: mostCommon(llms.map(options => options.model).filter(model => model !== customModel), defaultLeaderOptions.model),
    style: mostCommon(llms.map(options => options.style), defaultLeaderOptions.style),
    everyTurns: mostCommon(paced.map(options => options.everyTurns), defaultLeaderOptions.everyTurns),
    interruption: mostCommon(paced.map(options => options.interruption), defaultLeaderOptions.interruption),
  };
  for (const row of players) {
    const keys = optionKeys(row.lead);
    if (keys.length === 0) continue;
    const options = optionsOf(row.loaded!);
    row.own = Object.fromEntries(keys.filter(key => options[key] !== shared[key]).map(key => [key, options[key]]));
  }

  const seeds = config.randomSeeds === undefined ? [] : [config.randomSeeds].flat();
  /** Whether any game fixes this kind of seed. */
  const fixes = (key: keyof RandomSeedsConfig): boolean => seeds.some(set => set[key] !== undefined);
  // A list without any fixed seed still counts games, so its dashes show as map seeds.
  const onlyCounts = seeds.length > 1 && !fixes('map') && !fixes('sync');
  /** Lists one kind of fixed seed as text, with a dash for a game that leaves it to Civ V. */
  const seedText = (key: keyof RandomSeedsConfig): string =>
    fixes(key) || (onlyCounts && key === 'map') ? seeds.map(set => set[key] ?? '-').join(', ') : '';
  return {
    name: config.name,
    players,
    shared,
    game: {
      map: game.mapScript || config.mapScript || '',
      size: game.mapSize ? settingKey('mapSize', game.mapSize) : automaticMapSize(total),
      difficulty: settingKey('difficulty', game.difficulty ?? ''),
      tacticalDifficulty: settingKey('difficulty', game.tacticalSearchDifficulty ?? ''),
      speed: settingKey('speed', game.speed ?? ''),
      era: game.era ? settingKey('era', game.era) : ruleDefaults.era,
      climate: game.climate ? settingKey('climate', game.climate) : ruleDefaults.climate,
      seaLevel: game.seaLevel ? settingKey('seaLevel', game.seaLevel) : ruleDefaults.seaLevel,
      cityStates: game.cityStates ?? null,
      victories: [...new Set((game.victories ?? []).map(victory => settingKey('victories', victory)))],
    },
    run: {
      production: config.production ?? 'none',
      repeats: typeof config.repetition === 'number' ? config.repetition : 1,
      untilDone: config.repetition === 'auto',
      rotate: rotates(config),
      mapSeeds: seedText('map'),
      gameSeeds: seedText('sync'),
    },
  };
}

/**
 * Give a new setup the defaults of the player's game, which may arrive after the editor opened. The form
 * keeps every rule the player already changed. Returns the setup the form now starts from.
 */
export function applyDefaults(form: SetupForm, setup: StrategistSessionConfig, options: GameOptions): StrategistSessionConfig {
  const filled: StrategistSessionConfig = {
    ...setup,
    game: withoutUnset({
      ...options.defaults,
      // Chosen in Vox Deorum before the editor opened, so Civ V has no default for it.
      tacticalSearchDifficulty: setup.game?.tacticalSearchDifficulty,
      mapSize: suggestedSize(options.sizes, form.players.length + form.players.length % 2)?.key,
      victories: options.victories.map(victory => victory.key),
    }),
  };
  const [before, after] = [readSetup(setup).game, readSetup(filled).game];
  /** Fill one rule unless the player changed it since the editor opened. */
  const fill = <K extends keyof SetupForm['game']>(rule: K): void => {
    if (JSON.stringify(form.game[rule]) === JSON.stringify(before[rule])) form.game[rule] = after[rule];
  };
  (Object.keys(after) as Array<keyof SetupForm['game']>).forEach(fill);
  return filled;
}

/** Whether two leaders think the same way. */
function sameOptions(left: LeaderOptions, right: LeaderOptions): boolean {
  return left.model === right.model && left.style === right.style && left.everyTurns === right.everyTurns && left.interruption === right.interruption;
}

/**
 * The models set for a player's diplomat, negotiator and their helpers, who speak for every kind of leader.
 * Leaves out the player's default model and those of the last and the next strategist.
 */
function speakerModels({ strategist, llms }: PlayerConfig, next?: string): PlayerConfig['llms'] {
  const all = llms ?? {};
  const keys = Object.keys(all);
  const isLeft = (key: string): boolean => key === 'default' || [strategist, next].includes(key.split('.')[0]);
  const models = keys.filter(key => !isLeft(key)).map(key => {
    let model = all[key]!;
    // An entry may name one that is left out, so it takes over that one's model. The limit ends a circle.
    for (let step = 0; step < keys.length && typeof model === 'string' && isLeft(model) && all[model]; step++) model = all[model]!;
    return [key, model] as const;
  });
  return models.length ? Object.fromEntries(models) : undefined;
}

/** Change who leads a row. Only models set by hand return with the LLM leader they were set for. */
export function changeLead(row: PlayerRow, lead: PlayerLead): void {
  row.lead = lead;
  const byHand = lead === 'llm' && row.loaded && leadOf(row.loaded) === 'llm' && optionsOf(row.loaded).model === customModel;
  row.own = byHand ? { model: customModel } : {};
}

/** The player entry a row saves, or undefined for a person playing the game themselves. */
function writePlayer({ lead, own, loaded }: PlayerRow, shared: LeaderOptions): PlayerConfig | undefined {
  if (lead === 'you') return undefined;
  const unchanged = loaded && leadOf(loaded) === lead ? loaded : undefined;
  if (lead === 'vp' && unchanged) return unchanged;
  // How the last leader thought does not carry over to another kind of leader.
  const { strategist: _strategist, mode: _mode, pacing: _pacing, llms: _llms, ...others }: Partial<PlayerConfig> = loaded ?? {};
  const options = { ...shared, ...own };
  const speakers = loaded && speakerModels(loaded, lead === 'llm' ? options.style : undefined);
  const kept: Partial<PlayerConfig> = speakers ? { ...others, llms: speakers } : others;
  if (lead === 'vp') return { ...kept, strategist: 'none-strategist' };

  if (unchanged && sameOptions(options, optionsOf(unchanged))) return unchanged;
  const { pacing } = llmPlayer(options);
  if (lead === 'direct') return { mode: 'Flavor', ...(unchanged ?? kept), strategist: 'human-strategist', pacing };
  if (options.model === customModel) return { ...unchanged, ...llmPlayer({ ...options, model: '' }) };
  const player = llmPlayer(options);
  if (!unchanged) return { ...kept, ...player, ...(speakers ? { llms: { ...player.llms, ...speakers } } : {}) };
  // Choosing another model for a leader replaces the ones set by hand.
  const { llms: _replaced, ...rest } = unchanged;
  return { ...rest, ...player };
}

/** Parse a list of seeds separated by commas, where a dash is no seed. Returns null when one is not usable. */
function parseSeeds(text: string): Array<number | undefined> | null {
  if (!text.trim()) return [];
  const seeds = text.split(',').map(part => part.trim());
  const usable = (seed: string): boolean => seed === '-' || (/^\d+$/.test(seed) && +seed > 0 && +seed <= 0xffffffff);
  return seeds.every(usable) ? seeds.map(seed => seed === '-' ? undefined : +seed) : null;
}

/** Explain what is wrong with the fixed seeds, or return ''. */
export function seedProblem({ mapSeeds, gameSeeds }: SetupForm['run']): string {
  const [maps, games] = [parseSeeds(mapSeeds), parseSeeds(gameSeeds)];
  if (!maps || !games) return 'Seeds must be whole numbers from 1 to 4294967295, separated by commas.';
  return maps.length && games.length && maps.length !== games.length ? 'Give as many map seeds as game seeds.' : '';
}

/** Pair the fixed seeds in the shape a setup stores. */
function writeSeeds({ mapSeeds, gameSeeds }: SetupForm['run']): StrategistSessionConfig['randomSeeds'] {
  const [maps, games] = [parseSeeds(mapSeeds) ?? [], parseSeeds(gameSeeds) ?? []];
  const sets = Array.from({ length: Math.max(maps.length, games.length) }, (_, index): RandomSeedsConfig => ({
    ...(maps[index] === undefined ? {} : { map: maps[index] }),
    ...(games[index] === undefined ? {} : { sync: games[index] }),
  }));
  return sets.length > 1 ? sets : sets[0];
}

/** Drop the settings a setup leaves out. */
function withoutUnset<T extends object>(settings: T): T {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined && value !== '' && value !== null)) as T;
}

/** The players a form saves, by seat. */
function writePlayers({ players: rows, shared }: SetupForm, loaded: StrategistSessionConfig): Record<number, PlayerConfig> {
  const players: Record<number, PlayerConfig> = {};
  // The game does not use an entry for a person who plays, but one written by hand stays.
  const own = loaded.autoPlay ? undefined : rows[0]?.loaded;
  if (rows[0]?.lead === 'you' && own && leadOf(own) !== 'direct') players[0] = own;
  /** Seats the file left out that are still Vox Populi leaders. Their number only shows in the highest seat. */
  const left: number[] = [];
  rows.forEach((row, seat) => {
    const player = writePlayer(row, shared);
    if (row.lead === 'vp' && row.unlisted === seat) left.push(seat);
    else if (player) players[seat] = player;
  });
  // Civ V fills an odd number up with one more civilization, which needs a diplomat like the others.
  if (rows.length % 2) players[rows.length] = { strategist: 'none-strategist' };
  // They stay out while the leaders and the size of the game are the same. Any change lists them, so each has a diplomat.
  const kept = Object.keys(loaded.llmPlayers).filter(seat => +seat || loaded.autoPlay || players[0]);
  const same = majorSeats({ llmPlayers: players }) === rows.length + rows.length % 2 &&
    kept.length === Object.keys(players).length && kept.every(seat => players[+seat] && leadOf(players[+seat]!) === leadOf(loaded.llmPlayers[+seat]!));
  if (!same) for (const seat of left) players[seat] = { strategist: 'none-strategist' };
  return players;
}

/** Write the form into a setup, keeping what the loaded setup says about anything else. */
export function writeSetup(form: SetupForm, loaded: StrategistSessionConfig): StrategistSessionConfig {
  const { game, run } = form;
  const oldMap = loaded.game?.mapScript || loaded.mapScript || '';
  const sameMap = normalizeMapScript(game.map) === normalizeMapScript(oldMap);
  // What the form shows for a setting the file leaves out is not a choice until it differs.
  const automaticSize = loaded.game?.mapSize === undefined && game.size === automaticMapSize(form.players.length + form.players.length % 2);
  const picked = form.players.flatMap((row, seat) => row.civilization ? [[seat, row.civilization]] : []);

  const settings = withoutUnset({
    ...loaded.game,
    mapScript: sameMap ? loaded.game?.mapScript : game.map,
    mapSize: automaticSize ? undefined : game.size,
    difficulty: game.difficulty,
    tacticalSearchDifficulty: game.tacticalDifficulty,
    speed: game.speed,
    era: game.era === ruleDefaults.era ? undefined : game.era,
    climate: game.climate === ruleDefaults.climate ? undefined : game.climate,
    seaLevel: game.seaLevel === ruleDefaults.seaLevel ? undefined : game.seaLevel,
    cityStates: game.cityStates ?? undefined,
    victories: game.victories.length ? [...game.victories] : undefined,
    civilizations: picked.length ? Object.fromEntries(picked) : undefined,
  });
  return withoutUnset({
    ...loaded,
    name: form.name.trim(),
    autoPlay: form.players[0]!.lead !== 'you',
    llmPlayers: writePlayers(form, loaded),
    mapScript: sameMap ? loaded.mapScript : undefined,
    // A game block, even an empty one, also draws the civilizations nobody picked at random.
    game: loaded.game || Object.keys(settings).length ? settings : undefined,
    production: run.production === 'none' ? undefined : run.production,
    repetition: run.untilDone ? 'auto' : run.repeats > 1 ? run.repeats : undefined,
    randomizeSeating: !run.rotate ? undefined : rotates(loaded) ? loaded.randomizeSeating : 0,
    randomSeeds: writeSeeds(run),
  });
}
