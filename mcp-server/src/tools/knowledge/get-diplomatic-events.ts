/**
 * Tool for retrieving diplomatic game events from the knowledge database,
 * with optional markdown formatting grouped by turn.
 */

import { ToolBase } from "../base.js";
import * as z from "zod";
import { diplomaticEventSubjects, matchesEventSubject, type DiplomaticEventType } from "../../knowledge/helpers/event-subjects.js";
import { isVisibleOrPublic, readCheckpointRows, readStoredIdentities, selectSection, withinBound } from "../../knowledge/history.js";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { MaxMajorCivs, worldSubject } from "../../knowledge/schema/base.js";
import { enumMappings } from "../../knowledge/helpers/enum.js";
import { cleanEventData, hideDealMadeTradeItems, hideGreatPersonName } from "./get-events.js";
import { formatStringDeal, getDealExpirySuffix } from "../../diplomacy/deals/deal-format.js";
import { boundTurn, confirmReportBound, resolveReportBound, type ReportBound } from "../../knowledge/report-bound.js";

// ─── Formatting Helpers ───────────────────────────────────────────────

/** Context for resolving player/team/city IDs to display names */
interface FormatContext {
  /** Current game turn number */
  currentTurn: number;
  /** Resolve a player ID to a display name */
  player: (id: number) => string;
  /** Resolve a team ID to a display name (joined member names) */
  team: (teamId: number) => string;
  /** Resolve city coordinates to a display name */
  city: (x: number, y: number) => string;
}

/** Normalize a recorded boolean flag, including legacy numeric captures. */
function recordedBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return undefined;
}

/** Render a recorded resolution name, translating a numeric type only when its enum mapping exists. */
function resolutionName(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value;
  return typeof value === 'number' ? enumMappings.ResolutionType?.[value] ?? `Resolution ${value}` : "a resolution";
}

/** Extract city name from enriched payload, falling back to ctx.city coordinate lookup */
function getCityName(payload: Record<string, any>, ctx: FormatContext): string {
  // Try enriched names first
  const enriched = payload.Capital?.Name ?? payload.City?.Name;
  if (enriched) return enriched;
  // Fall back to coordinate-based lookup (CityX/CityY or CapitalX/CapitalY)
  const x = payload.CityX ?? payload.CapitalX;
  const y = payload.CityY ?? payload.CapitalY;
  if (x !== undefined && y !== undefined) return ctx.city(x, y);
  return "a city";
}

// ─── Diplomatic Event Configuration ───────────────────────────────────

/** Convert a payload to a summary, or return null to skip it in formatted mode. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- event payloads have diverse dynamic fields
type DiplomaticEventFormatter = (payload: Record<string, any>, ctx: FormatContext) => string | Record<string, unknown> | null;

const spyResultNames = Object.values(enumMappings.SpyResult);

/** Read a known outcome from a stored name or an older numeric code. */
function readSpyResult(value: unknown): string | undefined {
  if (typeof value === "number") return enumMappings.SpyResult[value];
  return typeof value === "string" && spyResultNames.includes(value) ? value : undefined;
}

/** Format a notification that has passed the spy owner's access check. */
const formatEspionage: DiplomaticEventFormatter = (e, ctx) =>
  `Espionage: **${ctx.player(e.SourcePlayerID)}** conducted operation against **${ctx.player(e.TargetPlayerID)}** (result: ${e.SpyResult})`;

