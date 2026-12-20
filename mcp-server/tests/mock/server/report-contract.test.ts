/**
 * Recorded reports through real transports: every state report keeps its dynamic keys and _Turn
 * together, and the report context, errors and event limits are the same over HTTP and stdio.
 */
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../../src/utils/config.js';
import { isolateExternalManagers, readPublishedUrl } from '../../fixtures/server-process.js';
import { configureGameDatabase } from '../../fixtures/game-database.js';
import { reportFixtureGame, reportFixtureTimeline, serveRecordedReports } from '../../fixtures/report-store.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { composeVisibility } from '../../../src/knowledge/helpers/visibility.js';

/** A complete city row of Rome's, visible to Greece. */
function city(key: number) {
  return {
    Key: key, Owner: 'Augustus', Name: `City${key}`, X: key, Y: 2, Population: 5, MajorityReligion: null,
    DefenseStrength: 10, HitPoints: 100, MaxHitPoints: 100, IsCapital: 0, IsPuppet: 0, IsOccupied: 0, IsCoastal: 0,
    FoodStored: 0, FoodPerTurn: 1, ProductionStored: 0, ProductionPerTurn: 1, GoldPerTurn: 1, SciencePerTurn: 1,
    CulturePerTurn: 1, FaithPerTurn: 0, TourismPerTurn: 0, HappinessDelta: 0, RazingTurns: 0, ResistanceTurns: 0,
    BuildingCount: 0, Wonders: [], ImportantBuildings: [], GreatWorkCount: 0, CurrentProduction: null, ProductionTurnsLeft: 0,
    Player0: 2, Player1: 1,
  };
}

/** Every persona column with one value. */
function persona(value = 5): Record<string, number> {
  return Object.fromEntries([
    'VictoryCompetitiveness', 'WonderCompetitiveness', 'MinorCivCompetitiveness', 'Boldness',
    'WarBias', 'HostileBias', 'WarmongerHate', 'NeutralBias', 'FriendlyBias', 'GuardedBias', 'AfraidBias',
    'DiplomaticBalance', 'Friendliness', 'WorkWithWillingness', 'WorkAgainstWillingness', 'Loyalty',
    'MinorCivFriendlyBias', 'MinorCivNeutralBias', 'MinorCivHostileBias', 'MinorCivWarBias',
    'DenounceWillingness', 'Forgiveness', 'Meanness', 'Neediness', 'Chattiness', 'DeceptiveBias',
  ].map(field => [field, value]));
}

/** The world sections every round end and steered turn end carries. */
function world(cities: unknown[]) {
  return {
    PlayerSummaries: [
      { Key: 0, Era: 'ERA_ANCIENT', Cities: cities.length, Population: 5, Gold: 50, GoldPerTurn: 3, Technologies: 4,
        OutgoingTradeRoutes: { Available: 2 },
        DiplomaticDeals: { Greece: [{ TurnsRemaining: 10, WeGive: {}, TheyGive: ['5 Gold per Turn'] }] },
        Player0: 2, Player1: 1 },
      { Key: 1, Era: 'ERA_ANCIENT', Cities: 1, Population: 4, Gold: 40, GoldPerTurn: 2, Technologies: 3, Player0: 1, Player1: 2 },
    ],
    CityInformations: cities,
    VictoryProgress: [{ DominationVictory: {}, ScienceVictory: { Rome: 2 }, CulturalVictory: {}, DiplomaticVictory: {} }],
    PlayerOptions: [{
      PlayerID: 0, EconomicStrategies: [10], MilitaryStrategies: [20], Technologies: [100, 101], NextResearch: 101,
      Policies: [10], PolicyBranches: [1], NextPolicy: null, NextBranch: null, FirstTenets: {}, FirstTenet: -1, Ideology: -1,
      Waiting: ['Research'], FirstTenetWindowOpen: false,
    }],
  };
}

/** Round 99 with one city, Rome's steered turn 100 with valid empty cities and zones, then round 100. */
async function recordGame(store: KnowledgeStore): Promise<void> {
  const capture = (snapshot: unknown) => ({ timeline: reportFixtureTimeline, snapshot });
  await store.handleGameEvent(99_000_050, 'PlayerDoneTurn', { PlayerID: 63, NextPlayerID: 0 }, undefined, undefined, capture(world([city(10)])));
  await store.handleGameEvent(99_000_060, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 1 }, composeVisibility([0, 1]));
  await store.handleGameEvent(100_000_010, 'PlayerDoneTurn', { PlayerID: 0, NextPlayerID: 1 }, undefined, undefined, capture({
    Steered: true, ...world([]),
    PlayerOpinions: { 1: [['Likes your culture'], ['You trust them']] },
    PlayerStrategy: { GrandStrategy: 1, EconomicStrategies: [10], MilitaryStrategies: [20] },
    PlayerPersona: persona(),
    MilitaryReport: [{}, {}],
  }));
  await store.handleGameEvent(100_000_020, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 2 }, composeVisibility([0]));
  await store.handleGameEvent(100_000_050, 'PlayerDoneTurn', { PlayerID: 63, NextPlayerID: 0 }, undefined, undefined,
    capture(world([city(10), city(11)])));
}

