import { PublicKnowledge } from "./base";
import type { Generated } from "kysely";

/**
 * Immutable information about players
 */
export interface PlayerInformation extends PublicKnowledge {
  TeamID: number;
  Civilization: string; // Localized short description
  Leader: string; // Localized name
  IsHuman: number;
  IsMajor: number;
  /** First checkpoint that made this identity available to reports, -1 for initial/legacy identities. */
  ReportFromEventID: Generated<number | null>;
}
