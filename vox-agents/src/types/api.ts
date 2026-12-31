/**
 * @module types/api
 *
 * API response types for Vox Agents.
 * Contains all types for HTTP endpoint responses and requests.
 */

import type { Span, TelemetryMetadata, TelemetrySession } from './telemetry.js';
import type { EnvoyThread, ParticipantIdentity } from './chat.js';
import type { LLMConfig, Model, ModelSize, SessionConfig, StrategistSessionConfig, VoxAgentsConfig } from './config.js';
import type { GameOptions } from '../game/game-settings.js';
import type { PlayersReport } from '../../../mcp-server/dist/tools/knowledge/get-players.js';
// Pinned deal contract shared by the clients and MCP server.
import type { DealPayload, DealTranscriptMessage } from '../../../mcp-server/dist/diplomacy/deals/deal-schema.js';

/** Result returned after the game opens the debug newspaper sample. */
export interface ShowNewspaperResponse {
  success: true;
  issueId: string;
  key: string;
}

// Re-export types that are used in API responses
export type { PlayersReport };
export type { DealPayload, TradeItem, PromiseTerm, DealTranscriptMessage } from '../../../mcp-server/dist/diplomacy/deals/deal-schema.js';
// The enriched `inspect-deal` result shape is owned by the tool;
// re-export it (and its normalized range / candidate / promise-target types) verbatim so the Web
// deal board consumes the same explicit interfaces the tool returns rather than loose records.
export type {
  InspectDealResponse,
  InspectedTradeItem,
  InspectedPromise,
  NormalizedSideRange,
  CandidateLegality,
  NormalizedThirdPartyCandidate,
  PromiseTargetInfo,
} from '../../../mcp-server/dist/tools/knowledge/inspect-deal.js';

// ============================================================================
// Core API Response Types
// ============================================================================

/**
 * Represents the health status of the Vox Agents service
 */
export interface HealthStatus {
  /** ISO timestamp of when the health check was performed */
  timestamp: string;
  /** Name of the service being checked */
  service: string;
  /** Optional version string of the service */
  version?: string;
  /** Service uptime in seconds */
  uptime?: number;
  /** Number of connected clients */
  clients?: number;
  /** Port the service is running on */
  port?: number;
  /** When the player last quit Civ V from a game, until the next start */
  playerQuitAt?: number;
}

/**
 * Standard error response format for API failures
 */
export interface ErrorResponse {
  /** Main error message */
  error: string;
  /** Additional error details or stack trace */
  details?: string;
}

/**
 * Represents a single log entry from the Vox Agents system
 */
export interface LogEntry {
  /** ISO timestamp of when the log was created */
  timestamp: string;
  /** Log severity level */
  level: 'debug' | 'info' | 'warn' | 'error';
  /** The log message content */
  message: string;
  /** Source component that generated the log */
  context: string;
  /** Source that generated the log */
  source: string;
  /** Additional structured parameters associated with the log */
  params?: Record<string, any>;
}

// ============================================================================
// Configuration API Response Types
// ============================================================================

/**
 * API response for configuration endpoint
 */
export interface ConfigResponse {
  /** Main configuration from config.json */
  config: VoxAgentsConfig;
  /** API keys from .env file */
  apiKeys: Record<string, string>;
}

/** A model discovered from a provider, normalized for configuration selection. */
export interface DiscoveredModel {
  /** Stable provider-qualified identifier. */
  id: string;
  /** Provider that exposes this model. */
  provider: string;
  /** Provider-native model name. */
  name: string;
  /** Configuration options inferred from established model rules. */
  recommendedOptions?: LLMConfig['options'];
}

/** Categorizes a model-discovery failure for the configuration UI. */
export type DiscoveryErrorKind = 'missing-credential' | 'unsupported' | 'auth' | 'provider' | 'network';

/** Request body for provider model discovery. */
export interface DiscoverModelsRequest {
  provider: string;
  credentials?: Record<string, string>;
}

/** Successful response from the provider model-discovery endpoint. */
export interface DiscoverModelsResponse {
  provider: string;
  models: DiscoveredModel[];
  recommendedTiers?: { default?: string; small?: string; large?: string };
}

