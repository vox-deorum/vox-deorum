import type { Kysely } from "kysely";
import type { TelemetryDatabase } from "../agents/telemetry/schema.js";
import { parseSpanAttributes } from "../agents/telemetry/attributes.js";
import { isFailedToolResult } from "../agents/tools/mcp-tools.js";
import { splitReportTurn } from "../../../mcp-server/dist/tools/knowledge/report-wire.js";
import { isRecord } from "../utils/guards.js";

/** Read the latest successful decision bundle, or the individual reports in older recordings. */
export async function readRecordedReports(
  db: Kysely<TelemetryDatabase>, turn: number, names: string[], traceIds?: string[]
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
    const raw = parseSpanAttributes(span)["tool.output"];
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
      if (!isRecord(output.Reports)) return reports;
      for (const key of names) {
        const report = output.Reports[key];
        if (isRecord(report)) reports.set(key, splitReportTurn(report).report);
      }
      return reports;
    }
    if (!individual.has(name)) individual.set(name, splitReportTurn(output).report);
  }
  return individual;
}
