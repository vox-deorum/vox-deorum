/**
 * Knowledge Management System Database Schema
 * Defines TypeScript interfaces and types for knowledge persistence using Kysely
 */

import type { Generated, JSONColumnType } from 'kysely';
import {
  GameEvent,
  RenderEvent,
  StrategyChange,
  PolicyChange,
  ResearchChange,
  IdeologyChange,
  RelationshipChange,
  PlayerSummary,
  PlayerOpinions,
  CityInformation,
  PersonaChange,
  FlavorChange,
  PlayerOptions,
  VictoryProgress,
  TacticalZones,
  MilitaryUnits,
  DiplomaticMessage
} from './timed.js';
import { PlayerInformation } from './public.js';

/**
 * The maximum number of major civilizations.
 */
export const MaxMajorCivs = 22;

/**
 * Civ 5's `MAX_PLAYERS`: the full addressable game-player range, which extends past the major civs
 * through the city-state and barbarian slots to the observer slots at the top.
 *
 * Distinct from `MaxMajorCivs`, which bounds anything with a civilization identity — diplomacy
 * counterparts, opinions, the per-player visibility columns. Use this one only where a real,
 * addressable `Players[id]` entry is what matters and an observer is a legitimate answer, e.g. the
 * recipient of a native notification when a human is watching from an observer slot.
 */
export const MaxPlayers = 64;

/**
 * The leader identity recorded for a minor civ (city-state), which carries no real leader. Consumers
 * distinguish major/major pairs from minor civs by matching against this sentinel, so it is exported
 * as the single source of truth (see e.g. vox-agents' diplomacy-context guard). It lives here in a
 * dependency-free leaf module so the vox-agents runtime can import it without loading the server graph.
 */
export const MINOR_CIV_LEADER = "City State";

/**
 * The 0 through 21 major-civ slots, as a union of numeric literals for building named columns.
 */
export type MajorCivSlot = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
  | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21;

/**
 * Player visibility flags for knowledge entries: one required Player column per major-civ slot.
 */
export type PlayerVisibility = {
  [Slot in MajorCivSlot as `Player${Slot}`]: Generated<number>;
};

/**
 * Metadata key-value store for game state
 */
export interface GameMetadata {
  Key: string;
  Value: string;
}

/**
 * Base interface for all knowledge entries
 * All knowledge items inherit from this base class
 */
export interface Knowledge {
  ID: Generated<number>;
}

/**
 * Public knowledge accessible to all players
 * Example: Basic player information, civilizations, etc.
 */
export interface PublicKnowledge extends Knowledge {
  Key: number; // Item identifier
  Data: JSONColumnType<Record<string, unknown>>;
}

/**
 * Time-based knowledge with turn-based access control
 * Base class for knowledge that changes over turns
 */
export interface TimedKnowledge extends Knowledge, PlayerVisibility {
  Turn: number;
  Payload: JSONColumnType<Record<string, unknown>>;
  CreatedAt: Generated<number>; // Unix timestamp in seconds (SQLite unixepoch())
}

/**
 * Mutable knowledge that can be updated
 * Tracks changes between versions
 */
export interface MutableKnowledge extends TimedKnowledge {
  Key: number; // Item identifier
  Version: number;
  IsLatest: number; 
  Changes: JSONColumnType<string[]>; // Array of changed field names
}

/**
 * The turn checkpoint that captured an observation: the ID of the `PlayerDoneTurn` event whose
 * snapshot it came from. Null for a live read, an action or any row written before checkpoints
 * were linked, and absent from older recordings, so either means the provenance is unknown.
 */
export interface CheckpointProvenance {
  CheckpointEventID: number | null;
}

/** The observation tables a turn checkpoint writes, each with a `CheckpointEventID` column. */
export const checkpointTables = [
  'PlayerOpinions', 'StrategyChanges', 'PersonaChanges', 'TacticalZones', 'MilitaryUnits',
  'PlayerSummaries', 'CityInformations', 'PlayerOptions', 'VictoryProgress',
] as const;

/**
 * What a recorded turn end captured: `steered` for a major whose strategist mark was set, `major`
 * for another major, `round` for the barbarian slot that ends the round, `other` for a city-state,
 * and `failed` when the game sent no usable snapshot.
 */
export type CheckpointKind = 'steered' | 'major' | 'round' | 'other' | 'failed';

/**
 * The completion record of one fully processed `PlayerDoneTurn`, written once after all its
 * sections, before its notification.
 */
export interface TurnCheckpoint {
  EventID: number;
  Turn: number;
  PlayerID: number;
  Kind: CheckpointKind;
}

/**
 * A section a turn checkpoint recorded successfully, including an empty list. `Subject` is the
 * player a section describes, or -1 for a world section such as cities.
 */
export interface CheckpointSection {
  EventID: number;
  Section: string;
  Subject: number;
}

/** The subject of a world section, such as all cities or every player's summary. */
export const worldSubject = -1;

/**
 * Where synthetic events start within a turn's ID space: a relayed message on turn 100 has an ID
 * from 100900000. They never count as ordinary events for report bounds.
 */
export const syntheticEventOffset = 900000;

/**
 * Database schema combining all knowledge tables
 */
export interface KnowledgeDatabase {
  GameMetadata: GameMetadata;
  // Render-Time Events
  RenderEvents: RenderEvent;
  // Timed Knowledge
  GameEvents: GameEvent;
  PlayerOptions: PlayerOptions;
  TacticalZones: TacticalZones;
  MilitaryUnits: MilitaryUnits;
  // Turn checkpoint completion
  TurnCheckpoints: TurnCheckpoint;
  CheckpointSections: CheckpointSection;
  DiplomaticMessages: DiplomaticMessage;
  RelationshipChanges: RelationshipChange;
  // Mutable Knowledge
  PlayerSummaries: PlayerSummary;
  PlayerOpinions: PlayerOpinions;
  CityInformations: CityInformation;
  PersonaChanges: PersonaChange;
  FlavorChanges: FlavorChange;
  StrategyChanges: StrategyChange;
  PolicyChanges: PolicyChange;
  ResearchChanges: ResearchChange;
  IdeologyChanges: IdeologyChange;
  VictoryProgress: VictoryProgress;
  // Public Knowledge
  PlayerInformations: PlayerInformation;
}
