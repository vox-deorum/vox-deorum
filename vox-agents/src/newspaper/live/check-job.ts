import { newspaperEvidenceSchema } from '../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { IssueDocument } from '../contracts/issue.js';
import type { PublicationState } from '../contracts/publication.js';
import { runEditorialCheck } from '../editorial/check.js';
import { resolveEditorialSpan } from '../editorial/config/constants.js';
import type { EditorialConfig } from '../editorial/config/schema.js';
import { buildNewspaperFacts } from '../editorial/facts/index.js';
import { ruleHistoryTurns } from '../editorial/rules/evaluate.js';
import type { LiveGameSettings, LivePlayer } from './contracts.js';

const timelineId = 'live';

export interface LiveCheckJob {
  gameId: string;
  playerId: number;
  receiver: LivePlayer;
  state: PublicationState;
  cutoffTurn: number;
  players: Map<number, LivePlayer>;
  settings: LiveGameSettings;
  speedMultiplier: number;
  evidence: unknown;
}

export interface LiveCheckOutcome {
  state: PublicationState;
  issue?: IssueDocument;
}

/** Use the same turn spans for fetching evidence and building live facts. */
export function liveSpans(config: EditorialConfig, speedMultiplier: number) {
  return {
    longTurns: resolveEditorialSpan('long', config.constants, speedMultiplier),
    historyTurns: ruleHistoryTurns(config.triggers, config.constants, speedMultiplier),
  };
}

/** Use identities from the public roster only to label subjects established by dated evidence. */
function observedIdentities(players: ReadonlyMap<number, LivePlayer>, visible: ReadonlySet<number>) {
  return [...players].filter(([playerId]) => visible.has(playerId));
}

/** Build replay-style facts from permitted evidence and return only the data needed to save the check. */
export async function runLiveCheck(job: LiveCheckJob, config: EditorialConfig): Promise<LiveCheckOutcome> {
  const { gameId, playerId, receiver, state, cutoffTurn, players, speedMultiplier, settings } = job;
  const { longTurns } = liveSpans(config, speedMultiplier);
  const evidence = newspaperEvidenceSchema.parse(job.evidence);
  const currentPlayers = new Set(evidence.players.map(row => row.subjectID));
  currentPlayers.add(playerId);
  const datedPlayers = new Set(currentPlayers);
  for (const row of [...(evidence.history?.baseline.players ?? []), ...(evidence.history?.snapshots.players ?? [])]) {
    datedPlayers.add(row.subjectID);
  }
  const facts = buildNewspaperFacts(evidence, {
    playerIdentities: Object.fromEntries(observedIdentities(players, datedPlayers).map(([id, player]) => [id, {
      name: player.Civilization, leader: player.Leader, teamId: player.TeamID ?? id, major: player.IsMajor,
    }])),
    gameSpeed: settings.GameSpeed, speedMultiplier,
    mapSize: settings.MapSize, startEra: settings.StartEra, maxTurns: settings.MaxTurns,
    mapWidth: settings.mapWidth, mapHeight: settings.mapHeight, mapWrapX: settings.mapWrapX, mapWrapY: settings.mapWrapY,
  }, { longTurns, ideologies: config.constants.types.ideologies, accessScores: config.constants.access });
  const visible = observedIdentities(players, currentPlayers);
  const result = await runEditorialCheck({
    campaignId: gameId, timelineId,
    receiver: { playerId, label: receiver.Civilization, civilizationId: receiver.Civilization },
    evidence, facts, speedMultiplier, state, config,
    context: {
      receiverTeamId: receiver.TeamID ?? playerId, receiverOwnerName: receiver.Civilization,
      playerNames: Object.fromEntries(visible.map(([id, player]) => [id, player.Civilization])),
      playerTeamIds: Object.fromEntries(visible.map(([id, player]) => [id, player.TeamID ?? id])),
      majorPlayerIds: visible.filter(([, player]) => player.IsMajor).map(([id]) => id),
      standardTurnsPerGameTurn: 1 / speedMultiplier,
    },
  });
  if (result.state.lastCheckTurn !== cutoffTurn || result.decision.cutoffTurn !== cutoffTurn) {
    throw new Error('The editorial check and live cutoff disagree.');
  }
  return result.status === 'published' ? { state: result.state, issue: result.issue } : { state: result.state };
}
