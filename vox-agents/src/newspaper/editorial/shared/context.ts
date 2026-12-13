/** Shared editorial identity metadata. */

/** Identity metadata for separately observed players, including team, major status and turn scale. */
export interface EditorialContext {
  receiverTeamId?: number;
  playerNames?: Record<string, string>;
  playerTeamIds?: Record<string, number>;
  majorPlayerIds?: number[];
  standardTurnsPerGameTurn?: number;
}
