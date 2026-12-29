/**
 * Seat telemetry cleanup after a completed game's archive (src/strategist/seats/vox-player.ts and
 * src/strategist/session/strategist-session.ts). A seat deletes its own telemetry database only
 * after it has closed it, with the final spans and workspace commits refreshed into the archive,
 * and keeps it on any doubt. The session hands out the permissions and waits for seats to close.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyRecordedTurn } from '../../helpers/recorded-turn.js';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { trace } from '@opentelemetry/api';
import { deferred } from '../../helpers/deferred.js';
import { installMockMcpClient, mockMcpClient, textResult, structuredResult } from '../../helpers/mock-mcp-client.js';

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

vi.mock('../../../src/game/vox-civilization.js', () => ({
  voxCivilization: {
    isAttached: vi.fn(() => false),
    onGameExit: vi.fn(),
    onGameBound: vi.fn(),
    destroy: vi.fn(),
    killGame: vi.fn(async () => {}),
    restoreLaunchSettings: vi.fn(async () => {}),
  },
}));

import { VoxPlayer } from '../../../src/strategist/seats/vox-player.js';
import { VoxContext } from '../../../src/agents/runtime/vox-context.js';
import { wrapMCPTool } from '../../../src/agents/tools/mcp-tools.js';
import { HumanDecisionBus } from '../../../src/strategist/seats/human-decision-bus.js';
import { StrategistSession } from '../../../src/strategist/session/strategist-session.js';
import { mcpClient } from '../../../src/agents/mcp/mcp-client.js';
import { sqliteExporter } from '../../../src/instrumentation.js';
import type { PlayerConfig } from '../../../src/types/config.js';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';

const gameID = 'game-archive';
const strategist = 'simple-strategist';
const originalDataDir = (sqliteExporter as any).dataDir as string;
const originalDrain = VoxPlayer.rootDrainTimeoutMs;
let root: string;
let archiveDir: string;

/** Create a seat with a workspace store in its telemetry database. */
function seat(playerID = 0): VoxPlayer {
  return new VoxPlayer({
    playerID,
    slot: String(playerID),
    playerConfig: { strategist, llms: {}, files: 'write' } as PlayerConfig,
    gameID,
    initialTurn: 1,
    humanDecisionBus: new HumanDecisionBus(),
  });
}

/** The seat's telemetry database and its archive copy. */
function files(playerID = 0) {
  const name = `${gameID}-player-${playerID}.db`;
  return { source: path.join(root, strategist, name), archive: path.join(archiveDir, name) };
}

/** Copy the seat's database into the archive and publish the attempt, as the MCP server does. */
async function archiveSeat(playerID = 0, attemptId = 'attempt-1') {
  const database = files(playerID);
  const reader = new Database(database.source, { readonly: true });
  await reader.backup(database.archive);
  reader.close();
  fs.mkdirSync(path.join(root, '.archive-guard'), { recursive: true });
  fs.writeFileSync(path.join(root, '.archive-guard', `${gameID}.attempt`), attemptId);
  return database;
}

/** Export one span for a seat through the real telemetry pipeline. */
function span(player: VoxPlayer, name: string): void {
  trace.getTracer('archive-test').startSpan(name, { attributes: { 'vox.context.id': player.context.id } }).end();
}

/** Record one workspace commit on a seat. */
function commit(player: VoxPlayer, name: string): void {
  player.context.store!.commit({ kind: 'notes', turn: 2, author: 'agent', changes: [{ path: `game/${name}.md`, type: 'file', content: name }] });
}

/** Read the span names and workspace notes in a database file. */
function contents(file: string): { spans: string[]; notes: number } {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const spans = db.prepare('SELECT name FROM spans ORDER BY id').pluck().all() as string[];
    const notes = db.prepare(`SELECT COUNT(*) FROM ws_commits WHERE kind = 'notes'`).pluck().get() as number;
    return { spans, notes };
  } finally {
    db.close();
  }
}

/** Whether the source or any of its sidecars remain. */
const remaining = (source: string) => ['', '-wal', '-shm'].filter(suffix => fs.existsSync(source + suffix));

