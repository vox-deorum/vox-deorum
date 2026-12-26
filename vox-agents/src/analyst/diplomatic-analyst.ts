/**
 * @module analyst/diplomatic-analyst
 *
 * Evaluates field reports once, then relays reports selected by the evaluator.
 */

import type { Experimental_EvaluationQuestion as EvaluationQuestion } from "ai";
import type { Model, EnvoyThread } from "../types/index.js";
import { audienceID, identityOf } from "../diplomacy/transcript/transcript-utils.js";
import { reportCategories, type ReportCategory } from "../knowledge/events/event-filters.js";
import { isFailedToolResult } from "../agents/tools/mcp-tools.js";
import type { PreparedAgentState } from "../agents/runtime/vox-agent.js";
import type { ExecuteTokenOutput } from "../agents/runtime/vox-run.js";
import { Analyst, AnalystInput, AnalystReport } from "./analyst.js";
import { VoxContext } from "../agents/runtime/vox-context.js";
import { getGameState, StrategistParameters } from "../strategist/strategy-parameters.js";
import { areTeammates } from "../strategist/pacing/utils.js";
import { renderSystemPrompt } from "../agents/prompts/prompt-files.js";

/** How many past turns of diplomatic history the analyst reads for each involved player. */
const historyTurns = 30;

/**
 * Drop events already listed for an earlier player, so an event shared by the source and a subject
 * appears once. Turns left without events are removed; `seen` carries the keys across players.
 * Entries that are not event lists, such as the `_markdownConfig` rendering hint the MCP tool
 * wrapper attaches to the result, are skipped.
 */
