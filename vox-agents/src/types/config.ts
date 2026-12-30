/**
 * @module types/config
 *
 * Core configuration types for Vox Agents.
 * Contains transport, LLM, and main configuration structures.
 */

import type { ToolCallFraming } from '../agents/models/tool-rescue/types.js';

/**
 * Transport types supported by the MCP Client
 */
export type TransportType = 'stdio' | 'http';

/**
 * Tool middleware types for LLM configuration
 */
export type ToolMiddlewareType = 'prompt' | 'rescue' | 'gemma';

/**
 * Valid reasoning effort levels, ordered from least to most thinking
 */
export const ReasoningEfforts = ['minimal', 'low', 'medium', 'high', 'max'] as const;

/**
 * Reasoning effort level for reasoning models
 */
export type ReasoningEffort = typeof ReasoningEfforts[number];

/** Provider-independent capabilities accepted by the `hostTools` model option. */
export const hostMetaTools = ['Web'] as const;

/** One provider-independent host capability. */
export type HostMetaTool = (typeof hostMetaTools)[number];

/** A validated host meta-tool selection. */
export type HostTools = HostMetaTool[];

/**
 * LLM model configuration for backend processing
 */
export interface LLMConfig {
  id?: string;
  provider: string;
  name: string;
  options?: {
    /**
     * Prompt-mode or Gemma tool handling. Claude Code calls tools natively and rejects
     * `'prompt'` and `'gemma'`.
     */
    toolMiddleware?: ToolMiddlewareType;
    thinkMiddleware?: string;
    concurrencyLimit?: number;
    reasoningEffort?: ReasoningEffort;
    systemPromptFirst?: boolean;
    /**
     * Host meta-tools for providers that execute their own capabilities
     * (Codex, Claude Code). Undefined or empty means none. Only 'Web' is
     * accepted; any other entry fails fast. File access comes from the seat
     * `files` setting and the `bash` tool for every provider, not from here.
     */
    hostTools?: HostTools;
    /**
     * Explicit prompt-mode terminology override. Prompt-mode tools use `'tool'` by
     * default; set this mainly by Oracle replay to reproduce an `'action'` view on a
     * replay model. Claude Code calls tools natively and does not use this option.
     * See `resolveToolFraming`.
     */
    framing?: ToolCallFraming;
    /**
     * Estimated request size, in tokens, at which a run with the seat `files` setting on drops old
     * bash output. Defaults to 300,000 for Claude Code, Codex, OpenAI, and Anthropic models and
     * 100,000 otherwise. See `continuityThreshold`.
     */
    continuityThreshold?: number;
    /**
     * Largest input the model accepts, in estimated tokens. Evaluation calls refuse a larger state
     * with a context-length error, and callers trim their state to fit. Defaults to 30,000 for
     * TypeSafe (under Jev's 32k state cap) and unlimited otherwise. See `inputTokenLimit`.
     */
    maxInputTokens?: number;
    /** When set, marks this model as an embedding model; value is the target embedding dimension */
    embeddingSize?: number;
    [key: string]: any;
  };
}

/**
 * Version information structure
 */
export interface VersionInfo {
  version: string;  // Full version string like "0.1.0 (b559c18)"
  major: number;
  minor: number;
  revision: number;
  commit?: string;  // Git commit hash
}

/**
 * Main Vox Agents configuration structure
 */
export interface VoxAgentsConfig {
  agent: {
    name: string;
  };
  versionInfo?: VersionInfo;
  webui: {
    port: number;
    enabled: boolean;
  };
  mcpServer: {
    transport: {
      type: TransportType;
      endpoint?: string;
      command?: string;
      args?: string[];
    };
  };
  logging: {
    level: string;
  };
  llms: Record<string, string | LLMConfig>;
  configsDir: string;
  /** Path to the DuckDB episode database used by the archivist and reader */
  episodeDbPath: string;
  /** Directory for telemetry and telepathist databases. Empty string uses default 'telemetry' */
  telemetryDir: string;
  /** OBS Studio configuration for production modes */
  obs?: ObsConfig;
  /** Default triage for every seat when neither the seat nor the session sets one. */
  triage?: TriageSetting;
  /** Default files for every seat when neither the seat nor the session sets one. */
  files?: FilesSetting;
  /** Default custom prompt folder for every seat and for runs outside a seat; false uses the built-ins. */
  prompts?: PromptsSetting;
  /** Launch the DirectX 11 build of Civilization V when the install has one. Defaults to true. */
  useDX11?: boolean;
}

