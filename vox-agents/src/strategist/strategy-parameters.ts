import { ModelMessage } from "ai";
import { AgentParameters } from "../agents/runtime/vox-agent.js";
import { VoxContext } from "../agents/runtime/vox-context.js";
import { jsonToMarkdown } from "../agents/tools/json-to-markdown.js";
import { renderSection, sections, type SectionKey } from "../knowledge/sections.js";
import { splitEntries } from "../knowledge/records.js";
import { attachMarkdownConfig, isFailedToolResult } from "../agents/tools/mcp-tools.js";
import { abortRun } from "../agents/runtime/vox-run.js";
import { isRecord } from "../utils/guards.js";
import type { CitiesReport, CitiesWireReport } from "../../../mcp-server/dist/tools/knowledge/get-cities.js";
import type { PlayersReport, PlayersWireReport } from "../../../mcp-server/dist/tools/knowledge/get-players.js";
import type { ConsolidatedEventsReport, EventsReport } from "../../../mcp-server/dist/tools/knowledge/get-events.js";
import type { MilitaryReport, MilitaryWireReport } from "../../../mcp-server/dist/tools/knowledge/get-military-report.js";
import type { OptionsReport, OptionsWireReport } from "../../../mcp-server/dist/tools/knowledge/get-options.js";
import type { VictoryProgressReport, VictoryProgressWireReport } from "../../../mcp-server/dist/tools/knowledge/get-victory-progress.js";
import type { GameMetadata } from "../../../mcp-server/dist/tools/knowledge/get-game-settings.js"
import { StrategyDecisionType } from "../types/config.js";
import type { HumanDecisionBus } from "./seats/human-decision-bus.js";
import { cacheBreakpoint } from "../agents/models/cache-breakpoint.js";
import { dropLeastImportantEvents, maxEventTrimLevel } from "../knowledge/events/event-importance.js";
import { filterRelayedReports } from "../knowledge/events/event-filters.js";
import { workspaceRecordsPath } from "../agents/workspace/player-workspace.js";
import { splitReportTurn, timelineMismatchErrorCode } from "../../../mcp-server/dist/tools/knowledge/report-wire.js";
import type { ReportContext } from "../../../mcp-server/dist/tools/knowledge/get-report-context.js";
import type { DecisionReports } from "../../../mcp-server/dist/tools/knowledge/get-decision-reports.js";

/**
 * Parameters for the strategist agent
 */
export interface StrategistParameters extends AgentParameters {
  /** Fetch events after this ID */
  after: number;
  /** Fetch events equals to or before this ID */
  before?: number;
  /** Own completion from a real turn notice. Never sent to MCP as a selector. */
  checkpointID?: number;
  /** Verified connection for this run. */
  timeline?: string;
  /** Metadata of the game */
  metadata?: GameMetadata;
  /** A short-term working memory of the agent */
  workingMemory: Record<string, string>;
  /** Map of turn numbers to game states as a memory store */
  gameStates: Record<number, GameState>;
  /** Decision type the strategist is going to make. */
  mode: StrategyDecisionType;
  /** Last turn where this player completed strategic decision-making. */
  lastDecisionTurn?: number;
  /** Shared retention floor for events awaiting a successful strategic decision. */
  _decisionEventWindow?: { fromTurn: number };
  /** Pre-defined sync random seed (RandomSeedsConfig.sync) configured in vox-agents, if fixed. */
  syncSeed?: number;
  /** Internal: the session's per-game human-decision bus (not serialized). Populated
   * for every seat by VoxPlayer, but only the human strategist reads it to block on
   * and receive the panel's submission. */
  _humanDecisionBus?: HumanDecisionBus;
}

/**
 * Game state snapshot containing all relevant game information at a specific turn
 */