beforeEach(async () => {
  const mcp = installMockMcpClient();
  mcp.respondWith('set-metadata', textResult(true));
  mcp.respondWith('set-strategist', textResult(true));
  mcp.respondWith('lua-executor', structuredResult({ Success: true }));
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-player-archive-'));
  archiveDir = path.join(root, '..', `${path.basename(root)}-archive`);
  fs.mkdirSync(archiveDir, { recursive: true });
  (sqliteExporter as any).dataDir = root;
});

afterEach(() => {
  (sqliteExporter as any).dataDir = originalDataDir;
  VoxPlayer.rootDrainTimeoutMs = originalDrain;
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(archiveDir, { recursive: true, force: true });
});

describe('VoxPlayer archive cleanup', () => {
  it('deletes its closed telemetry database after refreshing the archive with final spans and commits', async () => {
    const player = seat();
    span(player, 'early');
    await sqliteExporter.forceFlush();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [{ source: database.source, archive: database.archive }]);

    // Work after the archive, including a span still buffered when the seat closes.
    commit(player, 'late');
    span(player, 'final');
    expect(player.finishedSnapshot).toBeUndefined();
    await Promise.all([player.dispose(), player.dispose()]);

    expect(remaining(database.source)).toEqual([]);
    expect(contents(database.archive)).toEqual({ spans: ['early', 'final'], notes: 1 });
    // The refreshed archive is the seat's final snapshot, which a retained game publishes.
    expect(player.finishedSnapshot).toEqual({ source: database.source, archive: database.archive });
  });

  it('matches its own entry by canonical path and loses permission when a later notification omits it', async () => {
    const player = seat();
    span(player, 'early');
    await sqliteExporter.forceFlush();
    const database = await archiveSeat();
    const other = files(1);
    const spelled = process.platform === 'win32' ? database.source.toUpperCase() : database.source;
    expect(player.setArchivePermission('attempt-1', [other, { source: spelled, archive: database.archive }])).toBe(true);
    expect(player.setArchivePermission('attempt-2', [other])).toBe(false);
    await player.dispose();
    expect(remaining(database.source)).toEqual(['']);
    expect(player.finishedSnapshot).toBeUndefined();
  });

  it('keeps its database when a later archive attempt replaced the one that granted permission', async () => {
    const player = seat();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [database]);
    // A repeated victory whose notification this seat missed.
    fs.writeFileSync(path.join(root, '.archive-guard', `${gameID}.attempt`), 'attempt-2');
    await player.dispose();
    expect(remaining(database.source)).toEqual(['']);
    expect(player.finishedSnapshot).toBeUndefined();
  });

  it('keeps its database when a run does not unwind before close', async () => {
    VoxPlayer.rootDrainTimeoutMs = 50;
    const player = seat(7);
    const database = await archiveSeat(7);
    player.setArchivePermission('attempt-1', [database]);
    const stuck = deferred();
    void player.context.withRun({}, () => stuck.promise);
    await player.dispose();
    expect(remaining(database.source)).toEqual(['']);
    stuck.resolve();
  });

  it('keeps its database when the final flush fails even if the following flush succeeds', async () => {
    const player = seat();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [database]);
    vi.spyOn(sqliteExporter, 'forceFlush').mockRejectedValueOnce(new Error('failed batch'));
    await player.execute(() => player.abort(true));
    expect(remaining(database.source)).toEqual(['']);
    expect(player.finishedSnapshot).toBeUndefined();
  });

  it('waits for a pending batch that has not reached the closing seat yet', async () => {
    const first = seat(5);
    const player = seat(6);
    const database = await archiveSeat(6);
    player.setArchivePermission('attempt-1', [database]);
    const gate = deferred();
    const entered = deferred();
    const db = sqliteExporter.getDatabase(first.context.id);
    const insert = db.insertInto.bind(db);
    vi.spyOn(db, 'insertInto').mockImplementationOnce((table: any) => ({
      values: (rows: any) => ({ execute: async () => {
        entered.resolve();
        await gate.promise;
        return insert(table).values(rows).execute();
      } }),
    }) as any);
    /** One span in the export batch, without scheduling a separate processor export. */
    const row = (id: string, name: string) => ({
      attributes: { 'vox.context.id': id }, name, status: { code: 0 },
      startTime: [1, 0], endTime: [2, 0], spanContext: () => ({ traceId: 'trace', spanId: name }),
    }) as unknown as ReadableSpan;
    const exported = sqliteExporter.export([row(first.context.id, 'first'), row(player.context.id, 'pending')], () => {});
    await entered.promise;
    const closing = player.dispose();
    await vi.waitFor(() => expect(sqliteExporter.getActiveConnections()).toContain(first.context.id));
    expect(fs.existsSync(database.source)).toBe(true);
    gate.resolve();
    await Promise.all([exported, closing]);
    expect(remaining(database.source)).toEqual([]);
    expect(contents(database.archive).spans).toContain('pending');
    await first.dispose();
  });

  it('keeps the source and its original routing after the running seat misses its deadline', async () => {
    VoxPlayer.rootDrainTimeoutMs = 25;
    const player = seat(8);
    const database = await archiveSeat(8);
    player.setArchivePermission('attempt-1', [database]);
    const stuck = deferred();
    const entered = deferred();
    const original = player.context.callTool.bind(player.context);
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name, args, parameters) => {
      if (name === 'pause-game') {
        entered.resolve();
        await stuck.promise;
        return undefined;
      }
      return original(name, args, parameters);
    });
    const loop = player.execute(() => notifyRecordedTurn(player, 2));
    await entered.promise;
    player.abort(true);
    await player.whenClosed();
    expect(fs.existsSync(database.source)).toBe(true);
    expect(() => sqliteExporter.createContext(player.context.id, 'other-strategist')).toThrow();
    stuck.resolve();
    await loop;
    await sqliteExporter.forceFlush();
    expect(contents(database.source).spans.some(name => name.startsWith('player.'))).toBe(true);
    await sqliteExporter.closeContext(player.context.id);
  });

  /**
   * Start a seat with the real wrapped pause and resume tools and hold it busy on turn 2, then send
   * turn 3, whose pause is held as well. Returns the barriers that release each pause.
   */
  async function busySeat(playerID: number) {
    const player = seat(playerID);
    for (const name of ['pause-game', 'resume-game']) {
      player.context.tools[name] = wrapMCPTool({ name, inputSchema: { type: 'object', properties: { PlayerID: { type: 'number' } } } } as any, player.context as any);
    }
    const turnPause = deferred();
    const heldPause = deferred();
    const turnEntered = deferred();
    const heldEntered = deferred();
    let pauses = 0;
    mockMcpClient.onTool('pause-game', async () => {
      if (++pauses === 1) {
        turnEntered.resolve();
        await turnPause.promise;
      } else {
        heldEntered.resolve();
        await heldPause.promise;
      }
      return textResult(true);
    });
    mockMcpClient.respondWith('resume-game', textResult(true));
    const loop = player.execute(() => notifyRecordedTurn(player, 2));
    await turnEntered.promise;
    notifyRecordedTurn(player, 3);
    await heldEntered.promise;
    return { player, loop, turnPause, heldPause };
  }

  /** The number of spans with a name in a database file. */
  const count = (file: string, name: string) => contents(file).spans.filter(current => current === name).length;

  it('waits for a busy-turn pause and its late resume before refreshing the archive', async () => {
    const { player, loop, turnPause, heldPause } = await busySeat(3);
    const database = await archiveSeat(3);
    const shutdown = vi.spyOn(player.context, 'shutdown');
    // Victory: the archive holds the seat, then the session stops it while the pause is pending.
    player.setArchivePermission('attempt-1', [database]);
    player.abort(true);
    turnPause.resolve();
    await vi.waitFor(() => expect(shutdown).toHaveBeenCalled());
    expect(fs.existsSync(database.source)).toBe(true);
    expect(mockMcpClient.calls('resume-game')).toHaveLength(2);

    heldPause.resolve();
    await loop;
    await player.whenClosed();
    // The held pause ended after the turn, so the seat resumed the game once more.
    expect(mockMcpClient.calls('resume-game')).toHaveLength(3);
    expect(remaining(database.source)).toEqual([]);
    expect(count(database.archive, 'mcp-tool.pause-game')).toBe(2);
    expect(count(database.archive, 'mcp-tool.resume-game')).toBe(3);
    await sqliteExporter.forceFlush();
    expect(remaining(database.source)).toEqual([]);
  });

  it('keeps the source and its routing when a busy-turn pause outlasts the drain, taking its late spans', async () => {
    VoxPlayer.rootDrainTimeoutMs = 50;
    const { player, loop, turnPause, heldPause } = await busySeat(4);
    const database = await archiveSeat(4);
    player.setArchivePermission('attempt-1', [database]);
    player.abort(true);
    turnPause.resolve();
    await loop;
    await player.whenClosed();
    expect(fs.existsSync(database.source)).toBe(true);

    heldPause.resolve();
    await vi.waitFor(() => expect(mockMcpClient.calls('resume-game')).toHaveLength(3));
    await vi.waitFor(async () => {
      await sqliteExporter.forceFlush();
      expect(count(database.source, 'mcp-tool.resume-game')).toBe(3);
    });
    expect(count(database.source, 'mcp-tool.pause-game')).toBe(2);
    await sqliteExporter.closeContext(player.context.id);
  });

  it('keeps the source if refreshing its archive fails after the seat closes', async () => {
    const player = seat();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [database]);
    fs.rmSync(database.archive);
    fs.rmdirSync(archiveDir);
    await player.dispose();
    expect(remaining(database.source)).toEqual(['']);
    fs.mkdirSync(archiveDir);
  });

  it('keeps the source if the workspace store cannot close', async () => {
    const player = seat();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [database]);
    const store = player.context.store!;
    vi.spyOn(store, 'close').mockImplementationOnce(() => { throw new Error('workspace close failed'); });
    try {
      await player.dispose();
      expect(fs.existsSync(database.source)).toBe(true);
    } finally { store.close(); }
  });

  it('still deletes its database after an agent workspace edit was refused without writing', async () => {
    const player = seat();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [database]);
    expect(() => player.context.store!.commit({
      kind: 'notes', turn: 2, author: 'agent', changes: [{ path: 'game/../escape.md', type: 'file', content: 'x' }],
    })).toThrow('Invalid workspace store path');
    await player.dispose();
    expect(remaining(database.source)).toEqual([]);
  });

  it('keeps the source after SQLite refused a workspace write', async () => {
    const player = seat();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [database]);
    const other = new Database(database.source);
    other.exec(`CREATE TRIGGER refuse_commit BEFORE INSERT ON ws_commits BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    other.close();
    expect(() => commit(player, 'late')).toThrow('refused');
    await player.dispose();
    expect(fs.existsSync(database.source)).toBe(true);
  });

  it('keeps its database while the web viewer has it open', async () => {
    const player = seat();
    const database = await archiveSeat();
    player.setArchivePermission('attempt-1', [database]);
    const reader = sqliteExporter.openDatabaseFile(path.relative(root, database.source))!;
    await reader.selectFrom('ws_refs' as never).selectAll().execute();
    await player.dispose();
    const kept = remaining(database.source);
    await reader.destroy();
    // The open reader also keeps the sidecars in use.
    expect(kept).toContain('');
  });
});

describe('StrategistSession archive permissions', () => {
  /** A stand-in seat whose close the test controls. */
  function fakeSeat(playerID: number) {
    const closed = deferred();
    return {
      playerID,
      closed,
      abort: vi.fn(),
      setStrategistMark: vi.fn(async () => {}),
      setReportTimeline: vi.fn(),
      setArchivePermission: vi.fn(),
      revokeArchivePermission: vi.fn(),
      whenClosed: () => closed.promise,
      getContextId: () => `${gameID}-player-${playerID}`,
    };
  }

  /** An interactive session bound to the test game with the given seats. */
  function session(seats: ReturnType<typeof fakeSeat>[]) {
    const config = { name: 'test', type: 'strategist', production: 'none', autoPlay: false, gameMode: 'start', llmPlayers: {} } as any;
    const manager = { attachGameID: vi.fn(async () => {}), releaseCell: vi.fn(async () => {}) } as any;
    const s = new StrategistSession(config, manager, { seatingMap: {}, rotation: 0, seedIndex: 0 } as any);
    (s as any).state = 'running';
    (s as any).gameID = gameID;
    for (const current of seats) (s as any).activePlayers.set(current.playerID, current);
    return s;
  }

  it('hands each seat the archive result of a matching victory and nothing for another game', async () => {
    const seats = [fakeSeat(0), fakeSeat(1)];
    const s = session(seats);
    const archived = [{ source: 'a.db', archive: 'b.db' }];
    await (s as any).handlePlayerVictory({ event: 'PlayerVictory', playerID: 0, turn: 9, data: { gameID, attemptId: 'x', archivedTelemetry: archived } });
    for (const current of seats) expect(current.setArchivePermission).toHaveBeenCalledWith('x', archived);

    await (s as any).handlePlayerVictory({ event: 'PlayerVictory', playerID: 0, turn: 9, data: { gameID: 'other', attemptId: 'y', archivedTelemetry: archived } });
    for (const current of seats) expect(current.revokeArchivePermission).toHaveBeenCalled();
  });

  it('waits for every seat to close before it disconnects from MCP', async () => {
    const seats = [fakeSeat(0), fakeSeat(1)];
    const s = session(seats);
    const shutdown = s.shutdown();
    expect(s.shutdown()).toBe(shutdown);
    await vi.waitFor(() => expect(seats.every(current => current.abort.mock.calls.length === 1)).toBe(true));
    seats[0]!.closed.resolve();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(vi.mocked(mcpClient.disconnect)).not.toHaveBeenCalled();
    seats[1]!.closed.resolve();
    await shutdown;
    expect(vi.mocked(mcpClient.disconnect)).toHaveBeenCalled();
  });

  it('joins an autoplay victory shutdown with real seat cleanup held in backup', async () => {
    const player = seat();
    const database = await archiveSeat();
    const s = session([]);
    (s as any).activePlayers.set(0, player);
    (s as any).config.autoPlay = true;
    const closeGame = vi.spyOn(s as any, 'requestVoluntaryGameShutdown').mockResolvedValue(undefined);
    const gate = deferred();
    const entered = deferred();
    const backup = Database.prototype.backup;
    vi.spyOn(Database.prototype, 'backup').mockImplementation(async function (this: Database.Database, dest, options) {
      if (this.name === database.source) { entered.resolve(); await gate.promise; }
      return backup.call(this, dest, options);
    });
    const ready = deferred();
    const loop = player.execute(() => ready.resolve());
    await ready.promise;
    const victory = (s as any).handlePlayerVictory({ event: 'PlayerVictory', playerID: 0, turn: 9,
      data: { gameID, attemptId: 'attempt-1', archivedTelemetry: [database] } });
    await entered.promise;
    const shutdown = s.shutdown();
    expect(closeGame).not.toHaveBeenCalled();
    expect(vi.mocked(mcpClient.disconnect)).not.toHaveBeenCalled();
    expect(fs.existsSync(database.source)).toBe(true);
    gate.resolve();
    await Promise.all([victory, shutdown, loop]);
    expect(remaining(database.source)).toEqual([]);
    expect(closeGame).toHaveBeenCalledOnce();
  });

  it('joins a switch that is waiting on the previous seats when shutdown arrives', async () => {
    const previous = fakeSeat(0);
    const s = session([previous]);
    (s as any).lastGameID = gameID;
    const switching = (s as any).handleGameSwitched({ event: 'GameSwitched', gameID: 'next-game', turn: 1 });
    await vi.waitFor(() => expect(previous.abort).toHaveBeenCalled());
    const shutdown = s.shutdown();
    expect(vi.mocked(mcpClient.disconnect)).not.toHaveBeenCalled();
    previous.closed.resolve();
    await Promise.all([switching, shutdown]);
    expect(vi.mocked(mcpClient.disconnect)).toHaveBeenCalledOnce();
    expect((s as any).activePlayers.size).toBe(0);
  });

  it('waits for a prepared seat to be disposed when shutdown arrives during registration', async () => {
    const s = session([]);
    (s as any).config.llmPlayers = { '0': { strategist, llms: {}, files: 'write' } };
    const entered = deferred();
    const release = deferred();
    vi.spyOn(VoxContext.prototype, 'registerTools').mockImplementation(async () => {
      entered.resolve();
      await release.promise;
    });
    const switching = (s as any).handleGameSwitched({ event: 'GameSwitched', gameID, turn: 1 });
    await entered.promise;
    expect(fs.existsSync(files().source)).toBe(true);
    const shutdown = s.shutdown();
    expect(vi.mocked(mcpClient.disconnect)).not.toHaveBeenCalled();
    release.resolve();
    await Promise.all([switching, shutdown]);
    expect(vi.mocked(mcpClient.disconnect)).toHaveBeenCalledOnce();
    expect(remaining(files().source)).toEqual(['']);
  });
});
