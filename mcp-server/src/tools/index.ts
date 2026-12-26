import createLuaExecutorTool from "./general/lua-executor.js";
import createCallLuaFunctionTool from "./general/call-lua-function.js";
import createGetTechnologyTool from "./databases/get-technology.js";
import createGetPolicyTool from "./databases/get-policy.js";
import createGetBuildingTool from "./databases/get-building.js";
import createGetProjectTool from "./databases/get-project.js";
import createGetCivilizationTool from "./databases/get-civilization.js";
import createGetUnitTool from "./databases/get-unit.js";
import createGetEconomicStrategyTool from "./databases/get-economic-strategy.js";
import createGetMilitaryStrategyTool from "./databases/get-military-strategy.js";
import createGetEventsTool from "./knowledge/get-events.js";
import createGetPlayersTool from "./knowledge/get-players.js";
import createGetNewspaperEvidenceTool from "./knowledge/get-newspaper-evidence.js";
import {
    createSaveNewspaperCheckTool, createGetNewspaperCheckpointTool, createListNewspaperIssuesTool, createGetNewspaperIssueTool,
} from "./knowledge/newspaper-publication.js";
import createGetOpinionsTool from "./knowledge/get-opinions.js";
import createGetCitiesTool from "./knowledge/get-cities.js";
import createGetGameSettingsTool from "./knowledge/get-game-settings.js";
import createGetMetadataTool from "./knowledge/get-metadata.js";
import createSetStrategyTool from "./actions/set-strategy.js";
import createSetPersonaTool from "./actions/set-persona.js";
import createSetRelationshipTool from "./actions/set-relationship.js";
import createSetFlavorsTool from "./actions/set-flavors.js";
import createGetFlavorsTool from "./databases/get-flavors.js";
import createUnsetFlavorsTool from "./actions/unset-flavors.js";
import createPauseGameTool from "./actions/pause-game.js";
import createResumeGameTool from "./actions/resume-game.js";
import createSetStrategistTool from "./actions/set-strategist.js";
import createSetProductionModeTool from "./actions/set-production-mode.js";
import createSummarizeUnitsTool from "./knowledge/summarize-units.js";
import createSetMetadataTool from "./actions/set-metadata.js";
import createKeepStatusQuoTool from "./actions/keep-status-quo.js";
import createGetOptionsTool from "./knowledge/get-options.js";
import createGetReportContextTool from "./knowledge/get-report-context.js";
import createGetDecisionReportsTool from "./knowledge/get-decision-reports.js";
import createSetResearchTool from "./actions/set-research.js";
import createSetPolicyTool from "./actions/set-policy.js";
import createRelayMessageTool from "./actions/relay-message.js";
import createPresentDecisionTool from "./actions/present-decision.js";
import createGetVictoryProgressTool from "./knowledge/get-victory-progress.js";
import createGetMilitaryReportTool from "./knowledge/get-military-report.js";
import createSearchDatabaseTool from "./general/search-database.js";
import createGetDiplomaticEventsTool from "./knowledge/get-diplomatic-events.js";
import createAppendMessageTool from "./actions/append-message.js";
import createEnactAgentDealTool from "./actions/enact-agent-deal.js";
import createRejectAgentDealTool from "./actions/reject-agent-deal.js";
import createPostNotificationTool from "./actions/post-notification.js";
import createReadTranscriptTool from "./knowledge/read-transcript.js";
import createInspectDealTool from "./knowledge/inspect-deal.js";
import createGetMapAreaTool from "./direct/get-map-area.js";
import createMeasureDistanceTool from "./direct/measure-distance.js";
import createGetFrontTool from "./direct/get-front.js";
import createCompareStrengthTool from "./direct/compare-strength.js";
import type { MCPServer } from "../server.js";