/** The models this installation can use, from the cached lists of its services and the saved configuration. */
export interface ConfiguredModelsResponse {
  /** The model an LLM leader uses without one of its own, from the settings. Absent without a Main AI. */
  defaultModel?: DiscoveredModel;
  /** Saved definitions first, then the models of every connected service. No ID appears twice. */
  models: ListedModel[];
  /** Services whose credentials are complete and were not refused, evaluation-only ones included. */
  connected: string[];
  /** Connected services being asked for their list now. Ask again to get their current models. */
  loading: string[];
  /** Why the lists of some services are missing, one sentence each. */
  failures: string[];
}

/** One model of {@link ConfiguredModelsResponse}. */
export interface ListedModel extends DiscoveredModel {
  /** Whether config.json defines it. Its ID is then the key of that definition, and its options are the saved ones. */
  saved?: boolean;
}

/** Typed error response from the provider model-discovery endpoint. */
export interface DiscoveryErrorResponse {
  error: string;
  kind: DiscoveryErrorKind;
}

/** Response from the current runtime configuration check. */
export interface ConfigCheckResponse {
  /** Whether the player has chosen a Main AI. */
  configured: boolean;
  /** Why the chosen Main AI cannot work, such as a refused key. Absent when it works or the test cannot tell. */
  problem?: string;
}

/** Response after starting or checking the interactive Codex login flow. */
export interface CodexLoginResponse {
  state: 'stopped' | 'starting' | 'ready';
}

/** Current availability of the Codex local proxy and ChatGPT login. */
export interface CodexStatusResponse {
  state: 'stopped' | 'starting' | 'ready';
  /** What a starting proxy is doing: downloading and launching, or waiting for the player to sign in. */
  phase: 'preparing' | 'signing-in' | null;
  login: { verificationUrl: string; userCode: string } | null;
  error: string | null;
}

/** Where the Claude Code setup stands: downloading the program, waiting for the browser, or signed in. */
export type ClaudeCodeSetupState = 'stopped' | 'preparing' | 'signing-in' | 'ready';

/** Response after starting the Claude Code setup. */
export interface ClaudeCodeLoginResponse {
  state: ClaudeCodeSetupState;
}

/** Progress of the Claude Code setup the player started, with the error that stopped it. */
export interface ClaudeCodeStatusResponse {
  state: ClaudeCodeSetupState;
  error: string | null;
}

// ============================================================================
// Telemetry API Response Types
// ============================================================================

/**
 * Response containing a list of available telemetry databases
 */
export interface TelemetryDatabasesResponse {
  /** Array of telemetry database metadata */
  databases: TelemetryMetadata[];
}

/**
 * Response containing a list of active telemetry sessions
 */
export interface TelemetrySessionsResponse {
  /** Array of active sessions with parsed metadata */
  sessions: TelemetrySession[];
}

/**
 * Response containing spans for a specific session
 */
export interface SessionSpansResponse {
  /** Array of spans belonging to the session */
  spans: Span[];
}

/**
 * Response containing root spans (traces) from a database
 */
export interface DatabaseTracesResponse {
  /** Array of root spans that represent complete traces */
  traces: Span[];
}

/**
 * Response containing all spans for a specific trace
 */
export interface TraceSpansResponse {
  /** Array of spans belonging to the same trace */
  spans: Span[];
}

/**
 * Response after uploading a telemetry database file
 */
export interface UploadResponse {
  /** Whether the upload was successful */
  success: boolean;
  /** Name of the uploaded file */
  filename: string;
  /** Optional server path where the file was stored */
  path?: string;
}

// ============================================================================
// Agent API Response Types
// ============================================================================

/**
 * Information about an available agent
 */
export interface AgentInfo {
  /** Name of the agent */
  name: string;
  /** Optional player-facing name for agent-selection controls. */
  displayName?: string;
  /** Description of what the agent does */
  description: string;
  /** Tags for categorizing/filtering agents */
  tags: string[];
  /** Size alias this agent uses when it has no explicit model assignment. */
  modelSize: ModelSize;
  /** When true, this agent only operates in diplomacy mode (no ordinary observer/telepathist chat). */
  diplomacyOnly?: boolean;
  /** When true, starting a game offers this agent as a strategist style. */
  offeredInSetup?: boolean;
}

/**
 * Response containing list of available agents
 */
export interface ListAgentsResponse {
  /** Array of available agents */
  agents: AgentInfo[];
}