/** Markdown formatters keyed by the event types in the shared relevance metadata. */
const diplomaticEvents: Record<DiplomaticEventType, DiplomaticEventFormatter> = {

  // ── Major Civ Diplomacy ──

  DeclareWar: (e, ctx) => {
    const aggressor = e.IsAggressor ? " (aggressor)" : "";
    return `**${ctx.player(e.OriginatingPlayerID)}**  declared war on **${ctx.team(e.TargetTeamID)}**${aggressor}`;
  },
  MakePeace: (e, ctx) =>
    `**${ctx.player(e.OriginatingPlayerID)}** made peace with **${ctx.team(e.TargetTeamID)}**`,
  DealMade: (e, ctx) =>
    formatStringDeal({
      leftLabel: ctx.player(e.FromPlayerID),
      rightLabel: ctx.player(e.ToPlayerID),
      leftGive: e.FromGives ?? [],
      rightGive: e.ToGives ?? [],
      framing: getDealExpirySuffix(e, ctx.currentTurn),
    }),
  TeamMeet: (e, ctx) =>
    `**${ctx.team(e.CurrentTeamID)}** met **${ctx.team(e.OtherTeamID)}** for the first time`,

  // ── City Ownership ──

  CityCaptureComplete: (e, ctx) => {
    const method = e.IsConquest ? "conquered" : "acquired";
    return `**${ctx.player(e.NewOwnerID)}** ${method} **${getCityName(e, ctx)}** from **${ctx.player(e.OldOwnerID)}** (pop ${e.Population})`;
  },
  CityFlipped: (e, ctx) =>
    `**${getCityName(e, ctx)}** flipped from **${ctx.player(e.OldOwnerID)}** to **${ctx.player(e.NewOwnerID)}**`,
  PlayerLiberated: (e, ctx) =>
    `**${ctx.player(e.LiberatingPlayerID)}** liberated **${getCityName(e, ctx)}**, restoring the rule of **${ctx.player(e.LiberatedPlayerID)}**`,

  // ── City-State Relations ──

  MinorAlliesChanged: (e, ctx) => {
    const status = e.IsNowAlly ? "became ally of" : "lost alliance with";
    return `**${ctx.player(e.MajorPlayerID)}** ${status} **${ctx.player(e.MinorPlayerID)}** (at ${e.NewFriendship} influence)`;
  },
  MinorFriendsChanged: (e, ctx) => {
    const status = e.IsNowFriend ? "became friend of" : "lost friendship with";
    return `**${ctx.player(e.MajorPlayerID)}** ${status} **${ctx.player(e.MinorPlayerID)}** (at ${e.NewFriendship} influence)`;
  },
  SetAlly: (e, ctx) => {
    const oldAlly = e.OldAllyPlayerID >= 0 ? ctx.player(e.OldAllyPlayerID) : "none";
    const newAlly = e.NewAllyPlayerID >= 0 ? ctx.player(e.NewAllyPlayerID) : "none";
    return `**${ctx.player(e.MinorPlayerID)}** ally changed: **${oldAlly}** → **${newAlly}**`;
  },
  MinorGiftUnit: (e, ctx) =>
    `**${ctx.player(e.MinorPlayerID)}** gifted a military unit to **${ctx.player(e.MajorPlayerID)}**`,
  PlayerGifted: (e, ctx) => {
    const detail = e.GoldAmount > 0 ? ` ${e.GoldAmount} gold` : "";
    return `**${ctx.player(e.GivingPlayerID)}** gifted${detail} to **${ctx.player(e.ReceivingPlayerID)}**`;
  },
  DiplomaticMissionCompleted: (e, ctx) => {
    const mission = e.IsGreatDiplomat ? "a Great Diplomat mission" : "a diplomatic mission";
    return `**${ctx.player(e.PlayerID)}** completed ${mission} to **${ctx.player(e.MinorPlayerID)}** (+${e.Influence} influence)`;
  },
  CityStateEmbassyEstablished: (e, ctx) =>
    `**${ctx.player(e.PlayerID)}** established an embassy in **${ctx.player(e.MinorPlayerID)}**`,
  PlayerBullied: (e, ctx) => {
    const tribute = e.Amount > 0 ? ` (${e.Amount})` : "";
    return `**${ctx.player(e.BullyingPlayerID)}** bullied **${ctx.player(e.MinorPlayerID)}** for tribute${tribute}`;
  },
  PlayerBoughtOut: (e, ctx) =>
    `**${ctx.player(e.BuyingPlayerID)}** bought out **${ctx.player(e.MinorPlayerID)}**`,
  PlayerProtected: (e, ctx) =>
    `**${ctx.player(e.MajorPlayerID)}** pledged to protect **${ctx.player(e.MinorPlayerID)}**`,
  PlayerRevoked: (e, ctx) =>
    `**${ctx.player(e.MajorPlayerID)}** revoked protection of **${ctx.player(e.MinorPlayerID)}**`,

  // ── Espionage ──

  EspionageResult: formatEspionage,
  EspionageNotificationData: formatEspionage,
  ElectionResultSuccess: (e, ctx) =>
    `**${ctx.player(e.PlayerID)}** successfully rigged election of ${getCityName(e, ctx)} (+${e.Value} influence)`,
  ElectionResultFailure: (e, ctx) => {
    if (e.DiminishAmount === 0) return null;
    return `**${ctx.player(e.PlayerID)}** failed to rig election of ${getCityName(e, ctx)} (-${e.DiminishAmount} influence)`;
  },

  // ── Trade ──

  PlayerPlunderedTradeRoute: (e, ctx) =>
    `**${ctx.player(e.PlunderingPlayerID)}** plundered trade route between **${ctx.player(e.OriginOwnerID)}** and **${ctx.player(e.DestinationOwnerID)}** (+${e.PlunderGoldValue} gold)`,

  // ── Territory ──

  StealPlot: (e, ctx) =>
    `**${ctx.player(e.ToPlayerID)}** stole territory from **${ctx.player(e.FromPlayerID)}** at (${e.PlotX},${e.PlotY})`,

  // ── World Congress ──

  ResolutionResult: (e, ctx) => {
    const enact = recordedBoolean(e.IsEnact);
    const passed = recordedBoolean(e.Passed);
    if (enact === undefined || passed === undefined) return null;
    const action = enact ? "Enact" : "Repeal";
    const result = passed ? "passed" : "failed";
    const resolution = resolutionName(e.ResolutionType);
    const proposer = typeof e.ProposerPlayerID === 'number' && e.ProposerPlayerID >= 0
      ? ` (proposed by **${ctx.player(e.ProposerPlayerID)}**)` : "";
    return `World Congress ${action}: **${resolution}** ${result}${proposer}`;
  },

  // ── Multi-Civ Events (synced from event-categories.json) ──

  UnitConverted: (e, ctx) =>
    `**${ctx.player(e.NewOwnerID)}** converted a unit from **${ctx.player(e.OldOwnerID)}**`,
  PlayerTradeRouteCompleted: (e, ctx) =>
    `Trade route completed: **${ctx.player(e.OriginPlayerID)}** → **${ctx.player(e.DestinationPlayerID)}**`,
  NuclearDetonation: (e, ctx) => {
    const bystander = e.HurtBystander ? " (and hurt bystanders)" : "";
    return `**${ctx.player(e.PlayerID)}** detonated a nuclear weapon${bystander}`;
  },

  // ── Dynamic Events ──

  RelayedMessage: (e, ctx) => ({
    Title: `${ctx.player(e.FromPlayerID)} → ${ctx.player(e.ToPlayerID)}`,
    Type: e.Message === "Diplomatic" ? "Diplomatic message" : e.Message,
    AboutPlayers: (e.AboutPlayerIDs ?? []).map((id: number) => ctx.player(id)),
    Confidence: e.Confidence,
    Importance: e.Importance,
    Categories: Array.isArray(e.Categories) ? e.Categories.join(", ") : "",
    Message: e.Content,
    Memo: e.Memo
  })
};