/**
 * Type alias for backward compatibility
 */
export type Model = LLMConfig;

/** Selectable model tiers for agents without an explicit model assignment. */
export const modelTiers = ['small', 'default', 'large'] as const;

/** One selectable model tier. */
export type ModelSize = typeof modelTiers[number];

/**
 * Agent-to-model mapping
 * Maps an agent name to a model identifier
 */
export interface AgentMapping {
  /** Name of the agent (e.g., 'default', 'briefer', 'strategist') */
  agent: string;
  /** Model identifier to use for this agent (e.g., 'openai/gpt-4') */
  model: string;
}

/** All supported session types */
export type SessionType =
  | 'strategist'
  | 'narrator-assemble'
  | 'narrator-select'
  | 'narrator-script'
  | 'narrator-voice'
  | 'narrator-video';

/**
 * Base configuration for all session types.
 * Contains common settings shared across different session implementations.
 */
export interface SessionConfig {
  /** Configuration name (typically derived from filename) */
  name: string;

  /** Optional player-facing explanation of what this configuration is for. */
  description?: string;

  /** Session type identifier */
  type: SessionType;

  /** Whether to automatically continue playing when it's the AI's turn */
  autoPlay: boolean;

  /** Launch-time game mode. This is supplied for each run and is not persisted. */
  gameMode?: 'start' | 'load' | 'wait';

  /**
   * Number of games to play in sequence (optional).
   * Pass `"auto"` to run until the current seating × seed cycle is fully completed
   * (each cell consumed by a successful run). Useful with `randomizeSeating: true`
   * and/or a `randomSeeds` array.
   */
  repetition?: number | "auto";
}

/**
 * Optional Civilization V random seed controls.
 * `sync` maps to config.ini's SyncRandSeed, `map` maps to MapRandSeed.
 * Omitted values are written as 0 when launching a new game so Civ chooses them.
 */
export interface RandomSeedsConfig {
  sync?: number;
  map?: number;
}

/**
 * Event-based interruption strategies for strategist pacing.
 */
export type PacingInterruption = string;

/**
 * Controls how often a strategist makes a full LLM decision.
 */
export interface PacingConfig {
  /** Number of turns between full strategist decisions. Defaults to 1. */
  everyTurns?: number;
  /** Event strategy that can force an off-cadence decision. Defaults to "none". */
  interruption?: PacingInterruption;
}

/**
 * Which agents select their own model tier through an evaluator (triage). `true` covers every
 * agent with a triage hook; a list names agents directly or through the seat roles
 * `strategist` and `diplomat`; `false` turns triage off. Set per seat, per session, or in the
 * root config; the most specific level that sets a value wins outright.
 */
export type TriageSetting = boolean | string[];

/** How a workspace mount may be used from the agent side. */
export type FileAccess = 'read' | 'write';

/** Workspace file access: the per-game folder, named shared folders, and a step quota. */
export interface FilesConfig {
  /** Access to the game folder; false leaves it unmounted. */
  game?: FileAccess | false;
  /** Named cross-game folders, each with its access. */
  shared?: Record<string, FileAccess>;
  /** Minimum step limit of one agent execution with files on; an agent whose own limit is higher keeps it. */
  quota?: number;
}

/** The `files` setting: off, a shorthand game access level, or a full object. */
export type FilesSetting = false | FileAccess | FilesConfig;

/**
 * The `prompts` setting: false for the built-in prompts, or a folder (relative to `vox-agents/`)
 * whose Markdown files override built-in prompt templates of the same path.
 */
export type PromptsSetting = false | string;

/** The normalized form agents read; quota is always set. */
export type ResolvedFilesConfig = Required<FilesConfig>;

/**
 * Player-specific configuration for LLM control
 */