/**
 * Information about an available strategist pacing interruption.
 */
export interface PacingInterruptionInfo {
  /** Registry key used in PlayerConfig.pacing.interruption */
  name: string;
  /** Human-readable label for config UI controls */
  label: string;
  /** Optional description of when the interruption fires */
  description?: string;
}

/**
 * Response containing registered strategist pacing interruptions.
 */
export interface ListPacingInterruptionsResponse {
  /** Array of available pacing interruption strategies */
  interruptions: PacingInterruptionInfo[];
}

/**
 * Request to create a new chat thread.
 *
 * Two shapes share this endpoint:
 * - **Observer / ordinary chat** (`mode` omitted): the operator picks exactly one `contextId`
 *   or `databasePath`; its player becomes the voiced endpoint B, plus a free-form
 *   caller role/affiliation describing endpoint A (`callerRole` / `callerPlayerID`,
 *   the latter `-1`/omitted for the observer).
 * - **Diplomacy** (`mode: 'diplomacy'`): a civ↔civ conversation between two seats.
 *   `targetPlayerID` is the LLM-voiced seat (endpoint B); the audience seat (endpoint A) is
 *   described by the shared `caller*` fields. `agentName` is an optional voice override; when
 *   omitted the server defaults to the target seat's configured diplomat.
 *
 * The audience / endpoint A is always described by the `caller*` fields (`callerRole`,
 * `callerPlayerID`, `callerIdentity`) regardless of mode — there is no separate "initiator".
 */
export interface CreateChatRequest {
  /** Name of the agent to use. Optional in diplomacy mode (server defaults to the target diplomat). */
  agentName?: string;
  /** Context ID for live sessions (resolves gameID; its player is endpoint B for observer chats). */
  contextId?: string;
  /** Database path for telepathist mode */
  databasePath?: string;
  /** Current game turn */
  turn?: number;

  /** Conversation mode. Omit for ordinary observer/telepathist chat. */
  mode?: 'diplomacy';
  /** Diplomacy: the LLM-voiced target seat (endpoint B). */
  targetPlayerID?: number;
  /**
   * Diplomacy: the voiced (endpoint B) seat's civ+leader, supplied by the dialog from its
   * non-FOW player summary. Like `callerIdentity`, this is the authoritative source: the target
   * seat's live context can carry a FOW-limited (or empty) players map, so re-resolving its civ
   * server-side can yield undefined and leave the thread/title showing a bare "Player N". When
   * omitted the server falls back to the live lookup off the target context.
   */
  targetIdentity?: ParticipantIdentity;

  /** Free-form role of the caller / audience (endpoint A), e.g. "the leader". Shared by both modes. */
  callerRole?: string;
  /**
   * The caller / audience seat (endpoint A). Observer chat: `-1`/omitted = the observer.
   * Diplomacy: a real seat; when omitted the server defaults to the human-control seat.
   */
  callerPlayerID?: number;
  /**
   * The audience (endpoint A) seat's civ+leader, supplied by the dialog from its non-FOW player
   * summary. The authoritative source: the voiced seat may not have met the audience, so it
   * cannot be reliably re-resolved server-side from game state. For an observer it carries the
   * dialog's hardcoded observer identity.
   */
  callerIdentity?: ParticipantIdentity;
}

/**
 * Display enrichment attached to chat responses. The thread stores only the store-aligned
 * pair (player1/2 + roles + `agent` playerID); the server resolves human-readable civ
 * labels from the live parameters once and attaches them here so the UI need not derive them.
 */
export interface ChatResponseEnrichment {
  /** Current game turn from the live context, for stale-turn / close-lock detection. */
  currentTurn?: number;
  /** Display name of the voiced civ, e.g. "Bismarck of Germany". */
  voicedCiv?: string;
  /** Display name of the audience civ (the other endpoint), if any. */
  audienceCiv?: string;
  /** True when the person plays the audience seat, so the thread is the one they also see in Civ V. */
  ownChat?: boolean;
}

/**
 * Response after creating a new chat thread: the full EnvoyThread plus display enrichment.
 */
export type CreateChatResponse = EnvoyThread & ChatResponseEnrichment;

/**
 * Response containing list of chat threads
 */
export interface ListChatsResponse {
  /** Array of active chat threads (EnvoyThread objects) */
  chats: EnvoyThread[];
}

