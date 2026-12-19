/**
 * Tests for the set-relationship action tool. The Lua boundary is stubbed (no bridge);
 * player-existence validation reads real seeded PlayerInformations from the in-memory
 * store (so the getter never reaches Lua), and the RelationshipChanges store write,
 * change detection, and replay push run for real. The instruction it records reaches
 * get-options once a later turn end freezes it into the recorded options.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, seedPlayer, actionPushes, captureDirectives, recordTurnEnd } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import createSetRelationshipTool from '../../../src/tools/actions/set-relationship.js';
import createGetOptionsTool from '../../../src/tools/knowledge/get-options.js';
import { getTool } from '../../../src/tools/index.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import { gameDatabase } from '../../../src/server.js';
import type { DirectiveUpdates } from '../../../src/knowledge/helpers/directives.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { connectToolClient } from '../tool-client.js';

const tool = createSetRelationshipTool();
const readTool = createGetOptionsTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;
let directives: DirectiveUpdates;

beforeEach(async () => {
  store = await setupStore(10);
  // Seed both players so readPublicKnowledgeBatch returns from cache (no Lua getter).
  await seedPlayer(store, 0, { civilization: 'Rome' });
  await seedPlayer(store, 1, { civilization: 'Egypt' });
  enumMappings.GrandStrategy = { 0: 'None' };
  for (const name of ['getTechnology', 'getPolicy', 'getEconomicStrategy', 'getMilitaryStrategy']) {
    vi.spyOn(getTool(name)!, 'getSummaries').mockResolvedValue([] as any);
  }
  // Recording a turn end localizes its payload, which needs the absent localization DB
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  directives = captureDirectives();
  client = await connectToolClient(tool, readTool);
});

/** End round 10 with Rome's options, freezing the instructions recorded so far, then read them. */
async function readOptionsAfterRound() {
  await recordTurnEnd(store, 10_000_100, 63, {
    PlayerOptions: [{
      PlayerID: 0, EconomicStrategies: [], MilitaryStrategies: [], Technologies: [], NextResearch: null,
      Policies: [], PolicyBranches: [], NextPolicy: null, NextBranch: null, FirstTenets: [], FirstTenet: -1, Ideology: -1,
    }],
  }, { directives });
  return client.call({ PlayerID: 0 }, readTool.name);
}

afterEach(async () => {
  vi.restoreAllMocks();
  delete (enumMappings as any).GrandStrategy;
  await client.close();
  await store.close();
});

/** Stub the Lua boundary so super.call() returns canned previous public/private values. */
function mockLua(previousPublic: number, previousPrivate: number, targetName = 'Egypt') {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({
    success: true,
    result: {
      PreviousPublic: previousPublic,
      PreviousPrivate: previousPrivate,
      TargetPlayerName: targetName,
    },
  } as any);
}

describe('set-relationship', () => {
  it.each([-100, 100])('accepts relationship modifier endpoint %i through MCP', async (value) => {
    mockLua(0, 0);

    const result = await client.call({
      PlayerID: 0,
      TargetID: 1,
      Public: value,
      Private: value,
      Rationale: 'Endpoint modifier',
    });

    expect(result.Success).toBe(true);
    const options = await readOptionsAfterRound();
    expect(options.Relationships.Egypt).toMatchObject({ Public: value, Private: value });
  });

  it('throws and pushes nothing when the target player is not seeded', async () => {
    mockLua(0, 0);
    await expect(
      client.call({ PlayerID: 0, TargetID: 5, Public: 10, Rationale: 'r' })
    ).rejects.toThrow();
    expect(actionPushes()).toHaveLength(0);
  });

  it('records the relationship stamped with the turn, shown once a turn end captures options', async () => {
    mockLua(0, 0);

    await client.call({
      PlayerID: 0,
      TargetID: 1,
      Public: 30,
      Private: -20,
      Rationale: 'Build trust',
    });

    // The live change log is unchanged; the report shows the instruction frozen at the round end
    const logged = await store.getDatabase().selectFrom('RelationshipChanges').selectAll().execute();
    expect(logged).toMatchObject([{ PlayerID: 0, TargetID: 1, PublicValue: 30, PrivateValue: -20, Rationale: 'Build trust', Turn: 10 }]);
    expect(directives.get(0)).toEqual({ Relationships: { 1: { Public: 30, Private: -20, Rationale: 'Build trust', Turn: 10 } } });
    const result = await readOptionsAfterRound();
    expect(result.Relationships.Egypt).toEqual({
      Public: 30,
      Private: -20,
      Rationale: 'Build trust',
      UpdatedTurn: 10,
    });
  });

  it('pushes a replay action with the changed deltas, omitting the unchanged value', async () => {
    mockLua(5, 5); // previous public/private both 5

    await client.call({
      PlayerID: 0,
      TargetID: 1,
      Public: 30,
      Private: 5, // unchanged vs previous private
      Rationale: 'shift',
    });

    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ playerID: 0, actionType: 'relationship', replayPrefix: '', rationale: 'shift', turn: 10 });
    expect(pushes[0].summary).toContain('Egypt');
    expect(pushes[0].summary).toContain('Public');
    expect(pushes[0].summary).toContain('30');
    expect(pushes[0].summary).not.toContain('Private'); // unchanged value omitted
  });

  it('does not push a replay action when both values are unchanged', async () => {
    mockLua(10, 20);

    await client.call({
      PlayerID: 0,
      TargetID: 1,
      Public: 10,
      Private: 20,
      Rationale: 'noop',
    });

    expect(actionPushes()).toHaveLength(0);
  });

  it('does no store write or push when the Lua call fails', async () => {
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false } as any);

    const result = await client.call({
      PlayerID: 0,
      TargetID: 1,
      Public: 30,
      Rationale: 'r',
    });
    expect(result.Success).toBe(false);
    expect(directives.size).toBe(0);
    const options = await readOptionsAfterRound();
    expect(options.Relationships ?? {}).toEqual({});
    expect(actionPushes()).toHaveLength(0);
  });
});
