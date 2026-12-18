/**
 * Tool for retrieving static game settings that don't change during gameplay
 */

import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { LuaFunctionTool } from "../abstract/lua-function.js";
import * as z from "zod";
import { bridgeManager, knowledgeManager } from "../../server.js";
import path from "node:path";
import { createLogger } from "../../utils/logger.js";
import { CivilizationSummarySchema } from "../databases/get-civilization.js";
import { getTool } from "../index.js";
import { readPublicKnowledgeBatch } from "../../knowledge/helpers/cached.js";
import { getPlayerInformations } from "../../knowledge/getters/player-information.js";
import type { KnowledgeStore } from "../../knowledge/store.js";

const logger = createLogger("GetGameSettings");

/**
 * Schema for static game metadata
 */
const MetadataSchema = z.object({
  YouAre: CivilizationSummarySchema.extend({
    PlayerID: z.number(),
    PermanentTeammates: z.array(z.string()).optional()
  }).optional(),
  GameSpeed: z.string(),
  GameSpeedMultiplier: z.number().optional().describe("Game speed training cost multiplier"),
  MapType: z.string(),
  MapSize: z.string(),
  Difficulty: z.string(),
  StartEra: z.string(),
  MaxTurns: z.number(),
  VictoryTypes: z.array(z.string())
});

/**
 * Export type for reuse
 */
export type GameMetadata = z.infer<typeof MetadataSchema>;

/** Recording fields used internally for wrap-aware map distances. */
export const mapGeometryMetadataSchema = z.object({
  mapWidth: z.number().int().positive(),
  mapHeight: z.number().int().positive(),
  mapWrapX: z.boolean(),
  mapWrapY: z.boolean()
});

const mapGeometryRecordings = new WeakMap<KnowledgeStore, Promise<void>>();

/**
 * The setup a game actually started with, as far as the live game shows it: climate and sea level
 * type keys, the number of alive city-states and each major seat's civilization type, including
 * random draws. `turn` says when it was read and `startTurn` is the game's first turn, which a
 * later start era moves past 0. A snapshot read after the first turn (`turn > startTurn`, such as
 * an older save loaded after this was added) cannot tell how many city-states the game started with.
 */
export const observedSetupSchema = z.object({
  turn: z.number().int().nonnegative(),
  startTurn: z.number().int().nonnegative(),
  climate: z.string(),
  seaLevel: z.string(),
  cityStates: z.number().int().nonnegative(),
  // An empty Lua table arrives as an empty object.
  civilizations: z.record(z.string(), z.string())
});

/** The live read: the snapshot plus the game ID the live game carries in its save data. */
const liveSetupSchema = observedSetupSchema.extend({ gameId: z.string() });

/** Metadata recorded for the archive but never returned by player-facing tools. */
export const observedSetupKey = 'observedGameSetup';
export const requestedSettingsKey = 'requestedGameSettings';

const observedSetupRecordings = new WeakMap<KnowledgeStore, Promise<void>>();

/** Record the observed setup once per game store; a failed read is retried by the next request. */
function ensureObservedSetup(store: KnowledgeStore): Promise<void> {
  let recording = observedSetupRecordings.get(store);
  if (!recording) {
    recording = saveObservedSetup(store).then(saved => {
      if (!saved) observedSetupRecordings.delete(store);
    });
    observedSetupRecordings.set(store, recording);
  }
  return recording;
}

/**
 * Read the live setup after the game finished initializing. The first saved snapshot is never replaced.
 * The read carries the live game's ID, so a snapshot is saved only into the store of the game it came
 * from: a tool call keeps its store while a restart closes it, and by then the live game is another one.
 */