// Tool factory configuration - one line per tool
const toolFactories = {
    luaExecutor: createLuaExecutorTool,
    callLuaFunction: createCallLuaFunctionTool,
    getGameSettings: createGetGameSettingsTool,
    getMetadata: createGetMetadataTool,
    setMetadata: createSetMetadataTool,
    searchDatabase: createSearchDatabaseTool,
    getTechnology: createGetTechnologyTool,
    getPolicy: createGetPolicyTool,
    getBuilding: createGetBuildingTool,
    getProject: createGetProjectTool,
    getCivilization: createGetCivilizationTool,
    getUnit: createGetUnitTool,
    getEconomicStrategy: createGetEconomicStrategyTool,
    getMilitaryStrategy: createGetMilitaryStrategyTool,
    getVictoryProgress: createGetVictoryProgressTool,
    getMilitaryReport: createGetMilitaryReportTool,
    getEvents: createGetEventsTool,
    getDiplomaticEvents: createGetDiplomaticEventsTool,
    readTranscript: createReadTranscriptTool,
    inspectDeal: createInspectDealTool,
    getPlayers: createGetPlayersTool,
    getNewspaperEvidence: createGetNewspaperEvidenceTool,
    saveNewspaperCheck: createSaveNewspaperCheckTool,
    getNewspaperCheckpoint: createGetNewspaperCheckpointTool,
    listNewspaperIssues: createListNewspaperIssuesTool,
    getNewspaperIssue: createGetNewspaperIssueTool,
    getOpinions: createGetOpinionsTool,
    getCities: createGetCitiesTool,
    summarizeUnits: createSummarizeUnitsTool,
    getOptions: createGetOptionsTool,
    getReportContext: createGetReportContextTool,
    getDecisionReports: createGetDecisionReportsTool,
    setStrategy: createSetStrategyTool,
    setPersona: createSetPersonaTool,
    setRelationship: createSetRelationshipTool,
    setFlavors: createSetFlavorsTool,
    getFlavors: createGetFlavorsTool,
    unsetFlavors: createUnsetFlavorsTool,
    setResearch: createSetResearchTool,
    setPolicy: createSetPolicyTool,
    keepStatusQuo: createKeepStatusQuoTool,
    relayMessage: createRelayMessageTool,
    appendMessage: createAppendMessageTool,
    enactAgentDeal: createEnactAgentDealTool,
    rejectAgentDeal: createRejectAgentDealTool,
    postNotification: createPostNotificationTool,
    presentDecision: createPresentDecisionTool,
    pauseGame: createPauseGameTool,
    resumeGame: createResumeGameTool,
    setStrategist: createSetStrategistTool,
    setProductionMode: createSetProductionModeTool,
    getMapArea: createGetMapAreaTool,
    measureDistance: createMeasureDistanceTool,
    getFront: createGetFrontTool,
    compareStrength: createCompareStrengthTool,
} as const;
 
// Type for the tools object (inferred from factories)
type Tools = { [K in keyof typeof toolFactories]: ReturnType<typeof toolFactories[K]> };

// Cache for tool instances
let toolsCache: Tools | null = null;

/**
 * Function to get all available tool instances as an object
 * Creates and caches instances on first call, returns cached instances on subsequent calls
 * @returns Object containing cached tool instances with preserved type information
 */
export const getTools = (): Tools => {
    if (!toolsCache) {
        toolsCache = Object.fromEntries(
            Object.entries(toolFactories).map(([key, factory]) => [key, factory()])
        ) as Tools;
    }
    return toolsCache;
};

/**
 * Function to get a specific tool instance by name
 * Creates and caches instances on first call, returns cached instance on subsequent calls
 * @param name The name of the tool to retrieve
 * @returns The tool instance, or undefined if the tool doesn't exist
 */
export const getTool = <K extends keyof typeof toolFactories>(
    name: K
): ReturnType<typeof toolFactories[K]> | undefined => {
    const tools = getTools();
    return tools[name];
};

/**
 * Register every tool in the catalog with the given server.
 *
 * Tool registration lives here (driven by the transport bootstrap) rather than inside
 * MCPServer.initialize() so that server.ts never imports the concrete tool graph. The
 * tools import server.js, so a static import the other way would close the cycle and make
 * module-evaluation order fragile. The `MCPServer` import above is type-only (erased at
 * runtime), so this module adds no runtime dependency on server.ts.
 */
export const registerDefaultTools = (server: MCPServer): void => {
    const tools = getTools();
    Object.values(tools).forEach(tool => server.registerTool(tool));
};

export { readArchivedDecisionReports } from "./knowledge/get-decision-reports.js";