/** Read one tool result through a client: its structured value, or its error text. */
async function read(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text?: string }>).find(item => item.type === 'text')?.text ?? '';
  if (result.isError) return { error: text.replace(/^Error executing tool [^:]+: /, '') };
  // The text and the structured content say the same
  expect(JSON.parse(text)).toEqual(result.structuredContent);
  return result.structuredContent;
}

/** Every read the contract compares between transports. */
async function readAll(client: Client) {
  return {
    context: await read(client, 'get-report-context'),
    players: await read(client, 'get-players', { PlayerID: 0 }),
    decision: await read(client, 'get-decision-reports', { PlayerID: 0, Mode: 'Flavor', After: 99_000_050 }),
    cities: await read(client, 'get-cities', { PlayerID: 1 }),
    military: await read(client, 'get-military-report', { PlayerID: 0 }),
    victory: await read(client, 'get-victory-progress', { PlayerID: 0 }),
    options: await read(client, 'get-options', { PlayerID: 0, Mode: 'Flavor' }),
    nothing: await read(client, 'get-decision-reports', { PlayerID: 1, After: 0 }),
    noEvents: await read(client, 'get-events', { Before: -1, Original: true }),
    eventsAtRound99: await read(client, 'get-events', { Before: 99_000_050, Original: true }),
    events: await read(client, 'get-events', { Original: true }),
    noDiplomacy: await read(client, 'get-diplomatic-events', { PlayerID: 0, ToTurn: -1 }),
    diplomacyAtSteered: await read(client, 'get-diplomatic-events', { PlayerID: 0, ToTurn: 99 }),
    diplomacy: await read(client, 'get-diplomatic-events', { PlayerID: 0 }),
  };
}