/**
 * Response containing a single chat thread with display enrichment.
 */
export type GetChatResponse = EnvoyThread & ChatResponseEnrichment;

/**
 * A plain-text chat turn for the unified `/api/agents/message` streaming route. Also carries the
 * `{{{Greeting}}}` trigger (a telepathist's opening reply on an empty/stale database thread) as its `message`.
 */
export interface TextMove {
  kind: 'text';
  /** Chat thread ID to send the message to. */
  chatId: string;
  /** The utterance to commit, or the `{{{Greeting}}}` trigger. */
  message: string;
}

/**
 * A structured deal turn committed as the turn's commit point (diplomacy threads only). Proposing and
 * countering are ONE action — submitting a deal — so there is no `propose`/`counter` flag: the server
 * derives the archival type (`deal-proposal` vs `deal-counter`) from the live offer state. The route
 * computes value snapshots + durations server-side and streams the diplomat's reply identically for
 * both; the transcript Content is derived server-side from `deal.message` (no separate field).
 */
export interface DealMove {
  kind: 'deal';
  /** Chat thread ID to send the deal to. */
  chatId: string;
  /** Structured deal to commit this turn (its `message` becomes the proposal's transcript Content). */
  deal: DealPayload;
  /**
   * The submitter's view of the open offer it is answering: the ID of the proposal currently on the
   * table, or `undefined` when it believes none is open (a fresh proposal). The commit reconciles this
   * against the live state under the per-thread turn lock — it MUST match the actual active open offer
   * (or its actual absence). So a stale/fresh submission can't silently supersede an offer that opened
   * under it, and a stale counter can't revive a rejected/countered/closed one (either mismatch is a 409).
   */
  expectedProposalID?: number;
}

/**
 * Request to send a chat message OR commit a deal proposal/counter as the turn's commit point.
 *
 * A `kind`-discriminated union: a turn is EITHER a plain-text utterance (`text`) or a structured
 * `deal`, never both. The unified `/api/agents/message` streaming route commits the caller's move
 * accordingly, then streams the diplomat's reply identically for both. `beginChatTurn` reuses this
 * exact union as its `TurnCommit` (ignoring `chatId`), so there's one shape end-to-end.
 */
export type ChatMessageRequest = TextMove | DealMove;

/**
 * Response after deleting a chat thread
 */
export interface DeleteChatResponse {
  /** Whether the deletion was successful */
  success: boolean;
}

// ============================================================================
// Typed deal-action API
//
// The BLOCKING structured deal endpoints — inspect / reject / accept / deals — each under
// `/api/agents/chat/:chatId/deal/*`, returning the updated thread with no streamed reply. Proposal &
// counter are NOT here: they commit + stream the diplomat's reply through the unified
// `/api/agents/message` path (a `deal` body, see DealMove). The human may reject or retract;
// acceptance routes through the enactment route, which enacts the deal in-game.
// ============================================================================

/**
 * Request to inspect a (possibly empty) deal against live game state. Omit `deal` to get
 * the tradable range only; pass a constructed deal for per-term legality + value and
 * per-promise agreeability. Everything returned is advisory (specs §4).
 */
export interface InspectDealRequest {
  /** Optional constructed deal to evaluate; omit for the tradable range only. */
  deal?: DealPayload;
}

/** Request to reject (decline or retract) an earlier proposal/counter by its message ID. */
export interface DealRejectRequest {
  proposalMessageID: number;
  content?: string;
}

/** Request to accept an earlier proposal; acceptance enacts the deal in-game via the enactment route. */
export interface DealAcceptRequest {
  proposalMessageID: number;
}

/** Response listing a conversation's deal messages in append order, for reduction. */
export interface DealMessagesResponse {
  messages: DealTranscriptMessage[];
}

// ============================================================================
// Session Management API Response Types
// ============================================================================

/** Session state enumeration */
export type SessionState = 'starting' | 'running' | 'stopping' | 'stopped' | 'recovering' | 'error';

/**
 * Session status information for API responses.
 */
export interface SessionStatus {
  /** Unique session identifier */
  id: string;

  /** Session type (e.g., 'strategist') */
  type: string;

  /** Current session state */
  state: SessionState;

  /** Session configuration */
  config: SessionConfig;

  /** When the session started */
  startTime: Date;