export interface GameState {
  /** The turn number. */
  turn: number;
  /** Provenance of a decision bundle, when this is a real turn refresh. */
  checkpointID?: number;
  timeline?: string;
  /** Player information including civilizations, leaders, and diplomacy */
  players?: PlayersReport;
  /**
   * The immutable per-turn event slice for this turn. Pacing and the event-window fallback must
   * never mutate it in place; a same-turn refresh may only replace it with a slice covering a
   * *wider* event range (or, at equal coverage, a larger serialized slice) for the same turn (see
   * {@link refreshGameState}). It is never repurposed as a multi-turn window — that is what
   * {@link GameState.mergedEvents} is for, except that a strategist fetch reaching across a dropped
   * turn legitimately folds that turn's events in here (nothing else fetches them). Slice readers
   * (pacing's importance check, {@link mergeCachedEvents}) read this field directly.
   */
  events?: EventsReport;
  /**
   * The exclusive lower event-ID bound the cached {@link GameState.events} slice was fetched with
   * (the `after` passed to `get-events`). A smaller value means a *wider* window. Recorded so
   * {@link ensureGameState} can detect when a cached entry does NOT cover a wider requested range:
   * the strategist fetches `after = its event cursor` (which can reach back across a dropped turn).
   * A wider fetch of the same bound may replace the original slice. `undefined` marks a hand-built/legacy entry whose coverage is
   * treated as sufficient, so existing callers are unaffected.
   */
  eventsAfter?: number;
  /**
   * The derived multi-turn pacing window for this state's strategist decision, assembled by
   * {@link withEventWindowFallback}/{@link mergeCachedEvents}. Kept separate from the immutable
   * per-turn `events` slice so the selected decision window stays available to the strategist and
   * its briefers without clobbering the slice. Window readers (strategist prompts, briefers) read
   * `mergedEvents ?? events`.
   */
  mergedEvents?: EventsReport;
  /** Cities data including population, production, and buildings */
  cities?: CitiesReport;
  /** Available strategic and tactical options */
  options?: OptionsReport;
  /** Mark at the exact turn-end checkpoint, separate from decision data. */
  isStrategist?: boolean;
  /** Held choices captured at the exact turn end. */
  waiting?: OptionsReport["Waiting"];
  /** Military units, positions, and combat status */
  military?: MilitaryReport;
  /** Victory condition progress and standings */
  victory?: VictoryProgressReport;
  /** Additional reports (e.g. briefings) */
  reports: Record<string, string>;
  /** Internal: pending briefing generation promises for deduplication (not serialized) */
  _pendingBriefings?: Record<string, Promise<string | undefined>>;
}

/** First and last event IDs a turn can hold (event IDs are `turn * 1_000_000 + n`). */
export function turnEventWindow(turn: number): { after: number; before: number } {
  return { after: turn * 1_000_000, before: turn * 1_000_000 + 999_999 };
}

/**
 * Extracts human-readable error text from an error result
 * @param result - The error result object
 * @returns A string description of the error
 */
export function extractErrorText(result: unknown): string {
  if (result == null) return 'No result returned';
  if (isRecord(result)) {
    if (result.isError === true && Array.isArray(result.content)) {
      const textItem = result.content.find((item) => isRecord(item) && typeof item.text === 'string');
      if (textItem) return textItem.text as string;
    }
    if (result.error) return String(result.error);
    if (result.message) return String(result.message);
    if (isRecord(result.Error) && typeof result.Error.Message === 'string') {
      const code = typeof result.Error.Code === 'string' ? result.Error.Code : undefined;
      return code ? `${code}: ${result.Error.Message}` : result.Error.Message;
    }
  }
  return 'Unknown error';
}

/** Resolve the current verified context once, without using the live turn as a report bound. */
export async function resolveReportContext(
  context: VoxContext<StrategistParameters>, parameters: StrategistParameters
): Promise<ReportContext> {
  const result = await context.callTool<ReportContext>("get-report-context", {}, parameters);
  if (result && !isFailedToolResult(result) && parameters.timeline !== undefined &&
      (result.GameID !== parameters.gameID || result.Timeline !== parameters.timeline)) rejectConnection(context);
  if (isFailedToolResult(result) || result?.GameID !== parameters.gameID ||
      typeof result.Timeline !== "string" || !Number.isInteger(result.CheckpointID) ||
      !Number.isInteger(result.EventID)) {
    throw new Error(`Failed to resolve report context: ${extractErrorText(result)}`);
  }
  context.activeRoot?.abortController.signal.throwIfAborted();
  return result;
}

/** Cancel a run whose reports describe a different verified connection. */
function rejectConnection(context: VoxContext<StrategistParameters>): never {
  const error = new Error(`${timelineMismatchErrorCode}: The recorded game connection changed during preparation.`);
  if (context.activeRoot) abortRun(context.activeRoot, error);
  throw error;
}