describe('recorded report contract', () => {
  it('keeps dynamic keys, _Turn, the context, errors and event limits through HTTP and stdio', async () => {
    const previous = {
      type: config.transport.type,
      host: config.transport.host,
      port: config.transport.port,
      eventPipeEnabled: config.bridgeService.eventPipe.enabled,
      shutdownFile: process.env.MCP_SHUTDOWN_URL_FILE,
    };
    const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'mcp-report-contract-'));
    const knowledgeDirectory = path.join(tempDirectory, 'knowledge');
    await mkdir(knowledgeDirectory);
    const shutdownFile = path.join(tempDirectory, 'shutdown-url.txt');
    let closeHttpServer: (() => Promise<void>) | undefined;
    let closeReports: (() => Promise<void>) | undefined;
    let closeGameDatabase: (() => Promise<void>) | undefined;
    let httpClient: Client | undefined;
    let stdioClient: Client | undefined;
    const restoreManagers = await isolateExternalManagers();

    try {
      config.transport.type = 'http';
      config.transport.host = '127.0.0.1';
      config.transport.port = 0;
      config.bridgeService.eventPipe.enabled = false;
      process.env.MCP_SHUTDOWN_URL_FILE = shutdownFile;

      const { gameDatabase, knowledgeManager } = await import('../../../src/server.js');
      closeGameDatabase = await configureGameDatabase(gameDatabase);
      closeReports = await serveRecordedReports(knowledgeManager, knowledgeDirectory);
      await knowledgeManager.getStore().storePublicKnowledge('PlayerInformations', 0,
        { Civilization: 'Rome', Leader: 'Augustus', TeamID: 0, IsHuman: 0, IsMajor: 1 } as any);
      await knowledgeManager.getStore().storePublicKnowledge('PlayerInformations', 1,
        { Civilization: 'Greece', Leader: 'Alexander', TeamID: 1, IsHuman: 0, IsMajor: 1 } as any);
      await recordGame(knowledgeManager.getStore());

      const { startHttpServer } = await import('../../../src/http.js');
      closeHttpServer = await startHttpServer(false);
      const shutdownUrl = await readPublishedUrl(shutdownFile);
      httpClient = new Client({ name: 'http-report-client', version: '1.0.0' });
      await httpClient.connect(new StreamableHTTPClientTransport(new URL(shutdownUrl.replace(/\/shutdown$/, '/mcp'))));

      const stdioBootstrap = fileURLToPath(new URL('../../fixtures/start-source-stdio.ts', import.meta.url));
      stdioClient = new Client({ name: 'stdio-report-client', version: '1.0.0' });
      const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
      await stdioClient.connect(new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', stdioBootstrap],
        cwd: process.cwd(),
        env: { ...environment, FIXTURE_LANGUAGE: 'en_US', FIXTURE_REPORT_STORE: knowledgeDirectory },
      }));

      const http = await readAll(httpClient);
      const stdio = await readAll(stdioClient);
      expect(stdio).toEqual(http);

      expect(http.context).toEqual({ GameID: reportFixtureGame, Timeline: reportFixtureTimeline, CheckpointID: 100_000_050, EventID: 100_000_050 });
      // Dynamic keys and _Turn travel together
      expect(http.players).toMatchObject({ _Turn: 100, 0: { Civilization: 'Rome' }, 1: { Civilization: 'Greece' } });
      expect(http.decision).toMatchObject({ GameID: reportFixtureGame, Timeline: reportFixtureTimeline, CheckpointID: 100_000_010 });
      const reports = (http.decision as any).Reports;
      expect(reports['get-players']).toMatchObject({ _Turn: 100, 0: {
        Civilization: 'Rome', Gold: 50, OutgoingTradeRoutes: { Available: 2 },
        DiplomaticDeals: { Greece: [{ TurnsRemaining: 10, TheyGive: ['5 Gold per Turn'] }] },
      } });
      // Rome's two cities, grouped under their owner, beside the turn
      expect((http.cities as any)._Turn).toBe(100);
      const owners = Object.keys(http.cities as object).filter(key => key !== '_Turn');
      expect(owners).toHaveLength(1);
      expect(Object.keys((http.cities as any)[owners[0]])).toHaveLength(2);
      // A valid empty section is an empty report at its own turn
      expect(reports['get-cities']).toEqual({ _Turn: 100 });
      expect(http.military).toEqual({ 'Unit Stats': {}, _Turn: 100 });
      expect(http.victory).toMatchObject({ _Turn: 100 });
      expect(reports['get-options']).toMatchObject({ _Turn: 100, IsStrategist: true, Waiting: ['Research'] });
      expect(http.options).not.toHaveProperty('IsStrategist');
      expect(http.options).not.toHaveProperty('Waiting');
      expect(Object.keys(reports['get-events'])).toEqual(['99']);
      // Errors name their code
      expect(http.nothing).toEqual({ error: expect.stringMatching(/^NO_PICTURE: /) });
      // Events stop at the bound, and an empty bound reads none
      expect(http.noEvents).toEqual({ events: [] });
      expect((http.eventsAtRound99 as any).events.map((event: any) => event.ID)).toEqual([99_000_050]);
      expect((http.events as any).events.map((event: any) => event.ID)).toEqual([99_000_050, 99_000_060, 100_000_010, 100_000_020, 100_000_050]);
      expect(http.noDiplomacy).toEqual({});
      expect(Object.keys(http.diplomacyAtSteered as object)).toEqual(['99']);
      expect(Object.keys(http.diplomacy as object)).toEqual(['99', '100']);

      // The listed output schemas validate the dynamic object, not only _Turn
      for (const transport of [httpClient, stdioClient]) {
        const tools = await transport.listTools();
        const players = tools.tools.find(tool => tool.name === 'get-players')!;
        expect(players.outputSchema).toMatchObject({ required: ['_Turn'], additionalProperties: expect.anything() });
        expect(tools.tools.map(tool => tool.name)).toContain('get-report-context');
        for (const name of ['get-players', 'get-cities', 'get-options', 'get-military-report', 'get-victory-progress', 'get-events', 'get-diplomatic-events']) {
          const tool = tools.tools.find(tool => tool.name === name)!;
          expect(tool.inputSchema.properties).not.toHaveProperty('AsOf');
          expect(tool.inputSchema.properties).not.toHaveProperty('Timeline');
          expect(tool._meta?.autoComplete).not.toContain('AsOf');
          expect(tool._meta?.autoComplete).not.toContain('Timeline');
        }
        const decision = tools.tools.find(tool => tool.name === 'get-decision-reports')!;
        expect(Object.keys(decision.inputSchema.properties!)).toEqual(['PlayerID', 'Mode', 'After']);
      }
    } finally {
      await stdioClient?.close();
      await httpClient?.close();
      await closeHttpServer?.();
      await closeReports?.();
      await closeGameDatabase?.();
      restoreManagers();
      config.transport.type = previous.type;
      config.transport.host = previous.host;
      config.transport.port = previous.port;
      config.bridgeService.eventPipe.enabled = previous.eventPipeEnabled;
      if (previous.shutdownFile === undefined) delete process.env.MCP_SHUTDOWN_URL_FILE;
      else process.env.MCP_SHUTDOWN_URL_FILE = previous.shutdownFile;
      await rm(tempDirectory, { recursive: true, force: true });
    }
  }, 60000);
});