  /** Active VoxContext IDs for telemetry tracking */
  contexts?: string[];

  /** Current game ID */
  gameID?: string;

  /** Current game turn */
  turn?: number;

  /** Error message if state is 'error' */
  error?: string;

  /**
   * Whether the session completed successfully. MCP defers `PlayerVictory`
   * until the game archive is on disk, so observing it is sufficient. Only
   * meaningful once `state === 'stopped'`.
   */
  succeeded?: boolean;

  /**
   * Whether the session is paused. Orthogonal to `state` (which stays
   * `'running'` while paused): the agent loops are held in place, so no new LLM
   * runs start and the game stalls, but nothing is aborted.
   */
  paused?: boolean;
  /** Decisions are held until the reconnected game has been verified. */
  verifyingGame?: boolean;
  /**
   * How the player left the game, as Civ V reported it: for the main menu, to load another save, or
   * by quitting Civ V. Absent while a game is being played and after a crash or a freeze.
   */
  playerLeft?: PlayerLeftReason;
  /** The ID of the setup the player switched this game to, until the game uses it. */
  nextSetup?: string;
}

/** The ways out of a running game that Vox Deorum's mod reports. */
export type PlayerLeftReason = 'menu' | 'load' | 'quit';

/**
 * GET /api/session/status response
 */
export interface SessionStatusResponse {
  /** Whether a session is active */
  active: boolean;
  /** Current session details if active */
  session?: SessionStatus;
  /** Whether a game is being started, or the next one of several, and has no session yet. */
  starting?: boolean;
  /** Why the last started session ended on its own. Cleared by the next start. */
  failure?: string;
}

/**
 * GET /api/session/configs response
 */
export interface SessionConfigEntry extends StrategistSessionConfig {
  /** Exact configuration filename, including the .json extension. */
  filename: string;
  /** File modification time as an ISO 8601 timestamp. */
  updatedAt: string;
  /** When a desktop game last used this setup, as an ISO 8601 timestamp; absent when none has. */
  lastPlayed?: string;
}

export interface SessionConfigsResponse {
  /** Available session configurations */
  configs: SessionConfigEntry[];
  /** Global model aliases and definitions, with no credential-bearing fields. */
  globalLlms: Record<string, Model | string>;
}

/** GET /api/session/options response: what a new game can use, or where reading the player's game stands. */
export type GameOptionsState =
  | { state: 'ready'; options: GameOptions }
  | { state: 'building' }
  | { state: 'unavailable'; reason: string };

/**
 * POST /api/session/start request body
 */
export interface StartSessionRequest {
  /** Name of the saved setup to play. */
  name: string;
  /**
   * Launch-time mode, a new game by default. `wait` opens Civ V at its menu and follows the player: a
   * loaded game gets the setup it was last played with, and any other game gets this one.
   */
  gameMode?: 'start' | 'wait';
  /**
   * The player's answer when Civ V is already open: `close` asks it to close first, and `join` keeps it
   * open. `join` works only for `wait`.
   */
  openGame?: OpenGameAnswer;
  /** With `close`, the `pid` from the refusal, so a game opened since then is not closed. */
  openGamePid?: number;
}

/** What to do with a Civ V that is already open. */
export type OpenGameAnswer = 'close' | 'join';

/**
 * Why a start needs the player's answer first: Civ V is `open`, so a new game cannot start, or it is
 * open and may lack Vox Deorum's mods.
 */
export type OpenGameReason = 'open' | 'openWithoutMods';

/** POST /api/session/start response. Poll `/api/session/status` for the live state. */
export interface StartSessionResponse {
  /** Whether the session joined a Civ V that was already open. */
  joined: boolean;
  /** Whether that Civ V already has a game loaded, which then goes on. */
  inGame: boolean;
}

/** POST /api/session/setup request body: give the running game another setup. */
export interface SwitchSetupRequest {
  /** The game the player sees, so an outdated page cannot change another one. */
  gameID: string;
  /** Name of the saved setup. The one in use takes an earlier switch back. */
  name: string;
}

/** POST /api/session/setup response */
export interface SwitchSetupResponse {
  success: boolean;
}

/** POST /api/session/start refusal. With `reason`, ask the player and repeat the request with `openGame`. */
export interface StartSessionRefusal extends ErrorResponse {
  reason?: OpenGameReason;
  /** The process the question is about. Send it back as `openGamePid`. */
  pid?: number;
}