async function saveObservedSetup(store: KnowledgeStore): Promise<boolean> {
  try {
    if (await store.getMetadata(observedSetupKey) !== undefined) return true;
    // The client context can open the save data, where Vox Deorum keeps the game ID.
    const response = await bridgeManager.executeLuaScript(`
      if not Game.IsFinalInitialized() then return nil end
      local gameId = ""
      pcall(function()
        for row in Modding.OpenSaveData().Query("SELECT Value FROM Deorum WHERE Key = 'GameID'") do gameId = row.Value end
      end)
      local climate = GameInfo.Climates[Map.GetClimate()]
      local seaLevel = GameInfo.SeaLevels[Map.GetSeaLevel()]
      local civilizations = {}
      local cityStates = 0
      for id = 0, GameDefines.MAX_CIV_PLAYERS - 1 do
        local player = Players[id]
        if player and player:IsMinorCiv() then
          if player:IsAlive() then cityStates = cityStates + 1 end
        elseif player and not player:IsBarbarian() and player:IsEverAlive() then
          local civilization = GameInfo.Civilizations[player:GetCivilizationType()]
          if civilization then civilizations[tostring(id)] = civilization.Type end
        end
      end
      return {
        gameId = gameId, turn = Game.GetGameTurn(), startTurn = Game.GetStartTurn(),
        cityStates = cityStates, civilizations = civilizations,
        climate = climate and climate.Type or "", seaLevel = seaLevel and seaLevel.Type or ""
      }
    `, 'client');
    if (!response.success) return false;
    const live = liveSetupSchema.safeParse(response.result);
    if (!live.success) return false;
    const { gameId, ...setup } = live.data;
    if (gameId !== store.getGameId() || store.isClosing()) return false;
    if (await store.getMetadata(observedSetupKey) !== undefined) return true;
    await store.setMetadata(observedSetupKey, JSON.stringify(setup));
    return true;
  } catch (error) {
    logger.warn('Could not record the observed game setup', { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** Share geometry collection across all settings requests for this store. */
function ensureMapGeometry(store: KnowledgeStore): Promise<void> {
  let recording = mapGeometryRecordings.get(store);
  if (!recording) {
    recording = saveMapGeometry(store).then(saved => {
      if (!saved) mapGeometryRecordings.delete(store);
    });
    mapGeometryRecordings.set(store, recording);
  }
  return recording;
}

/** Collect map geometry without putting it in a registered Lua function's response. */
async function saveMapGeometry(store: KnowledgeStore): Promise<boolean> {
  try {
    const keys = Object.keys(mapGeometryMetadataSchema.shape);
    const saved = await Promise.all(keys.map(key => store.getMetadata(key)));
    if (saved.every(value => value !== undefined)) return true;
    const response = await bridgeManager.executeLuaScript(`
      local width, height = Map.GetGridSize()
      return { mapWidth = width, mapHeight = height, mapWrapX = Map.IsWrapX(), mapWrapY = Map.IsWrapY() }
    `);
    if (!response.success) return false;
    const geometry = mapGeometryMetadataSchema.safeParse(response.result);
    if (!geometry.success || knowledgeManager.getStore() !== store) return false;
    await Promise.all(Object.entries(geometry.data).map(([key, value]) => store.setMetadata(key, String(value))));
    return true;
  } catch (error) {
    logger.warn('Could not record map geometry', { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/**
 * Tool for retrieving static game settings
 */
class GetGameSettingsTool extends LuaFunctionTool<GameMetadata> {
  /**
   * Unique identifier for the tool
   */
  readonly name = "get-game-settings";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Retrieves static game metadata including game speed, map type/size, difficulty, start era, max turns, and enabled victory types";

  /**
   * Input schema for the tool (no input required)
   */
  readonly inputSchema = z.object({
    PlayerID: z.number().optional().describe("Optional player ID to get player-specific information")
  });

  /**
   * Schema for the result data
   */
  protected readonly resultSchema = MetadataSchema;

  /**
   * Lua function arguments
   */
  protected get arguments() { return ["playerID"]; }

  /**
   * Path to the Lua script file relative to the lua/ directory
   */
  protected readonly scriptFile = "get-game-settings.lua";

  /**
   * Optional annotations for the tool
   */
  readonly annotations: ToolAnnotations = {
    readOnlyHint: true,
    destructiveHint: false
  };

  /**
   * Execute the tool to retrieve metadata and save to knowledge store
   */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<z.infer<typeof this.outputSchema>> {
    const result = await this.call(args.PlayerID ?? -1);
    if (!result.Success) return result;
    if (!result.Result) {
      return { Success: false, Error: { Code: 'SETTINGS_UNAVAILABLE', Message: 'Game settings are unavailable' } };
    }
    const metadata = result.Result;
    if (args.PlayerID !== undefined && args.PlayerID >= 0 && (
      !metadata.YouAre || metadata.YouAre.PlayerID !== args.PlayerID ||
      typeof metadata.YouAre.Name !== 'string' || typeof metadata.YouAre.Leader !== 'string'
    )) {
      return { Success: false, Error: { Code: 'IDENTITY_UNAVAILABLE', Message: 'Player identity is unavailable' } };
    }
    const store = knowledgeManager.getStore();

    // Strip MapType to just filename without extension/path using Node.js path module
    metadata.MapType = path.win32.basename(metadata.MapType, path.win32.extname(metadata.MapType));

    // Don't save YouAre to knowledge store - it's transient per-request data
    await Promise.all([
      store.setMetadata('gameSpeed', metadata.GameSpeed),
      store.setMetadata('mapType', metadata.MapType),
      store.setMetadata('mapSize', metadata.MapSize),
      store.setMetadata('difficulty', metadata.Difficulty),
      store.setMetadata('startEra', metadata.StartEra),
      store.setMetadata('maxTurns', metadata.MaxTurns.toString()),
      store.setMetadata('victoryTypes', metadata.VictoryTypes.join(', ')),
      ensureMapGeometry(store),
      ensureObservedSetup(store)
    ]);

    if (metadata.YouAre) {
      const identity = metadata.YouAre;
      try {
        const civilization = (await getTool("getCivilization")?.getSummaries())?.find(current => current.Type === identity.Type);
        if (civilization?.Uniques) identity.Uniques = [...civilization.Uniques];
      } catch (error) {
        logger.warn('Could not enrich player identity with civilization uniques', { error: error instanceof Error ? error.message : error });
      }
      delete identity.Type;
      try {
        // Teammates are optional; an empty cache can recover after startup collection failed.
        const summaries = await readPublicKnowledgeBatch("PlayerInformations", getPlayerInformations);
        const summary = summaries.find(summary => summary.Key === args.PlayerID);
        if (summary) {
          const teammates = summaries
            .filter(other => other.Key !== summary.Key && other.TeamID === summary.TeamID && other.IsMajor === 1)
            .map(other => `Player ${other.Key}: ${other.Civilization} (${other.Leader})`);
          if (teammates.length > 0) identity.PermanentTeammates = teammates;
        }
      } catch (error) {
        logger.warn('Could not read permanent teammates', { error: error instanceof Error ? error.message : error });
      }
    }

    return { ...result, Result: this.resultSchema.parse(metadata) };
  }
}

/**
 * Creates a new instance of the get game settings tool
 */
export default function createGetGameSettingsTool() {
  return new GetGameSettingsTool();
}