/** Check whether a cached report belongs to this exact run context. */
function matchesContext(state: GameState | undefined, parameters: StrategistParameters): state is GameState {
  return !!state && state.checkpointID === parameters.checkpointID && state.timeline === parameters.timeline;
}

/** Return whether settings can identify the requested player, or describe a general game. */
function hasCompleteMetadata(metadata: unknown, playerID: number): metadata is GameMetadata {
  if (isFailedToolResult(metadata) || !isRecord(metadata)) return false;
  if (playerID < 0) return true;
  const identity = metadata.YouAre;
  return isRecord(identity) && typeof identity.Name === "string" &&
    typeof identity.Leader === "string" && identity.PlayerID === playerID;
}

/**
 * Reuse valid settings or fetch them once, rejecting incomplete identity and failed tool results.
 * Refreshes defer retention until the whole snapshot is ready so cancelled work publishes nothing.
 */
export async function ensureGameMetadata(
  context: VoxContext<StrategistParameters>,
  parameters: StrategistParameters,
  retain: boolean = true
): Promise<GameMetadata> {
  const signal = context.activeRoot ? context.currentSignal() : undefined;
  signal?.throwIfAborted();
  if (hasCompleteMetadata(parameters.metadata, parameters.playerID)) return parameters.metadata;

  const metadata = await context.callTool<GameMetadata>(
    "get-game-settings", { PlayerID: parameters.playerID }, parameters
  );
  if (isFailedToolResult(metadata)) {
    throw new Error(`Failed to fetch game settings: ${extractErrorText(metadata)}`);
  }
  if (!hasCompleteMetadata(metadata, parameters.playerID)) {
    throw new Error(`Game settings identity unavailable for player ${parameters.playerID}`);
  }

  signal?.throwIfAborted();
  if (retain) parameters.metadata = metadata;
  return metadata;
}

/**
 * Refreshes strategy parameters by fetching all required game state information
 * @param context - The VoxContext to use for calling tools
 * @param parameters - The strategy parameters to refresh
 * @param cullLimit - Number of past turns to keep (default: 10)
 * @returns The updated strategy parameters
 */