/**
 * POST /api/session/save request body
 */
export interface SaveSessionConfigRequest {
  /** Filename to save as (without .json extension) */
  filename: string;
  /**
   * Whether the name only describes the player's choices. A setup that already does the same is then used
   * instead, and a taken name gets a number.
   */
  automatic?: boolean;
  /** Configuration object to save */
  config: SessionConfig;
  /**
   * The current name of the setup being changed. When it differs from `filename` the file is renamed,
   * and saved games still find it. A setup that no longer has this name is refused. Without it the
   * setup is new, and a taken name is refused.
   */
  previousName?: string;
}

/**
 * POST /api/session/save response
 */
export interface SaveSessionConfigResponse {
  /** Whether the save was successful */
  success: boolean;
  /** The setup's name, which can differ from the requested one. */
  name: string;
  /** Final filename with .json extension */
  filename: string;
  /** Full path to the saved file */
  path: string;
}

/**
 * DELETE /api/session/config/:filename response
 */
export interface DeleteSessionConfigResponse {
  /** Whether the deletion was successful */
  success: boolean;
  /** Success message */
  message: string;
}

/**
 * POST /api/session/stop request
 */
export interface StopSessionRequest {
  /** Stop only while this game is being played. */
  gameID?: string;
}

/**
 * POST /api/session/stop response
 */
export interface StopSessionResponse {
  /** Whether the stop was successful */
  success: boolean;
  /** Success message */
  message: string;
}

/**
 * POST /api/session/pause response
 */
export interface PauseSessionResponse {
  /** Whether the pause was applied */
  success: boolean;
  /** Success message */
  message: string;
  /** Resulting paused state (echoed so the UI can reconcile immediately) */
  paused: boolean;
}

/**
 * POST /api/session/resume response
 */
export type ResumeSessionResponse = PauseSessionResponse;

/**
 * GET /api/session/players-summary response
 */
export interface PlayersSummaryResponse {
  /** The game these players are in. */
  gameID?: string;
  /** Players report containing all major player data. Unmet civilizations are left out unless everyone was asked for. */
  players: PlayersReport;
  /** Players the person has not met, by ID. Empty when they only watch. */
  unmet: number[];
  /** Map of actual player ID to their AI assignment (strategist/diplomat/negotiator agents,
   *  their models, and the original config slot). */
  assignments?: Record<number, PlayerAssignment>;
}

/** One living major civilization on the Chat page. */
export interface GameLeader {
  playerID: number;
  /** False when the person has not met this civilization. The name and leader are left out then. */
  met: boolean;
  /** Civilization name, for example "Polynesia". */
  name?: string;
  /** Leader name, for example "Kamehameha". */
  leader?: string;
  /** Live context that answers for this civilization. Missing when nobody can answer. */
  contextId?: string;
  /** Turn of the last message between the person and this leader, if they have talked. */
  lastTurn?: number;
}

/**
 * GET /api/session/leaders response: whom the person can talk to, without spoilers.
 */
export interface GameLeadersResponse {
  gameID: string;
  turn: number;
  /** The person's own civilization. Missing when they only watch, and every leader is named then. */
  you?: GameLeader;
  /** The other living major civilizations, by player ID. */
  leaders: GameLeader[];
}

/**
 * Per-seat agent assignment, reported by the active session for the players-summary UI
 * and used server-side to resolve the default diplomat voice for a diplomacy conversation.
 */
export interface PlayerAssignment {
  /** Strategist agent name. */
  strategist: string;
  /** Strategist model short name, if overridden. */
  model?: string;
  /** Resolved diplomat agent name (configured `diplomat`, or the built-in default). */
  diplomat?: string;
  /** Diplomat model short name, if overridden. */
  diplomatModel?: string;
  /** Resolved negotiator agent name, if configured (stage 5). */
  negotiator?: string;
  /** Negotiator model short name, if overridden. */
  negotiatorModel?: string;
  /** Original config slot this seat was assigned from. */
  configSlot: number;
}

// ============================================================================
// Debug page
// ============================================================================

/** Log folders the Debug page can show: the three VD services and Civ 5 itself. */
export type DebugLogSource = 'agents' | 'bridge' | 'mcp' | 'civ5';