export interface PlayerConfig {
  /** VP AI bonuses and decisions for this logical player. */
  difficulty?: string;
  /** Native combat and support budget, including fallback. */
  searchDifficulty?: string;
  /** VP64: rotate learned tactical search with this player. */
  tacticalInference?: boolean;
  /** Strategist type to use for this player */
  strategist: string;
  /**
   * Diplomat agent voicing this seat's side of interactive-diplomacy conversations.
   * Selected the same way `strategist` is; may carry its own model override via `llms`.
   * Defaults to the built-in `diplomat` agent when omitted.
   */
  diplomat?: string;
  /**
   * Negotiator agent handling this seat's deal mechanics behind the diplomat.
   * Selects the negotiator agent used for this seat's deals.
   */
  negotiator?: string;
  /** Strategist's decision-making mode */
  mode?: StrategyDecisionType;
  /** Strategist pacing and interruption behavior */
  pacing?: PacingConfig;
  /** Optional LLM model overrides per voxcontext (e.g., per agent name) */
  llms?: Record<string, Model | string>;
  /** Triage for this seat's agents; replaces the session and root settings when present. */
  triage?: TriageSetting;
  /** Files for this seat's workspace; replaces the session and root settings when present. */
  files?: FilesSetting;
  /** Custom prompt folder for this seat's agents; replaces the session and root settings when present. */
  prompts?: PromptsSetting;
}

/**
 * Decision type the strategist is going to make. Either through in-game preset strategy, or through flavors.
 */
export type StrategyDecisionType = "Strategy" | "Flavor";

/**
 * Production mode for game sessions.
 * Controls animation behavior and OBS Studio integration.
 *
 * - `"none"` (default): Skip animations in autoplay, toggle strategic view
 * - `"test"`: Play animations, don't toggle strategic view, no OBS
 * - `"livestream"`: Play animations, don't toggle strategic view, OBS streaming
 * - `"recording"`: Play animations, don't toggle strategic view, OBS recording with file timestamps
 */
export type ProductionMode = 'none' | 'test' | 'livestream' | 'recording';

/**
 * OBS Studio configuration for production modes that use OBS (livestream, recording).
 */
export interface ObsConfig {
  /** Path to obs64.exe. Auto-detected if not set. */
  executablePath?: string;
  /** OBS WebSocket port (default: 4455) */
  wsPort?: number;
  /** OBS WebSocket password */
  wsPassword?: string;
  /** OBS profile name to use */
  profile?: string;
  /** OBS scene collection name to use */
  sceneCollection?: string;
  /** OBS scene name for game capture */
  scene?: string;
  /** Directory for recording output files */
  recordingOutputDir?: string;
  /** Path to static image shown during paused livestream */
  pauseImagePath?: string;
}

/**
 * Returns true for production modes that should play animations and not toggle strategic view.
 * Used for: test, livestream, recording.
 */
export function isVisualMode(mode?: ProductionMode): boolean {
  return mode === 'test' || mode === 'livestream' || mode === 'recording';
}

/**
 * Returns true for production modes that require OBS Studio.
 * Used for: livestream, recording.
 */
export function isObsMode(mode?: ProductionMode): boolean {
  return mode === 'livestream' || mode === 'recording';
}

/**
 * Returns true when the session has a human-control seat — i.e. a player whose
 * strategist is the `human-strategist`. The human seat is identified purely by
 * seat assignment in `llmPlayers` (no dedicated config flag), keeping "one
 * config, one command".
 */
export function isHumanControl(config: StrategistSessionConfig): boolean {
  return Object.values(config.llmPlayers).some(p => p.strategist === "human-strategist");
}

/**
 * New-game settings as written in a strategist session config's `game` block. Every field is
 * optional; names such as `"Emperor"` are listed in `game/game-settings.ts`.
 */