export async function refreshGameState(
  context: VoxContext<StrategistParameters>,
  parameters: StrategistParameters,
  cullLimit: number = 10
): Promise<GameState> {
  // Capture the active run's signal before any await. A timeline reset cancels the seat's runs,
  // and a refresh it cancelled must not publish results that arrive afterwards. Refreshes outside
  // a run have no signal and always publish.
  const signal = context.activeRoot ? context.currentSignal() : undefined;

  // Get the game metadata as a prerequisite; it is published together with the game state below.
  const metadata = await ensureGameMetadata(context, parameters, false);

  // Active turns read one bundle. Its returned identity must match the actual turn notice,
  // not merely its game turn, before any of its reports can be published.
  let reports: [
    PlayersWireReport | undefined, EventsReport | undefined, CitiesWireReport | undefined,
    OptionsWireReport | undefined, VictoryProgressWireReport | undefined, MilitaryWireReport | undefined
  ];
  if (parameters.checkpointID !== undefined) {
    const bundle = await context.callTool<DecisionReports>("get-decision-reports", {
      PlayerID: parameters.playerID, Mode: parameters.mode, After: parameters.after
    }, parameters);
    signal?.throwIfAborted();
    if (!bundle || isFailedToolResult(bundle)) throw new Error(`Failed to fetch decision reports: ${extractErrorText(bundle)}`);
    if (bundle.GameID !== parameters.gameID || bundle.Timeline !== parameters.timeline) rejectConnection(context);
    if (bundle.CheckpointID !== parameters.checkpointID) {
      throw new Error(`Expected own completion ${parameters.checkpointID}, received ${bundle.CheckpointID}`);
    }
    const parts = bundle.Reports;
    for (const [name, report] of Object.entries(parts)) attachMarkdownConfig(report, context.mcpToolMap.get(name));
    reports = [parts["get-players"], parts["get-events"], parts["get-cities"], parts["get-options"],
      parts["get-victory-progress"], parts["get-military-report"]];
  } else {
    // Startup and chat use ordinary latest reports. Only startup supplies an event upper limit.
    reports = await Promise.all([
      context.callTool<PlayersWireReport>("get-players", {}, parameters),
      // Keep the consolidated turn-keyed format. Startup reads through the ordinary event
      // head and advances the cursor only after recording; chat leaves the upper end open.
      context.callTool<EventsReport>("get-events", { After: parameters.after, Before: parameters.before }, parameters),
      context.callTool<CitiesWireReport>("get-cities", {}, parameters),
      context.callTool<OptionsWireReport>("get-options", { Mode: parameters.mode }, parameters),
      context.callTool<VictoryProgressWireReport>("get-victory-progress", {}, parameters),
      context.callTool<MilitaryWireReport>("get-military-report", {}, parameters),
    ]);
    if (parameters.timeline !== undefined) {
      await resolveReportContext(context, parameters);
    }
  }
  const [playersWire, events, citiesWire, optionsWire, victoryWire, militaryWire] = reports;

  // Validate all results are defined and not errors
  if (isFailedToolResult(playersWire)) throw new Error(`Failed to fetch players: ${extractErrorText(playersWire)}`);
  if (isFailedToolResult(events)) throw new Error(`Failed to fetch events: ${extractErrorText(events)}`);
  if (isFailedToolResult(citiesWire)) throw new Error(`Failed to fetch cities: ${extractErrorText(citiesWire)}`);
  if (!optionsWire || isFailedToolResult(optionsWire)) throw new Error(`Failed to fetch options: ${extractErrorText(optionsWire)}`);
  if (isFailedToolResult(victoryWire)) throw new Error(`Failed to fetch victory: ${extractErrorText(victoryWire)}`);
  if (isFailedToolResult(militaryWire)) throw new Error(`Failed to fetch military: ${extractErrorText(militaryWire)}`);
  // Drop the wire turn labels before any consumer iterates the reports.
  const { report: players } = splitReportTurn<PlayersReport>(playersWire!);
  const { report: cities } = splitReportTurn<CitiesReport>(citiesWire!);
  const { report: options } = splitReportTurn<OptionsReport>(optionsWire);
  const { report: victory } = splitReportTurn<VictoryProgressReport>(victoryWire!);
  const { report: military } = splitReportTurn<MilitaryReport>(militaryWire!);
  const { IsStrategist, Waiting, ...strategicOptions } = options;

  // Publish nothing from a cancelled refresh. Everything from here to the return is synchronous,
  // so no reset can slip between this check and the writes below.
  signal?.throwIfAborted();
  parameters.metadata = metadata;

  // Store the freshly-fetched snapshot. When an entry for this exact bound already exists,
  // update its fields in place rather than replacing the object reference.
  // Briefing dedup (briefing-utils) and the strategist's selected pacing window close over the
  // specific GameState instance, so swapping the map entry for a fresh object would orphan any
  // in-flight briefing promise (its `finally` would no longer match the live entry) and drop the
  // derived `mergedEvents` decision window. The report fields describe the same picture. For
  // `events` the wider-covering slice wins: a smaller `after` covers a wider range. At equal
  // coverage (same `after`, or legacy entries with unknown coverage) the larger serialized report
  // wins, because concurrent same-turn refreshes settle in any order and a fuller report must
  // survive a smaller late arrival. `reports`, `_pendingBriefings`, and `mergedEvents` are left
  // untouched.
  const existing = parameters.gameStates[parameters.turn];
  let currentState: GameState;
  if (matchesContext(existing, parameters)) {
    existing.players = players;
    existing.cities = cities;
    existing.options = strategicOptions;
    existing.isStrategist = IsStrategist;
    existing.waiting = Waiting;
    existing.military = military;
    existing.victory = victory;
    const prevAfter = existing.eventsAfter;
    let takeFetched: boolean;
    if (existing.events === undefined) {
      takeFetched = true;
    } else if (prevAfter === undefined || parameters.after === prevAfter) {
      // Unknown coverage or identical lower bound: keep the larger serialized slice.
      takeFetched = JSON.stringify(events).length > JSON.stringify(existing.events).length;
    } else {
      // Different coverage: the wider window (smaller `after`) wins regardless of serialized size.
      takeFetched = parameters.after < prevAfter;
    }
    if (takeFetched) {
      existing.events = events;
      existing.eventsAfter = parameters.after;
    }
    currentState = existing;
  } else {
    currentState = {
      players,
      events,
      cities,
      options: strategicOptions,
      isStrategist: IsStrategist,
      waiting: Waiting,
      military,
      victory,
      reports: {},
      turn: parameters.turn,
      checkpointID: parameters.checkpointID,
      timeline: parameters.timeline,
      eventsAfter: parameters.after
    };
    parameters.gameStates[parameters.turn] = currentState;
  }

  // Cull old game states relative to the highest cached turn. Pending decisions pin their
  // history until success. Chat caches are separate and contain only the message's picture.
  const highestTurn = Math.max(...Object.keys(parameters.gameStates).map(Number));
  const oldestAllowedTurn = Math.min(
    highestTurn - cullLimit,
    parameters._decisionEventWindow?.fromTurn ?? Infinity
  );

  for (const turnStr of Object.keys(parameters.gameStates)) {
    const turn = Number(turnStr);
    if (turn < oldestAllowedTurn) {
      delete parameters.gameStates[turn];
    }
  }

  return currentState;
}