/** All diplomatic event type names, derived from the shared relevance metadata */
const diplomaticEventTypes = Object.keys(diplomaticEventSubjects);

// ─── Tool Definition ──────────────────────────────────────────────────

/** Input schema for the get-diplomatic-events tool */
const GetDiplomaticEventsInputSchema = z.object({
  PlayerID: z.number().min(0).max(MaxMajorCivs - 1)
    .describe("Player ID whose perspective to view from (visibility filter)"),
  OtherPlayerID: z.number().min(0).max(MaxMajorCivs - 1).optional()
    .describe("Only show events relevant to this other player"),
  FromTurn: z.number().optional()
    .describe("Only show events from this turn onwards"),
  ToTurn: z.number().optional()
    .describe("Only show events up to and including this turn"),
  Formatted: z.boolean().optional().default(false)
    .describe("Return formatted markdown summaries instead of raw event data"),
});

/** Output schema: either markdown summaries or raw event payloads, grouped by turn */
const GetDiplomaticEventsOutputSchema = z.union([
  z.record(z.string(), z.array(z.union([z.string(), z.record(z.string(), z.any())]))),
  z.record(z.string(), z.array(z.any()))
]);

/**
 * Tool that retrieves diplomatic game events (wars, peace treaties, deals,
 * city-state relations, espionage, trade route plundering, world congress)
 * visible to a player, grouped by turn.
 */
class GetDiplomaticEventsTool extends ToolBase {
  /** Unique identifier for the tool */
  readonly name = "get-diplomatic-events";

  /** Human-readable description of the tool */
  readonly description = "Retrieves diplomatic events (wars, peace, deals, city-state relations, espionage, world congress, relayed reports) grouped by turn";

  /** Input schema for the tool */
  readonly inputSchema = GetDiplomaticEventsInputSchema;

  /** Output schema for the tool */
  readonly outputSchema = GetDiplomaticEventsOutputSchema;

  /** Mark as read-only */
  readonly annotations: ToolAnnotations = { readOnlyHint: true };

  /** Rendering hints for MCP clients */
  readonly metadata = {
    autoComplete: ["PlayerID", "OtherPlayerID", "Formatted"],
    markdownConfig: ["Turn {key}", "{key}"]
  };

