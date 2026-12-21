/**
 * Tests for GetDecisionTool detailed mode (src/telepathist/tools/get-decision.ts) against
 * an in-memory telemetry fixture. The fixture models legacy recordings where a rejected
 * decision call (an isError tool.output) is still stored with an OK span status, and checks
 * that the tool leaves such calls out of the decisions section. Kept separate from
 * telepathist-tools.test.ts because that file's agent-registry mock reports every agent as
 * unknown, while this flow needs the strategist to resolve.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteKysely } from '../../../src/agents/telemetry/sqlite-helpers.js';
import { setupKnowledgeDatabase } from '../../../../mcp-server/dist/knowledge/schema/setup.js';
import type { KnowledgeDatabase } from '../../../../mcp-server/dist/knowledge/schema/base.js';
import type { Kysely } from 'kysely';

// Mock agent-registry to break circular dependency chain:
// telepathist-tool → VoxContext → agent-registry → strategist → VoxAgent → VoxContext
// (same seam as telepathist-tools.test.ts, but resolving simple-strategist so the
// detailed-mode agent sections render).
vi.mock('../../../src/agents/runtime/agent-registry.js', () => ({
  agentRegistry: {
    get: (name: string) => (name === 'simple-strategist' ? { description: 'Test strategist' } : undefined),
    register: () => true,
    has: (name: string) => name === 'simple-strategist',
    initializeDefaults: () => {},
    getAll: () => [],
  }
}));

import { GetDecisionTool } from '../../../src/telepathist/tools/get-decision.js';
import { GetSituationTool } from '../../../src/telepathist/tools/get-situation.js';
import type { TelepathistParameters } from '../../../src/telepathist/telepathist-parameters.js';
import type { TelemetryDatabase } from '../../../src/agents/telemetry/schema.js';
import { createTelemetryDb, type SpanSeed } from '../../helpers/telemetry-db.js';

const TURN = 12;
const controlledDatabases: Kysely<TelemetryDatabase>[] = [];

/** Build the span seeds for one turn: root, agent span, step span, and two set-strategy calls. */
function decisionSpans(): SpanSeed[] {
  const traceId = `trace-${TURN}`;
  return [
    { turn: TURN, traceId, spanId: 'root', name: `strategist.turn.${TURN}` },
    { turn: TURN, traceId, spanId: 'agent', parentSpanId: 'root', name: 'agent.simple-strategist' },
    { turn: TURN, traceId, spanId: 'step', parentSpanId: 'agent', name: `simple-strategist.turn.${TURN}.step.1` },
    {
      turn: TURN, traceId, spanId: 'call-accepted', parentSpanId: 'step', name: 'mcp-tool.set-strategy',
      attributes: {
        'tool.input': JSON.stringify({ GrandStrategy: 'ACCEPTED_MARKER', Rationale: 'r1' }),
        'tool.output': JSON.stringify(true),
      },
    },
    {
      turn: TURN, traceId, spanId: 'call-rejected', parentSpanId: 'step', name: 'mcp-tool.set-strategy',
      attributes: {
        'tool.input': JSON.stringify({ GrandStrategy: 'REJECTED_MARKER', Rationale: 'r2' }),
        'tool.output': JSON.stringify({ isError: true, content: [{ type: 'text', text: 'bad' }] }),
      },
    },
  ];
}

/** Create TelepathistParameters over an in-memory telemetry DB seeded with the decision spans. */
function createDecisionTelemetryParams(extra: SpanSeed[] = []): TelepathistParameters {
  const { db } = createTelemetryDb([...decisionSpans(), ...extra]);
  controlledDatabases.push(db);

  return {
    playerID: 1,
    gameID: 'controlled-game',
    turn: TURN,
    databasePath: '/tmp/controlled-telemetry.db',
    db,
    telepathistDb: {} as any,
    civilizationName: 'Rome',
    leaderName: 'Augustus Caesar',
    availableTurns: [TURN],
  } as TelepathistParameters;
}

afterEach(async () => {
  await Promise.all(controlledDatabases.splice(0).map((db) => db.destroy()));
});