/** One log file inside a source folder. */
export interface DebugLogFile {
  /** File name, unique within its source. */
  name: string;
  /** Size in bytes. */
  size: number;
  /** ISO time of the last write. */
  modified: string;
}

/**
 * GET /api/debug/status response
 */
export interface DebugStatusResponse {
  /** Whether Civ 5's LoggingEnabled is on in config.ini. */
  civLogging: boolean;
  /** Log files per source, newest first. A missing folder gives an empty list. */
  sources: Record<DebugLogSource, DebugLogFile[]>;
}

/** GET /api/debug/launch. No session configuration or log contents. */
export interface DebugLaunch {
  target: string;
  portal: string;
  ownerUrl?: string;
  game: 'desktop' | 'headless' | 'session' | 'none';
  name?: string;
  turn?: number;
  paused?: boolean;
  verifyingGame?: boolean;
  bridge: DebugService;
  mcp: DebugService;
  failure?: { reason: string; remedy: string; issue: string };
  retry?: 'Bridge' | 'MCP';
  exiting: boolean;
}

export type DebugService = number | 'On demand' | 'External' | 'Starting' | 'Restarting' | 'Stopped' | 'Startup failed';

/** GET /api/debug/exit response: what an exit would close, and the launch and game it is about. */
export interface DebugExit {
  /** The portal launch that will exit. */
  launch: string;
  /** The current session and game, empty when both have ended. */
  game: string;
  /** `game` is a game that can be saved, and `civ` is Civ V outside a game. */
  closes: 'game' | 'civ' | 'headless' | 'nothing';
}

/** POST /api/debug/exit request, bound to the launch and game the player saw. */
export interface DebugExitRequest {
  launch: string;
  game: string;
  /** Close Civ V too, after saving its game. */
  closeDesktop: boolean;
  /** Close Civ V even though its game could not be saved. */
  withoutSaving?: boolean;
}

/** POST /api/debug/exit response, with the name of the save when a game was saved. */
export interface DebugExitResponse {
  exiting: true;
  saveName?: string;
}

/** POST /api/debug/exit refusal. After `saveFailed` nothing was closed, and the player may exit without saving. */
export interface DebugExitRefusal extends ErrorResponse {
  reason?: 'saveFailed';
}

/**
 * PUT /api/debug/civ-logging request
 */
export interface SetCivLoggingRequest {
  enabled: boolean;
}

/**
 * PUT /api/debug/civ-logging response
 */
export interface SetCivLoggingResponse {
  civLogging: boolean;
}

/**
 * GET /api/debug/logs/:source/:file response
 */
export interface DebugLogFileResponse {
  source: DebugLogSource;
  name: string;
  /** Full file size in bytes. */
  size: number;
  /** True when only the tail of the file is returned. */
  truncated: boolean;
  /** File text, starting at a whole line. */
  content: string;
}

/** A variant ID is unique within its template. */
export interface DeskRef {
  templateId: string;
  variantId: string;
}

/** The editable copy of an authored variant. */
export interface DeskText {
  headline: string;
  subheadline?: string;
  byline?: string;
  body: string[];
}

/** The three style axes used to group requests. */
export interface DeskStyle {
  voice: string;
  stance: string;
  genre: string;
}

/** Available tags and their writing guidance, grouped by style field. */
export type DeskStyleCatalogue = Record<keyof DeskStyle, { id: string; guidance?: string }[]>;

/** A placeholder available to the writer. */
export interface DeskVariable {
  group: 'trigger' | 'group' | 'merge' | 'subject' | 'reference' | 'reader' | 'link' | 'sibling';
  name: string;
  /** Other names the writer may use for this value. */
  aliases: string[];
  /** How the placeholder prints, such as `turn N`, `N turns`, or `as is`. */
  prints: string;
  source: string;
  mayBeEmpty: boolean;
  keep: boolean;
}

/** Trigger context for the current variant. */
export interface DeskTrigger {
  id: string;
  subject: string;
  when?: string | string[];
  values?: object;
  group?: object;
}

/** Proposed copy held in memory until it is settled or discarded. */
export interface DeskCandidate extends DeskText {
  id: string;
  model: string;
  warnings: string[];
  createdAt: string;
}

/** Compact variant information for filtering and selecting batches. */
export interface DeskVariantSummary {
  id: string;
  merged?: true;
  style: DeskStyle;
  headline: string;
  settled: boolean;
  candidateCount: number;
}

