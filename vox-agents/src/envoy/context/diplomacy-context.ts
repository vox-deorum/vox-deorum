/**
 * @module envoy/context/diplomacy-context
 *
 * The game-state background the diplomat and negotiator see by default alongside a conversation:
 * the two civilizations' cities, the deals currently in force between them (from the game, with
 * turns remaining), and the deals recently concluded between them. These come from the message's
 * recorded picture, distinct from the diplomat's on-the-table deal context (which reflects the agent
 * transcript's in-flight proposal, see {@link ../diplomat.ts}).
 *
 * Reuse the run's clean city and player reports for its voiced seat. Any other viewer and all
 * diplomatic events use the same recorded bound and the correct perspective through MCP.
 */

import type { VoxContext } from "../../agents/runtime/vox-context.js";
import { getRecentGameState, reportBound, type StrategistParameters } from "../../strategist/strategy-parameters.js";
import { splitReportTurn } from "../../../../mcp-server/dist/tools/knowledge/report-wire.js";
import { isFailedToolResult } from "../../agents/tools/mcp-tools.js";
import { areTeammates } from "../../strategist/pacing/utils.js";
import type { EnvoyThread } from "../../types/index.js";
import { identityOf } from "../../diplomacy/transcript/transcript-utils.js";
import { renderSection } from "../../knowledge/sections.js";
import { createLogger } from "../../utils/logger.js";
import { endpoints } from "../ledger/deal-ledger.js";
import {
  formatStringDeal,
  getDealExpirySuffix,
} from "../../../../mcp-server/dist/diplomacy/deals/deal-format.js";
import type { CitiesReport } from "../../../../mcp-server/dist/tools/knowledge/get-cities.js";
import type { PlayersReport } from "../../../../mcp-server/dist/tools/knowledge/get-players.js";
import type { DiplomaticDealDetails } from "../../../../mcp-server/dist/knowledge/schema/timed.js";
// The sentinel lives in the dependency-free base schema, so importing it here does not pull the
// server's module graph (config load, managers, MCP SDK) into the vox-agents process.
import { MINOR_CIV_LEADER } from "../../../../mcp-server/dist/knowledge/schema/base.js";

const logger = createLogger("diplomacy-context");

/** How many turns back to scan for recently-concluded deals, and the cap on how many to show. */
const DEFAULT_RECENT_TURN_WINDOW = 15;
const MAX_CONCLUDED_DEALS = 10;

// One active in-game deal between the pair (from `get-players` -> DiplomaticDeals), viewer-perspective.
// Reuses the server's own contract (DiplomaticDealDetails) so the shape cannot drift from the schema.
type StandingDeal = DiplomaticDealDetails;

/** A raw `DealMade` event payload as returned by `get-diplomatic-events` in unformatted mode. */
interface DealMadeEvent {
  Type?: string;
  FromPlayerID?: number;
  ToPlayerID?: number;
  FromGives?: string[];
  ToGives?: string[];
  TurnsRemaining?: number;
  StartTurn?: number;
}

/**
 * The trailing "(N turns remaining)" clause for a standing deal (no StartTurn to derive expiry from).
 * Permanent deals carry no TurnsRemaining (the server drops the non-positive sentinel), so an absent
 * count frames as ongoing, like a zero or negative one.
 */
function standingDealFraming(turnsRemaining: number | undefined): string {
  return turnsRemaining !== undefined && turnsRemaining > 0
    ? ` (${turnsRemaining} ${turnsRemaining === 1 ? "turn" : "turns"} remaining)`
    : " (ongoing)";
}

/** Render the two civilizations' city groups (full for own, basic for the counterpart, per get-cities). */
function citiesSection(
  cities: CitiesReport,
  selfCiv: string,
  counterpartCiv: string
): string | undefined {
  const blocks: string[] = [];
  const own = cities[selfCiv];
  const theirs = cities[counterpartCiv];
  if (own && Object.keys(own).length > 0) {
    blocks.push(renderSection("cities", own, { heading: `${selfCiv}'s Cities (You)`, description: false, headingLevel: 2 }));
  }
  if (theirs && Object.keys(theirs).length > 0) {
    blocks.push(renderSection("cities", theirs, { heading: `${counterpartCiv}'s Cities (Visible Only)`, description: false, headingLevel: 2 }));
  }
  return blocks.length ? blocks.join("\n\n") : undefined;
}