describe('GetDecisionTool (detailed mode, legacy telemetry)', () => {
  it('should include a decision whose output succeeded and skip one whose recorded output is an error result', async () => {
    const params = createDecisionTelemetryParams();

    const sections = await new GetDecisionTool().execute({ Turns: String(TURN), Detailed: true }, params);
    const combined = sections.join('\n');

    expect(combined).toContain('ACCEPTED_MARKER');
    expect(combined).not.toContain('REJECTED_MARKER');
  });

  it.each([false, true])('reads report content from individual or bundled recordings (bundle: %s)', async bundled => {
    const report = { _Turn: 11, Options: { Technologies: { Writing: 'Libraries' } }, Strategy: { GrandStrategy: 'Capitalist' } };
    const players = { _Turn: 12, '1': { Civilization: 'Rome' } };
    const outputs = bundled ? {
      'get-decision-reports': { GameID: 'g', Timeline: 'A', CheckpointID: 12_000_010, Reports: { 'get-options': report, 'get-players': players } },
    } : { 'get-options': report, 'get-players': players };
    const params = createDecisionTelemetryParams(Object.entries(outputs).map(([name, output], i) => ({
      turn: TURN, traceId: `trace-${TURN}`, spanId: `report-${i}`, parentSpanId: 'root',
      name: `mcp-tool.${name}`, attributes: { 'tool.output': JSON.stringify(output) },
    })));
    const decisions = await new GetDecisionTool().execute({ Turns: String(TURN), Detailed: true }, params);
    expect(decisions.join('\n')).toContain('Writing');
    expect(decisions.join('\n')).not.toContain('_Turn');
    const situation = await new GetSituationTool().execute({ Turns: String(TURN), Detailed: true, Categories: ['players', 'options'] }, params);
    expect(situation.join('\n')).toContain('Rome');
    expect(situation.join('\n')).toContain('Writing');
    expect(situation.join('\n')).not.toContain('_Turn');
  });
});

it('expands trimmed spans from the matching archive and never falls back to an older decision', async ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), 'decision-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'game.db');
  const { db, sqlite } = openSqliteKysely<KnowledgeDatabase>(path);
  try {
    await setupKnowledgeDatabase(db);
    sqlite.exec(`
      INSERT INTO GameMetadata (Key, Value) VALUES ('gameId', 'controlled-game');
      INSERT INTO TurnCheckpoints (EventID, Turn, PlayerID, Kind) VALUES (12000010, 12, 1, 'steered');
      INSERT INTO CheckpointSections (EventID, Section, Subject) VALUES
        (12000010, 'PlayerSummaries', -1), (12000010, 'CityInformations', -1),
        (12000010, 'VictoryProgress', -1), (12000010, 'MilitaryReport', 1), (12000010, 'PlayerOptions', 1);
      INSERT INTO VictoryProgress (CheckpointEventID, Turn, Key, Payload, DominationVictory, ScienceVictory,
        CulturalVictory, DiplomaticVictory) VALUES (12000010, 12, 0, '{}', '{}', '{}', '{}', '{}');
      INSERT INTO PlayerOptions (CheckpointEventID, Turn, PlayerID, Payload, Technologies, Policies,
        PolicyBranches, EconomicStrategies, MilitaryStrategies)
        VALUES (12000010, 12, 1, '{}', '["Writing"]', '[]', '[]', '[]', '[]');
    `);
  } finally {
    await db.destroy();
  }
  const shared = { turn: TURN, traceId: 'trace-12', parentSpanId: 'root', name: 'mcp-tool.get-decision-reports' };
  const params = createDecisionTelemetryParams([
    { ...shared, spanId: 'old', attributes: {
      'tool.output': JSON.stringify({ Reports: { 'get-options': { Options: { Technologies: ['STALE'] } } } }),
    } },
    { ...shared, spanId: 'trimmed', attributes: {
      'tool.input': JSON.stringify({ PlayerID: 1, Mode: 'Flavor', After: 0 }),
      'tool.output': JSON.stringify({ GameID: 'controlled-game', Timeline: 'A', CheckpointID: 12_000_010 }),
    } },
  ]);
  params.gameDbPath = path;
  const input = { Turns: '12', Detailed: true };
  const situation = new GetSituationTool();
  const decision = new GetDecisionTool();
  const text = (await situation.execute(input, params)).join('\n');
  expect(text).toContain('Writing');
  expect(text).toContain('Growth');
  expect((await decision.execute(input, params)).join('\n')).toContain('Writing');

  params.gameDbPath = join(folder, 'missing.db');
  expect((await situation.readDetailedTurn(TURN, params, ['options'])).hasGameState).toBe(false);
  const missing = (await decision.execute(input, params)).join('\n');
  expect(missing).toMatch(/options unavailable/i);
  expect(missing).not.toContain('STALE');
});
