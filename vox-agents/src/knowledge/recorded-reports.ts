import type { Kysely } from "kysely";
import type { TelemetryDatabase } from "../agents/telemetry/schema.js";
import { parseSpanAttributes } from "../agents/telemetry/attributes.js";
import { isFailedToolResult } from "../agents/tools/mcp-tools.js";
import { splitReportTurn } from "../../../mcp-server/dist/tools/knowledge/report-wire.js";
import { isRecord } from "../utils/guards.js";
import { findKnowledgeDb, openReadonlyGameDb } from "./database.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("RecordedReports");

export interface RecordedSeat {
  gameID: string;
  playerID: number;
  gameDbPath?: string;
}

/** Expand a trimmed span only against its own seat and finished game. */
async function archivedReports(seat: RecordedSeat, turn: number, raw: unknown, output: Record<string, unknown>) {
  const input = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isRecord(input) || input.PlayerID !== seat.playerID || output.GameID !== seat.gameID) {
    throw new Error('Recorded game or player does not match the requested seat');
  }
  const path = seat.gameDbPath ?? findKnowledgeDb(seat.gameID);
  const db = path && openReadonlyGameDb(path);
  if (!db) throw new Error('Knowledge archive unavailable');
  try {
    const { readArchivedDecisionReports } = await import("../../../mcp-server/dist/tools/index.js");
    return (await readArchivedDecisionReports(db, turn, input, output)).Reports;
  } finally {
    await db.destroy();
  }
}

/** Read the latest successful decision bundle, or the individual reports in older recordings. */
export async function readRecordedReports(
  db: Kysely<TelemetryDatabase>, turn: number, names: string[], traceIds?: string[], seat?: RecordedSeat
): Promise<Map<string, any>> {
  let query = db.selectFrom("spans").selectAll()
    .where("turn", "=", turn)
    .where("name", "in", ["mcp-tool.get-decision-reports", ...names.map(name => `mcp-tool.${name}`)])
    .where("statusCode", "!=", 2)
    .orderBy("startTime", "desc");
  if (traceIds) query = query.where("traceId", "in", traceIds);
  const spans = await query.execute();
  const individual = new Map<string, any>();
  for (const span of spans) {
    const attributes = parseSpanAttributes(span);
    const raw = attributes["tool.output"];
    let output: unknown;
    try {
      output = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      continue;
    }
    if (!isRecord(output) || isFailedToolResult(output)) continue;
    const name = span.name.replace("mcp-tool.", "");
    if (name === "get-decision-reports") {
      const reports = new Map<string, any>();
      // A checkpoint-only span must not fall through to an older decision or a chat snapshot.
      let bundle = output.Reports;
      if (!isRecord(bundle) && seat) {
        try {
          bundle = await archivedReports(seat, turn, attributes["tool.input"], output);
        } catch (error) {
          logger.debug("Recorded decision reports unavailable", { gameID: seat.gameID, playerID: seat.playerID, turn, error });
          return reports;
        }
      }
      if (!isRecord(bundle)) return reports;
      for (const key of names) {
        const report = bundle[key];
        if (isRecord(report)) reports.set(key, splitReportTurn(report).report);
      }
      return reports;
    }
    if (!individual.has(name)) individual.set(name, splitReportTurn(output).report);
  }
  return individual;
}