/** Render the deals currently in force between the pair (viewer-first), or undefined when none. */
function standingDealsSection(
  deals: StandingDeal[] | undefined,
  selfCiv: string,
  counterpartCiv: string
): string | undefined {
  if (!Array.isArray(deals) || deals.length === 0) return undefined;
  const rows = deals.map((d) =>
    formatStringDeal({
      leftLabel: selfCiv,
      rightLabel: counterpartCiv,
      leftGive: d.WeGive,
      rightGive: d.TheyGive,
      framing: standingDealFraming(d.TurnsRemaining),
    })
  );
  return `## Agreements Currently in Force with ${counterpartCiv}\n${rows.join("\n")}`;
}

/** Render the pair's recently-concluded deals (viewer-first), most recent last, or undefined when none. */
function concludedDealsSection(
  events: Record<string, unknown[]> | undefined,
  viewerID: number,
  counterpartID: number,
  selfCiv: string,
  counterpartCiv: string,
  currentTurn: number,
  window: number
): string | undefined {
  if (!events || typeof events !== "object") return undefined;

  // Flatten the turn-keyed groups, keeping only DealMade events strictly between the pair. The
  // server already filtered by visibility + OtherPlayerID, but that also admits the counterpart's
  // deals with THIRD parties, so re-confirm both endpoints are the viewer and the counterpart.
  const pair = new Set([viewerID, counterpartID]);
  const concluded: Array<{ turn: number; payload: DealMadeEvent }> = [];
  for (const [turnKey, entries] of Object.entries(events)) {
    const turn = Number(turnKey);
    if (!Array.isArray(entries)) continue;
    for (const entry of entries as DealMadeEvent[]) {
      if (!entry || entry.Type !== "DealMade") continue;
      if (entry.FromPlayerID === undefined || entry.ToPlayerID === undefined) continue;
      if (!pair.has(entry.FromPlayerID) || !pair.has(entry.ToPlayerID)) continue;
      if (entry.FromPlayerID === entry.ToPlayerID) continue;
      concluded.push({ turn, payload: entry });
    }
  }
  if (concluded.length === 0) return undefined;

  concluded.sort((a, b) => a.turn - b.turn);
  const shown = concluded.slice(-MAX_CONCLUDED_DEALS);
  const rows = shown.map(({ turn, payload }) => {
    const viewerIsFrom = payload.FromPlayerID === viewerID;
    return `- turn ${turn}: ${formatStringDeal({
      leftLabel: selfCiv,
      rightLabel: counterpartCiv,
      leftGive: viewerIsFrom ? payload.FromGives ?? [] : payload.ToGives ?? [],
      rightGive: viewerIsFrom ? payload.ToGives ?? [] : payload.FromGives ?? [],
      framing: getDealExpirySuffix(payload, currentTurn),
    })}`;
  });
  return `## Recently Concluded Deals With ${counterpartCiv} (Last ${window} Turns)\n${rows.join("\n")}`;
}

/**
 * The counterpart's civ name when it is a permanent teammate of the voiced seat (same team since game
 * start, read from the cached players report), or undefined otherwise. The result stays stable while
 * both seats remain in the players report; a defeated teammate drops out of it.
 */
export function getTeammateCounterpart(
  parameters: StrategistParameters,
  thread: EnvoyThread
): { civName: string } | undefined {
  const { agentID, counterpartID } = endpoints(thread);
  if (!areTeammates(getRecentGameState(parameters)?.players, agentID, counterpartID)) return undefined;
  return { civName: identityOf(thread, counterpartID)?.name ?? `Player ${counterpartID}` };
}

/** The diplomacy background plus the viewer-perspective players report both agents reuse. */
export interface DiplomacyBackground {
  /** Rendered background markdown (cities + standing/concluded deals), or undefined when empty. */
  text?: string;
  /** The viewer-perspective get-players report, when the fetch succeeded (for relationship context). */
  players?: PlayersReport;
}

/**
 * Build the diplomat/negotiator background: the two civs' cities, the standing in-game deals between
 * them, and their recently-concluded deals, plus the viewer-perspective get-players report the caller
 * reuses for third-party relationship context (so it is fetched only once). Returns `{}` when there is
 * nothing to show (no counterpart, a minor-civ counterpart) and never fetches in those cases; otherwise
 * `text` is the markdown (the caller wraps it as a `user` message) and `players` the fetched report.
 */