function dropSeenEvents(events: Record<string, unknown>, seen: Set<string>): Record<string, unknown[]> {
  const kept: Record<string, unknown[]> = {};
  for (const [turn, list] of Object.entries(events)) {
    if (!Array.isArray(list)) continue;
    const fresh = list.filter(event => {
      const key = `${turn}:${JSON.stringify(event)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (fresh.length > 0) kept[turn] = fresh;
  }
  return kept;
}

/** One independent yes/no question per report category. */
const categoryQuestions = {
  Diplomacy: {
    type: "boolean",
    instructions: "Does this report concern diplomacy, relationships, agreements, or foreign policy? Assess independently of the other categories.",
  },
  Military: {
    type: "boolean",
    instructions: "Does this report concern military forces, war plans, security, or combat? Assess independently of the other categories.",
  },
  Economy: {
    type: "boolean",
    instructions: "Does this report concern the economy, trade, resources, growth, or production? Assess independently of the other categories.",
  },
  Others: {
    type: "boolean",
    instructions: "Does this report contain strategically relevant information outside diplomacy, military, and economy? It may also belong to those categories.",
  },
} satisfies Record<ReportCategory, EvaluationQuestion>;

const evaluationQuestions = {
  relay: {
    type: "boolean",
    instructions: "Should this report be relayed to the leader because it is actionable, significant, or changes diplomatic posture?",
  },
  type: {
    type: "choice",
    instructions: "Classify the report.",
    criteria: {
      Diplomatic: "Official communication, proposal, declaration, threat, or agreement",
      Intelligence: "Gathered information or observation",
      Rumor: "Gathered rumor, potentially useful information, or insight"
    },
  },
  ...categoryQuestions,
  confidence: {
    type: "score",
    instructions: "Score the report's reliability from 0 to 9, preserving fractional scores.",
    criteria: ["0: unsupported", "1: very weak", "2: weak", "3: limited", "4: below moderate", "5: moderate", "6: fairly strong", "7: strong", "8: very strong", "9: authoritative"],
  },
  importance: {
    type: "score",
    instructions: "Score strategic urgency from 0 to 9, preserving fractional scores.",
    criteria: ["0: negligible", "1: minimal", "2: very low", "3: low", "4: limited", "5: moderate", "6: notable", "7: important", "8: urgent", "9: critical"],
  },
} satisfies Record<string, EvaluationQuestion>;

/** Normalize civilization and leader names for exact matching and mention extraction. */
function normalizeName(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * Resolve the report's source and subject names to player IDs, using the visible player snapshot
 * and the calling conversation. The receiving civilization is never a subject: every report is
 * addressed to it already.
 */
function resolveReport(report: AnalystReport, parameters: StrategistParameters, callerInput: unknown): AnalystInput {
  const playersReport = getGameState(parameters, parameters.turn)?.players;
  const players = new Map<number, string[]>();
  for (const [id, player] of Object.entries(playersReport ?? {})) {
    if (typeof player !== "string" && player.IsMajor) {
      players.set(Number(id), [player.Civilization, player.Leader].filter(Boolean).map(normalizeName));
    }
  }
  const thread = callerInput as EnvoyThread | undefined;
  if (thread?.diplomacy) {
    for (const id of [thread.player1ID, thread.player2ID]) {
      const identity = identityOf(thread, id);
      if (identity) players.set(id, [...(players.get(id) ?? []), ...[identity.name, identity.leader].filter(Boolean).map(normalizeName)]);
    }
  }
  /** Resolve an explicit name without silently selecting an ambiguous civilization. */
  const resolveName = (name: string): number => {
    const matches = [...players].filter(([, names]) => names.includes(normalizeName(name)));
    if (matches.length !== 1) throw new Error(`Report player "${name}" is unknown or ambiguous.`);
    return matches[0][0];
  };
  const fromPlayerID = report.FromPlayer?.trim()
    ? resolveName(report.FromPlayer)
    : thread?.diplomacy ? audienceID(thread) : undefined;
  if (fromPlayerID === undefined) throw new Error("FromPlayer is required outside a civilization diplomacy conversation.");
  const text = ` ${normalizeName(report.Content)} ${normalizeName(report.Memo)} `;
  const aboutPlayerIDs = report.AboutPlayers === undefined
    ? [...players].filter(([, names]) => names.some(name => name && text.includes(` ${name} `))).map(([id]) => id)
    : report.AboutPlayers.map(resolveName);
  return {
    Content: report.Content,
    Context: report.Context,
    Memo: report.Memo,
    FromPlayerID: fromPlayerID,
    AboutPlayerIDs: [...new Set(aboutPlayerIDs)].filter(id => id !== parameters.playerID),
    FromTeammate: parameters.playerID !== undefined && areTeammates(playersReport, parameters.playerID, fromPlayerID),
  };
}

/** Diplomatic analyst that evaluates a report in one structured model call. */
export class DiplomaticAnalyst extends Analyst {
  readonly name = "diplomatic-analyst";
  readonly description = "An intelligence analyst who evaluates diplomatic reports and relays important information to the leader";
  public override toolDescription = "Report information to the intelligence analyst for assessment and relay to the leader. Returns immediately.";

  /** Resolve report identities while the caller's conversation is still available. */
  public override resolveHandoffInput(callerArgs: unknown, context: VoxContext<StrategistParameters>): AnalystInput {
    return resolveReport(callerArgs as AnalystReport, context.currentParameters!, context.currentInput);
  }

  /** Build the analyst identity prompt. */
  public async getSystem(parameters: StrategistParameters, _input: AnalystInput, context: VoxContext<StrategistParameters>): Promise<string> {
    return renderSystemPrompt(context, 'diplomatic-analyst', {
      leader: parameters.metadata?.YouAre?.Leader ?? "your leader",
      civilization: parameters.metadata?.YouAre?.Name ?? "your civilization",
    });
  }

  /** Prepare report, game context, and diplomatic history once for both evaluation and traces. */
  public async getInitialMessages(
    parameters: StrategistParameters,
    input: AnalystInput,
    context: VoxContext<StrategistParameters>,
  ): Promise<PreparedAgentState["messages"]> {
    // Teammate reports are relayed as-is, so they need no history or game context.
    if (input.FromTeammate) {
      return [{
        role: "user",
        content: JSON.stringify({
          context: input.Context,
          content: input.Content,
          memo: input.Memo,
          FromPlayerID: input.FromPlayerID,
          AboutPlayerIDs: input.AboutPlayerIDs,
        }),
      }];
    }
    const playerIDs = [...new Set([input.FromPlayerID, ...input.AboutPlayerIDs])];
    const results = parameters.liveTurn !== undefined && !parameters.timeline ? [] : await Promise.all(playerIDs.map(playerID => context.callTool("get-diplomatic-events", {
      PlayerID: parameters.playerID,
      OtherPlayerID: playerID,
      FromTurn: Math.max(0, parameters.turn - historyTurns),
      Formatted: true,
    }, parameters)));
    const seen = new Set<string>();
    const history = playerIDs.map((playerID, index) => {
      const events = results[index];
      return isFailedToolResult(events) || !events || typeof events !== "object"
        ? { PlayerID: playerID, status: "unavailable" }
        : { PlayerID: playerID, status: "available", events: dropSeenEvents(events as Record<string, unknown>, seen) };
    });
    const reportMessage = {
      role: "user" as const,
      content: JSON.stringify({
        context: input.Context,
        content: input.Content,
        memo: input.Memo,
        FromPlayerID: input.FromPlayerID,
        AboutPlayerIDs: input.AboutPlayerIDs,
        diplomaticHistory: history,
      }),
    };
    return [...this.getContextMessages(parameters), reportMessage];
  }

  /** Score the prepared report once and relay it only when the evaluator selects it. */
  public override async executeEvaluation(
    parameters: StrategistParameters,
    input: AnalystInput,
    context: VoxContext<StrategistParameters>,
    prepared: PreparedAgentState,
    model: Model,
    tokenOutput?: ExecuteTokenOutput,
  ): Promise<string | undefined> {
    if (input.FromTeammate) return this.relayTeammateReport(parameters, input, context);
    const { answers } = await context.evaluate(model, prepared, { questions: evaluationQuestions, tokenOutput });
    if (answers.relay.probability < 0.5) return undefined;
    context.currentSignal().throwIfAborted();
    const relay = await context.callTool("relay-message", {
      PlayerID: parameters.playerID,
      FromPlayerID: input.FromPlayerID,
      AboutPlayerIDs: input.AboutPlayerIDs,
      Message: answers.type.choice,
      Content: input.Content.slice(0, 4000),
      Confidence: answers.confidence.score,
      Importance: answers.importance.score,
      Categories: reportCategories.filter(category => answers[category].probability >= 0.5),
      Memo: input.Memo.slice(0, 500),
    }, parameters);
    if (isFailedToolResult(relay)) throw new Error("Diplomatic analyst relay-message tool failed.");
    return "Report relayed to the leader.";
  }

  /**
   * Forward a permanent teammate's report to the leader without scoring it: authoritative,
   * important enough to trigger a strategist re-decision, and visible to every briefer category.
   */
  private async relayTeammateReport(
    parameters: StrategistParameters,
    input: AnalystInput,
    context: VoxContext<StrategistParameters>,
  ): Promise<string> {
    context.currentSignal().throwIfAborted();
    const relay = await context.callTool("relay-message", {
      PlayerID: parameters.playerID,
      FromPlayerID: input.FromPlayerID,
      AboutPlayerIDs: input.AboutPlayerIDs,
      Message: "Diplomatic",
      Content: input.Content.slice(0, 4000),
      Confidence: 9,
      Importance: 7,
      Categories: [...reportCategories],
      Memo: input.Memo.slice(0, 500),
      MemoBy: "diplomat",
    }, parameters);
    if (isFailedToolResult(relay)) throw new Error("Diplomatic analyst relay-message tool failed.");
    return "Teammate report relayed to the leader.";
  }
}