/**
 * Returns the game state for the current turn, refreshing it when not cached.
 *
 * There is intentionally NO cross-run deduplication: concurrent cache misses issue independent
 * MCP refreshes. Refresh cost is acceptable, and runs for different turns must never receive one
 * another's promise. A same-turn concurrent refresh updates the existing cached entry in place
 * (see {@link refreshGameState}), so both callers still converge on the same `GameState` object.
 *
 * The cache hit requires the same timeline, turn and bound, with an events slice that
 * covers the requested event range. A smaller `after` is a wider window, so
 * the cache covers the request iff `eventsAfter <= parameters.after`. `eventsAfter === undefined`
 * marks a hand-built/legacy entry whose coverage is treated as sufficient (existing callers
 * unaffected). When coverage is insufficient we refresh, and the in-place merge keeps the wider
 * slice (see {@link refreshGameState}).
 *
 * @param context - The VoxContext to use for calling tools
 * @param parameters - The strategy parameters to check/refresh
 * @param cullLimit - Number of past turns to keep (default: 10)
 * @returns The game state for the current turn
 */
export async function ensureGameState(
  context: VoxContext<StrategistParameters>,
  parameters: StrategistParameters,
  cullLimit: number = 10
): Promise<GameState> {
  // Return the cached state only when it covers the requested event range (see above).
  const cached = parameters.gameStates[parameters.turn];
  if (matchesContext(cached, parameters) && (cached.eventsAfter === undefined || cached.eventsAfter <= parameters.after)) {
    await ensureGameMetadata(context, parameters);
    return cached;
  }

  return refreshGameState(context, parameters, cullLimit);
}

/**
 * Retrieves the game state at a specific turn, or the closest available state within the offset range
 * @param parameters - The strategy parameters containing game states
 * @param targetTurn - The desired turn number to retrieve
 * @param maxOffset - Maximum number of turns to search forward/backward for a state (default: 5)
 * @returns The game state at the target turn or closest available, or undefined if none found
 */
export function getGameState(
  parameters: StrategistParameters,
  targetTurn: number,
  maxOffset: number = 5
): GameState | undefined {
  // Check if we have the exact turn
  if (parameters.gameStates[targetTurn]) {
    return parameters.gameStates[targetTurn];
  }

  // If no offset allowed, return undefined
  if (maxOffset <= 0) {
    return undefined;
  }

  // Search for closest available state within offset range
  let closestTurn: number | undefined;
  let closestDistance = Infinity;

  const availableTurns = Object.keys(parameters.gameStates).map(Number);

  for (const turn of availableTurns) {
    const distance = Math.abs(turn - targetTurn);

    // Check if this turn is within our offset range and closer than previous best
    if (distance <= maxOffset && distance < closestDistance) {
      closestDistance = distance;
      closestTurn = turn;
    }
  }

  return closestTurn !== undefined ? parameters.gameStates[closestTurn] : undefined;
}

/**
 * Keep the shared situation and identity cacheable, then add any agent hint to the
 * system messages before the first user message, even when a game state is available.
 * @param parameters - The strategy parameters containing metadata and game states
 * @param hint - Instructions specific to this conversation or deal
 */
export function buildGameContextMessages(parameters: StrategistParameters, hint?: string): ModelMessage[] {
  const state = getGameState(parameters, parameters.turn);
  const { YouAre, ...SituationData } = parameters.metadata || {};
  const { Options: _Options, ...Strategy } = state?.options || {};

  const messages: ModelMessage[] = [{
    role: "system",
    content: [
      renderSection("situation", SituationData),
      renderSection("civilization", YouAre),
    ].join("\n\n").trim(),
    providerOptions: { ...cacheBreakpoint }
  }];
  if (hint) messages.push({ role: "system", content: hint });
  if (state) messages.push({
    role: "user",
    content: [
      renderSection("victory", state.victory),
      renderSection("players", state.players),
      renderSection("strategies", Strategy, { description: "Strategies: existing strategic decisions from your leader." }),
    ].join("\n\n").trim()
  });
  return messages;
}