/** One template in the stock catalogue. */
export interface DeskTemplateSummary {
  id: string;
  file: string;
  tags: string[];
  triggerSummary: string;
  variants: DeskVariantSummary[];
}

/** GET /api/newspaper/desk response. */
export interface DeskCatalogueResponse {
  available: boolean;
  reason?: string;
  models: string[];
  styles: DeskStyleCatalogue;
  templates: DeskTemplateSummary[];
}

/** Current and proposed copy with the revision needed for a save. */
export interface DeskVariantDetail extends DeskRef {
  text: DeskText;
  merged?: true;
  revision: string;
  settled: boolean;
  style: DeskStyle;
  triggers: DeskTrigger[];
  variables: DeskVariable[];
  siblings: { id: string; text: DeskText }[];
  candidates: DeskCandidate[];
}

/** Start one batch across the selected variants and configured model names. */
export interface DeskGenerateRequest {
  refs: DeskRef[];
  models: string[];
  choices: number;
}

/** State of the current or most recent batch. */
export interface DeskJob {
  id: string;
  status: 'running' | 'done' | 'stopped';
  total: number;
  done: number;
  failed: number;
  tokens: { input: number; output: number };
  errors: { model: string; refs: DeskRef[]; message: string }[];
}

/** Save a variant's copy only against the revision the user edited. */
export interface DeskSettleRequest extends DeskText {
  revision: string;
}

/** Save the style tags against the revision the user opened. */
export interface DeskStyleRequest {
  revision: string;
  style: DeskStyle;
}

/** Save a primary copy plus at least one new sibling copy for the same source variant. */
export interface DeskSettleManyRequest {
  revision: string;
  primary: DeskText;
  siblings: DeskText[];
}

/** One issue in a paper's list. */
export interface NewspaperIssueEntry {
  issueId: string;
  /** The last completed turn the issue covers. */
  turn: number;
  /** The publication title, which changes over a game. Consecutive issues with one title form a volume. */
  title: string;
  /** The front page's first headline. Missing for issues saved before headlines were stored. */
  headline?: string;
}

/** One civilization's newspaper in a list, without what the person may not know. */
export interface NewspaperPaper {
  playerID: number;
  /** False when the person has not met this civilization. The name is left out then. */
  met: boolean;
  /** Civilization name, for example "Brazil". */
  name?: string;
  /** Whether the person may read this paper without choosing to spoil it. The latest issue is left out otherwise. */
  readable: boolean;
  /** The newest issue of a readable paper, if it has one. */
  latest?: NewspaperIssueEntry;
  /** Only for a past game whose issues of this paper were never made: they can be built from the recording. */
  build?: {
    /** Share of the build that is done, from 0 to 1, while it waits or runs. */
    progress?: number;
    /** Why the last build failed. */
    error?: string;
  };
}

/** GET /api/newspaper/game response: the papers of the running game, the person's own first. */
export interface GameNewspapersResponse {
  gameID: string;
  turn: number;
  /** Player ID of the civilization the person plays. Missing when they only watch. */
  you?: number;
  papers: NewspaperPaper[];
}

/** A recorded game that is not being played now. */
export interface PastGame {
  gameID: string;
  /** The last recorded turn. */
  turn: number;
  /** When it was last played, in milliseconds since 1970. */
  playedAt: number;
  /** Whether the game ended. An unfinished game keeps the same secrets as while it is played. */
  finished: boolean;
  /** The civilization the person played. Missing when they only watched. */
  you?: { playerID: number; name: string };
}

/** GET /api/newspaper/past response, the last played game first. */
export interface PastGamesResponse {
  games: PastGame[];
}

/** GET /api/newspaper/past/:gameID response */
export interface PastGameNewspapersResponse {
  game: PastGame;
  /** The person's own paper first. */
  papers: NewspaperPaper[];
}

/**
 * GET /api/newspaper/game/papers/:playerID and /api/newspaper/past/:gameID/papers/:playerID response.
 * A paper the person may not read is refused with 403 unless `reveal=true` asks for it anyway.
 */
export interface NewspaperIssuesResponse {
  gameID: string;
  playerID: number;
  name: string;
  /** Newest first. */
  issues: NewspaperIssueEntry[];
}