export async function buildDiplomacyBackgroundMessage(
  context: VoxContext<StrategistParameters>,
  parameters: StrategistParameters,
  thread: EnvoyThread,
  opts?: { recentTurnWindow?: number }
): Promise<DiplomacyBackground> {
  const { agentID: viewerID, counterpartID } = endpoints(thread);

  const selfIdentity = identityOf(thread, viewerID);
  const counterpartIdentity = identityOf(thread, counterpartID);

  // Intended skip: a minor-civ (city-state) counterpart carries the sentinel leader and records no
  // deals, so there is deliberately no civ-to-civ background to show. Silent by design.
  if (counterpartIdentity?.leader === MINOR_CIV_LEADER) {
    return {};
  }
  // Data gap (distinct from the minor-civ skip above): a civ-to-civ thread should carry a leader
  // identity on both seats. Absence is production-plausible (unmet / not-yet-visible players, a
  // missing gameState, a non-strategist parameter set), and rendering half the pair by name and the
  // other as a bare "Player N" would be misleading, so skip and surface it rather than fail silently.
  if (!counterpartIdentity?.leader || !selfIdentity?.leader) {
    logger.warn("Diplomacy background skipped: missing civ identity for the pair", {
      viewerID,
      counterpartID,
      hasSelfIdentity: Boolean(selfIdentity?.leader),
      hasCounterpartIdentity: Boolean(counterpartIdentity?.leader),
    });
    return {};
  }

  const selfCiv = selfIdentity?.name ?? `Player ${viewerID}`;
  const counterpartCiv = counterpartIdentity.name ?? `Player ${counterpartID}`;
  const window = opts?.recentTurnWindow ?? DEFAULT_RECENT_TURN_WINDOW;
  const state = parameters.gameStates?.[parameters.turn];
  if (parameters.liveTurn !== undefined && !state) return {};
  const viewer = { ...parameters, playerID: viewerID };
  const bound = reportBound(parameters);

  // Three perspective-aware fetches in parallel; callTool swallows errors (→ undefined), so each
  // section degrades independently.
  const [citiesWire, playersWire, eventsWire] = await Promise.all([
    parameters.playerID === viewerID && state?.cities ? state.cities :
      context.callTool<CitiesReport>("get-cities", { ...bound, PlayerID: viewerID }, viewer),
    parameters.playerID === viewerID && state?.players ? state.players :
      context.callTool<PlayersReport>("get-players", { ...bound, PlayerID: viewerID }, viewer),
    context.callTool<Record<string, unknown[]>>(
      "get-diplomatic-events",
      {
        PlayerID: viewerID,
        ...bound,
        OtherPlayerID: counterpartID,
        FromTurn: Math.max(0, parameters.turn - window),
        ToTurn: parameters.turn,
        Formatted: false,
      },
      viewer
    ),
  ]);
  const cities = citiesWire && !isFailedToolResult(citiesWire) ? splitReportTurn(citiesWire).report : undefined;
  const players = playersWire && !isFailedToolResult(playersWire) ? splitReportTurn(playersWire).report : undefined;
  const events = isFailedToolResult(eventsWire) ? undefined : eventsWire;

  // The voiced seat's own city group and player row should always be present after a successful
  // fetch; a miss means a name-key mismatch (identity name vs. get-cities keying, localization drift,
  // a data-source change) that would silently drop the self side. Log it so the gap is an operational
  // signal rather than invisible context loss.
  if (cities && !cities[selfCiv]) {
    logger.warn("get-cities returned no row for the voiced seat; its cities will be omitted", {
      viewerID,
      selfCiv,
    });
  }

  // Standing deals live on the viewer's own row (visibility 2 -> DiplomaticDeals survives), keyed by
  // counterpart civ name. The row can be a plain string ("Defeated…"/"Unmet…"); guard for an object.
  let standingDeals: StandingDeal[] | undefined;
  const selfRow = players?.[String(viewerID)];
  if (selfRow && typeof selfRow === "object") {
    standingDeals = selfRow.DiplomaticDeals?.[counterpartCiv] as StandingDeal[] | undefined;
  } else if (players) {
    logger.warn("get-players returned no usable row for the voiced seat; standing deals will be omitted", {
      viewerID,
    });
  }

  const sections = [
    cities ? citiesSection(cities, selfCiv, counterpartCiv) : undefined,
    standingDealsSection(standingDeals, selfCiv, counterpartCiv),
    concludedDealsSection(events, viewerID, counterpartID, selfCiv, counterpartCiv, parameters.turn, window),
  ].filter((s): s is string => s !== undefined);

  // Always hand back the players report (the third-party-relationship source both agents reuse), even
  // when no background section rendered, the report can carry relationships the deal ledger still wants.
  const text = sections.length === 0
    ? undefined
    : [`# Cities & Diplomatic Standing (with ${counterpartCiv})`, ...sections].join("\n\n");
  return { text, players };
}