/**
 * Render the file-mode Cities section: our own cities, then the record files of every other city
 * owner for this turn, so the run reads them without listing the folder. Without our entry the
 * whole report stays inline.
 *
 * @param ownName - Our civilization's name, the key of our cities in the report
 * @param players - The same turn's players report, which names the city files by player ID
 */
function renderOwnCities(cities: CitiesReport | undefined, ownName: string | undefined, turn: number, players: PlayersReport | undefined): string {
  const report = cities as Record<string, unknown> | undefined;
  if (!report || !ownName || !(ownName in report)) return renderSection("cities", cities);
  const own = Object.fromEntries(Object.entries(report).filter(([key]) => key === ownName || key.startsWith("_")));
  const others = splitEntries("cities", report, players).filter(({ entry }) => entry !== ownName);
  const rendered = renderSection("cities", own);
  if (others.length === 0) return rendered;
  const files = [...new Set(others.map(({ name }) => name))]
    .map((name) => `\`${workspaceRecordsPath}/turn-${turn}/cities/${name}.md\``).join(", ");
  return `${rendered}\n\nOnly your cities are shown here. Other owners' cities this turn: ${files}.`;
}

/** Flatten grouped options for flat actions, accepting older saved reports too. */
export function flatFlavors<T extends string | number>(groups?: Record<string, Record<string, T>>): Record<string, T> {
  const flat: Record<string, T> = {};
  for (const [key, group] of Object.entries(groups ?? {})) {
    if (isRecord(group)) Object.assign(flat, group);
    else flat[key] = group;
  }
  return flat;
}

/** Keep Strategy mode's options in the overview and group Flavor mode's choices in one message. */
export function strategistSections(parameters: StrategistParameters, state: GameState) {
  const { YouAre, ...situation } = parameters.metadata || {};
  const { Options, ...strategy }: Partial<OptionsReport> = state.options ?? {};
  const overview = [
    `You are ${YouAre?.Leader}, leader of ${YouAre?.Name} (Player ${parameters.playerID ?? 0}).`,
    renderSection("situation", situation),
    renderSection("civilization", YouAre),
  ];
  if (!Options?.Flavors) {
    overview.push(renderSection("options", Options));
    return { overview: overview.join("\n\n"), options: "", strategy };
  }

  const { GrandStrategies, Flavors, ...choices } = Options;
  const values = flatFlavors(strategy.Strategy?.Flavors);
  if (strategy.Strategy) {
    strategy.Strategy = { ...strategy.Strategy };
    delete strategy.Strategy.Flavors;
  }
  const lines = [renderSection("options", { GrandStrategies }).trimEnd()];
  if (Object.keys(Flavors).length) lines.push("", "## Flavors");
  for (const [category, group] of Object.entries(Flavors)) {
    const entries = isRecord(group) ? group : { [category]: group };
    if (isRecord(group)) lines.push("", "### " + category);
    for (const [name, description] of Object.entries(entries)) {
      const value = values[name];
      lines.push(`- ${name}${value === undefined ? "" : ` (${value})`}: ${description}`);
    }
  }
  lines.push("", jsonToMarkdown(choices, sections.options.markdown));
  return { overview: overview.join("\n\n"), options: lines.join("\n").trim(), strategy };
}

/** Reserve the second Claude Code breakpoint for options when file directions use the first. */
export function strategistMessages([overview, options, reports]: [string, string, string], files: boolean): ModelMessage[] {
  const messages: ModelMessage[] = [
    { role: "system", content: overview, providerOptions: files && options ? undefined : { ...cacheBreakpoint } },
  ];
  if (options) messages.push({ role: "user", content: options, providerOptions: { ...cacheBreakpoint } });
  messages.push({ role: "user", content: reports });
  return messages;
}