export interface GameSettingsConfig {
  /** Map script path, as Civ V stores it in config.ini (for example `Assets\\Maps\\Continents.lua`). */
  mapScript?: string;
  mapSize?: string;
  cityStates?: number;
  /** VP64 tactical scorer: off, major AI civilizations, or majors and city-states. */
  tacticalInference?: 0 | 1 | 2;
  /**
   * VP64 decoder override for players already using inference. Setting any of these four fields
   * sends the override to the game, which checks it and fills in its own defaults.
   */
  tacticalDecoder?: string;
  /** Beam width, for decoders that keep several partial plans. */
  tacticalCandidates?: number;
  /** Temperature, for decoders that take one. */
  tacticalTemperature?: number;
  /** Which partial plans a beam keeps: `quality` or `quality-diversity` (the default). */
  tacticalBeamSelection?: string;
  /** Native tactical limits only. Omit to use game difficulty. */
  tacticalSearchDifficulty?: string;
  /** Request detailed DLL logs for this launch, independently of archiving. */
  dllLogging?: boolean;
  difficulty?: string;
  speed?: string;
  era?: string;
  climate?: string;
  seaLevel?: string;
  victories?: string[];
  /** Civilization type keys keyed by the game's player index, for example `{ "1": "CIVILIZATION_ROME" }`. */
  civilizations?: Record<string, string>;
}

/**
 * What a finished headless autoplay game keeps besides its summary. Every field is optional;
 * `{}` keeps only the summary and the final save. See `game/retention.ts`.
 */
export interface RetentionConfig {
  /** Publish the archived MCP game database. Defaults to false. */
  gameDatabase?: boolean;
  /** Publish the archived seat telemetry databases. Defaults to false. */
  seatTelemetry?: boolean;
  /** Record RL training data during play and publish its ZIP. Defaults to false. */
  rlRecording?: boolean;
  /** `final` publishes the victory save; `none` publishes no save. Defaults to `final`. */
  saves?: 'final' | 'none';
  /** Publish server logs. 'dll' also enables detailed DLL logs during play. Defaults to false. */
  logs?: boolean | 'dll';
}

/**
 * Configuration specific to Strategist sessions.
 * Extends base config with player-specific LLM settings.
 */
export interface StrategistSessionConfig extends SessionConfig {
  /** Must be 'strategist' for this config type */
  type: 'strategist';

  /** Identifies a saved setup, also after a rename. A game remembers its setup by it. */
  id?: string;

  /** When the setup's file last changed, as an ISO 8601 timestamp. Set while it is listed or played, and never saved. */
  updatedAt?: string;

  /** Map of player IDs to their LLM configurations */
  llmPlayers: Record<number, PlayerConfig>;

  /** Triage for every seat that doesn't set its own; replaces the root setting when present. */
  triage?: TriageSetting;

  /** Files for every seat that doesn't set its own; replaces the root setting when present. */
  files?: FilesSetting;

  /** Custom prompt folder for every seat that doesn't set its own; replaces the root setting when present. */
  prompts?: PromptsSetting;

  /** Map script to use when starting a new game; omitted or empty uses Civ V's saved selection. Same as `game.mapScript`. */
  mapScript?: string;

  /** New-game settings both hosts apply the same way. See `game/game-settings.ts` and the game session docs. */
  game?: GameSettingsConfig;

  /**
   * Controls randomization of the mapping between config slots and actual game
   * player indices.
   *
   * - `false` / `undefined`: identity seating — configSlot N → seat N.
   * - `true`: alias for `0` — engages the seeded cycle with seed `0`.
   * - `<uint32>`: deterministic seeded cycle. Both the seating permutation
   *   and the cycle's consumption order are derived from this seed via
   *   `seedrandom`, so the same config reproduces the same cycle on every
   *   machine. Across cycle resets the seed advances so cycle #2 isn't
   *   identical to cycle #1.
   */
  randomizeSeating?: boolean | number;

  /**
   * Optional fixed Civ V random seeds for reproducible starts.
   * Single object: applied to every game.
   * Array: each entry becomes a seed-set in the cycle — the seating cycle expands to
   * `playerCount × randomSeeds.length` cells, so every (seat-rotation, seed-set) pair
   * is exercised once per cycle.
   */
  randomSeeds?: RandomSeedsConfig | RandomSeedsConfig[];

  /** Production mode controlling animations and OBS integration */
  production?: ProductionMode;

  /**
   * What each finished game keeps. Only `--headless` autoplay accepts it; without it every
   * launch mode keeps its usual files.
   */
  retention?: RetentionConfig;
}