  /** Execute the tool to retrieve and format diplomatic events up to the request's bound */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<z.infer<typeof this.outputSchema>> {
    const bound = await resolveReportBound();
    try {
      return await this.read(args, bound);
    } finally {
      confirmReportBound(bound);
    }
  }

  /** Read diplomatic history through the resolved recorded point. */
  private async read(args: z.infer<typeof this.inputSchema>, bound: ReportBound): Promise<z.infer<typeof this.outputSchema>> {
    const db = bound.store.getDatabase();

    // Load the recorded player identities for name resolution
    const players = await readStoredIdentities(db, bound.asOf);

    // Build name and team membership maps
    const playerNames = new Map<number, string>();
    const teamMembers = new Map<number, number[]>();
    for (const p of players) {
      playerNames.set(p.Key, p.IsMajor ? p.Civilization : p.Leader);
      if (!teamMembers.has(p.TeamID)) teamMembers.set(p.TeamID, []);
      teamMembers.get(p.TeamID)!.push(p.Key);
    }

    // Name cities from the recorded list at the bound, only those the player could see then
    const citiesAt = await selectSection(db, "CityInformations", worldSubject, bound.asOf);
    const cities = citiesAt ? await readCheckpointRows(db, "CityInformations", citiesAt.eventId) : [];
    const cityMap = new Map<string, string>();
    for (const city of cities) {
      const visibility = (city as Record<string, unknown>)[`Player${args.PlayerID}`];
      if (visibility === 1 || visibility === 2) cityMap.set(`${city.X},${city.Y}`, city.Name);
    }

    // Build format context with resolvers. Deals expire relative to the bound's turn.
    const ctx: FormatContext = {
      currentTurn: boundTurn(bound),
      player: (id) => playerNames.get(id) ?? `Player ${id}`,
      team: (teamId) => {
        const members = teamMembers.get(teamId);
        if (!members || members.length === 0) return `Team ${teamId}`;
        return members.map(id => playerNames.get(id) ?? `Player ${id}`).join(" & ");
      },
      city: (x, y) => cityMap.get(`${x},${y}`) ?? "a city"
    };

    // Resolve OtherPlayer's team ID for team-based relevance filtering
    const otherTeamId = args.OtherPlayerID !== undefined
      ? players.find(p => p.Key === args.OtherPlayerID)?.TeamID
      : undefined;

    // Query diplomatic events visible to the player
    let query = db.selectFrom("GameEvents")
      .selectAll()
      .where("Type", "in", diplomaticEventTypes)
      .where(isVisibleOrPublic(args.PlayerID))
      .where(withinBound(bound))
      .orderBy("ID");

    if (args.FromTurn !== undefined)
      query = query.where("Turn", ">=", args.FromTurn);
    if (args.ToTurn !== undefined)
      query = query.where("Turn", "<=", args.ToTurn);

    const events = await query.execute();

    // Process events with relevance filtering
    const result: Record<string, any[]> = {};

    for (const event of events) {
      const format = diplomaticEvents[event.Type as DiplomaticEventType];
      if (!format) continue;

      let payload = event.Payload as Record<string, any>;

      if (event.Type === "EspionageResult" || event.Type === "EspionageNotificationData") {
        const { SourcePlayerID, TargetPlayerID, SpyResult } = payload;
        // Native spy hooks lack SourcePlayerID. Only the exact source can read a notification.
        if (SourcePlayerID !== args.PlayerID || TargetPlayerID === SourcePlayerID ||
          !Number.isInteger(TargetPlayerID) || TargetPlayerID < 0 || TargetPlayerID >= MaxMajorCivs) continue;
        const outcome = readSpyResult(SpyResult);
        if (outcome === undefined) continue;
        if (args.Formatted && outcome !== SpyResult) payload = { ...payload, SpyResult: outcome };
      }

      // Apply OtherPlayerID relevance filter
      if (args.OtherPlayerID !== undefined) {
        if (!matchesEventSubject(event.Type, payload, args.OtherPlayerID, otherTeamId)) continue;
      }

      let entry;
      if (args.Formatted) {
        entry = format(payload, ctx);
        if (entry === null) continue;
      } else {
        const rawPayload = event.Type === "DealMade"
          ? hideDealMadeTradeItems(payload)
          : payload;
        entry = cleanEventData({ Type: event.Type, ...hideGreatPersonName(rawPayload) }, false);
      }
      const turnKey = String(event.Turn);
      (result[turnKey] ??= []).push(entry);
    }

    return result;
  }
}

/** Creates a new instance of the get-diplomatic-events tool */
export default function createGetDiplomaticEventsTool() {
  return new GetDiplomaticEventsTool();
}