/**
 * Render the stable overview, optional choices and changing reports as markdown.
 * The simple strategist and the evaluator strategist read this text.
 *
 * @param options - `events` replaces the events report, by default the decision window's.
 *   `fileMode` keeps only our own cities, points to the other owners' city files, leaves out
 *   events, which the run reads from its records, and states the last decision turn explicitly.
 *   Relayed reports from diplomats and analysts in the events stay inline under their own section,
 *   so the run cannot miss them; without any, the file-mode reports gain nothing.
 */
export function renderStrategistReports(
  parameters: StrategistParameters,
  state: GameState,
  { events = state.mergedEvents ?? state.events, fileMode = false }: { events?: unknown; fileMode?: boolean } = {},
): [overview: string, options: string, reports: string] {
  const { overview, options, strategy } = strategistSections(parameters, state);
  const sectionData: [SectionKey, unknown][] = [
    ["strategies", strategy],
    ["victory", state.victory],
    ["players", state.players],
    ["cities", state.cities],
    ["military", state.military],
    ["events", events],
  ];
  const relayed = fileMode && isRecord(events) ? filterRelayedReports(events as ConsolidatedEventsReport) : {};
  const reports = [
    ...sectionData
      .filter(([key]) => !fileMode || key !== "events")
      .map(([key, data]) => fileMode && key === "cities"
        ? renderOwnCities(state.cities, parameters.metadata?.YouAre?.Name, state.turn, state.players)
        : renderSection(key, data)),
    ...(Object.keys(relayed).some((key) => key !== "_markdownConfig") ? [renderSection("relayed", relayed)] : []),
    getDecisionTurnContext(parameters, fileMode),
  ];
  return [overview, options, reports.join("\n\n").trim()];
}

/**
 * Gets the most recent cached game state at or before a turn bound.
 *
 * The bound defaults to the active run's `parameters.turn` so a lagging strategist (or a briefer/
 * librarian helper running in its root) never reads a newer concurrent chat snapshot: "most
 * recent" must mean "most recent up to my turn", not "the newest entry on the seat". Callers that
 * deliberately want the newest snapshot regardless of turn (e.g. out-of-run display helpers) pass
 * an explicit larger `maxTurn`.
 *
 * @param parameters - The strategy parameters containing game states
 * @param maxTurn - Upper turn bound, inclusive (defaults to `parameters.turn`)
 * @returns The most recent game state at or before `maxTurn`, or undefined if none found
 */
export function getRecentGameState(
  parameters: StrategistParameters,
  maxTurn: number = parameters.turn,
): GameState | undefined {
  let bestTurn: number | undefined;

  for (const turnStr of Object.keys(parameters.gameStates)) {
    const turn = Number(turnStr);
    if (turn > maxTurn) continue;
    if (bestTurn === undefined || turn > bestTurn) {
      bestTurn = turn;
    }
  }

  return bestTurn !== undefined ? parameters.gameStates[bestTurn] : undefined;
}

/**
 * Build the turn-context sentence for a strategist decision prompt. Inline, a last decision on the
 * previous turn goes unmentioned. In file mode the strategist picks its own reads from the records,
 * so the sentence always names the last completed decision turn, or says there is none.
 * Also show any choices the game is waiting on for this turn.
 *
 * @param fileMode - Whether the run reads its records through bash
 */
export function getDecisionTurnContext(parameters: StrategistParameters, fileMode = false): string {
  const last = parameters.lastDecisionTurn;
  let lastDecisionClause = "";
  if (last !== undefined && (fileMode || last !== parameters.turn - 1)) {
    lastDecisionClause = ` (last decision made at turn ${last})`;
  } else if (last === undefined && fileMode) {
    lastDecisionClause = " (no decision has completed on the current timeline)";
  }

  const waiting = parameters.gameStates[parameters.turn]?.waiting;
  const waitContext = waiting?.length ? ` You need to make these choices this turn: ${waiting.join(", ")}.` : "";
  return `You, ${parameters.metadata?.YouAre!.Leader} (leader of ${parameters.metadata?.YouAre!.Name}, Player ${parameters.playerID ?? 0}), are making strategic decisions after turn ${parameters.turn}${lastDecisionClause}.${waitContext}`;
}

/**
 * Merge cached turn-local event reports into the current decision window.
 * Each per-turn slice is the consolidated (optimized) turn-keyed `get-events`
 * report, so merging is a union of the turn keys. The result keeps that
 * consolidated shape so strategist prompts, briefers (`filterEventsByCategory`),
 * and pacing interruption checks all see the optimized format.
 */
export function mergeCachedEvents(
  parameters: StrategistParameters,
  fromTurn: number,
  toTurn: number
): EventsReport {
  const merged: Record<string, unknown> = {};

  const appendTurn = (key: string, items: unknown[]) => {
    const existing = merged[key];
    if (Array.isArray(existing)) existing.push(...items);
    else merged[key] = [...items];
  };

  for (let turn = fromTurn; turn <= toTurn; turn++) {
    const report = parameters.gameStates[turn]?.events as Record<string, unknown> | undefined;
    if (!report || typeof report !== "object") continue;

    // Carry over the get-events `_markdownConfig` (attached by callTool from the tool's
    // markdownConfig metadata) so jsonToMarkdown renders the merged report with the same
    // "Turn {key}" heading guidance as a direct tool call. It is identical across slices,
    // so the first one wins.
    if (merged._markdownConfig === undefined && report._markdownConfig !== undefined) {
      merged._markdownConfig = report._markdownConfig;
    }

    // Defensive: tolerate a legacy flat `{ events: [...] }` slice by keying it
    // under its loop turn so it still merges cleanly.
    if (Array.isArray(report.events)) {
      appendTurn(String(turn), report.events as unknown[]);
      continue;
    }

    for (const [key, value] of Object.entries(report)) {
      if (key === "_markdownConfig") continue;
      if (Array.isArray(value)) appendTurn(key, value);
    }
  }

  return merged as EventsReport;
}

/**
 * Attempt a decision over the full pending event window, then retry it with cumulative
 * importance tiers dropped, least first. Turning points survive every tier retry regardless of
 * age. If even they do not fit, one last attempt keeps only the current turn's turning points,
 * so an oversized history cannot block every later decision. Exhaustion returns false and leaves
 * the final derived report for diagnostics without changing cached event slices.
 */
export async function withEventWindowFallback(
  parameters: StrategistParameters,
  state: GameState,
  eventFromTurn: number,
  attempt: (window: EventWindow) => Promise<boolean>
): Promise<boolean> {
  const toTurn = parameters.turn;
  if (eventFromTurn > toTurn) return false;
  const window = { fromTurn: eventFromTurn, toTurn };
  const events = mergeCachedEvents(parameters, eventFromTurn, toTurn);
  state.mergedEvents = events;
  if (await attempt(window)) return true;
  if (await retryWithFewerEvents(state, events, droppedTiers => attempt({ ...window, droppedTiers }))) return true;

  // Last resort, only when older turns still hold turning points the current turn lacks.
  if (eventFromTurn === toTurn) return false;
  const current = dropLeastImportantEvents(mergeCachedEvents(parameters, toTurn, toTurn), maxEventTrimLevel).events;
  if (countEvents(current) === countEvents(dropLeastImportantEvents(events, maxEventTrimLevel).events)) return false;
  state.mergedEvents = current;
  return attempt({ fromTurn: toTurn, toTurn, droppedTiers: maxEventTrimLevel });
}

/**
 * Retry an overflowed attempt with cumulative importance tiers dropped from `events`, least
 * important first. Each trimmed copy goes to `state.mergedEvents` before its attempt. Levels that
 * drop nothing new are skipped, and the first successful attempt stops the walk. Briefers call
 * this directly with the report that just failed, so a retry never widens it.
 */
export async function retryWithFewerEvents(
  state: GameState,
  events: EventsReport,
  attempt: (droppedTiers: number) => Promise<boolean>
): Promise<boolean> {
  let droppedEvents = 0;
  for (let level = 1; level <= maxEventTrimLevel; level++) {
    const trimmed = dropLeastImportantEvents(events, level);
    if (trimmed.droppedEvents === droppedEvents) continue;
    droppedEvents = trimmed.droppedEvents;
    state.mergedEvents = trimmed.events;
    if (await attempt(level)) return true;
  }

  return false;
}

/** Count the events in a turn-keyed report, ignoring non-array entries such as `_markdownConfig`. */
function countEvents(events: EventsReport): number {
  return Object.values(events).reduce((count: number, value) => count + (Array.isArray(value) ? value.length : 0), 0);
}

/** One candidate event window for {@link withEventWindowFallback}. */
export interface EventWindow {
  fromTurn: number;
  toTurn: number;
  /** Cumulative importance groups dropped from the full window's events. */
  droppedTiers?: number;
}
