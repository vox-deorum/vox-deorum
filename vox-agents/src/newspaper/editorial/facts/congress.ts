/** Build the shared World Congress agenda into readable game facts. */
import type {
  NewspaperCongressProposal,
  NewspaperCongressResolution,
  NewspaperEvent,
  NewspaperEvidence,
  NewspaperSourceReference,
} from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { uniqueSources } from '../shared/sources.js';
import { recordedId } from './event-city.js';
import { fact, rowSources, type FactBuildContext, type FactField, type FactObject } from './model.js';

const cityStateTypes = new Set(['Open Door', 'Sphere of Influence']);
const targetedTypes = new Set(['Sanction', 'Ban Luxury', 'World Religion', 'World Ideology', ...cityStateTypes]);
const targetedTitle = /^((?:.+? )?Sphere of Influence|Open Door|Sanction|Ban Luxury|World Religion|World Ideology)(?:\s*:\s*(.+)|\s+\((.+)\))$/;

/** Strip game formatting from names, leaving punctuation in the terms of the measure. */
function congressLabel(text: string): string {
  return text.replace(/\[(?:ICON_\w+|COLOR_\w+|ENDCOLOR)\]/g, '')
    .replace(/\[NEWLINE\]|\s+/g, ' ').replace(/ +/g, ' ').trim();
}

/** Read the choice and base resolution from a recorded agenda title. */
function titleFields(recorded: string): { name: string; resolutionType: string; choice?: string } {
  const name = congressLabel(recorded);
  const match = targetedTitle.exec(name);
  if (!match) return { name, resolutionType: name };
  const [, title, colon, parenthetical] = match;
  const resolutionType = title.endsWith('Sphere of Influence') ? 'Sphere of Influence' : title;
  const choice = (colon ?? parenthetical).trim();
  return { name, resolutionType, choice };
}

/** Use the projected name or check dated contact for an older player ID. */
function playerChoice(event: NewspaperEvent, context: FactBuildContext, cityState: boolean) {
  const { Decision } = event.values;
  if (typeof Decision === 'string' && Decision) {
    const major = Object.values(context.metadata.playerIdentities ?? {}).find(identity => identity.name === Decision)?.major;
    if (major !== undefined && major === cityState) return undefined;
    return { name: Decision, sources: rowSources(event) };
  }
  const id = recordedId(Decision);
  if (id === undefined) return undefined;
  const identity = context.metadata.playerIdentities?.[id];
  if (!identity?.name || (cityState ? identity.major !== false : identity.major === false)) return undefined;
  let observed = context.playerAt(id, event.source.turn);
  if (observed?.source.turn === event.source.turn && observed.source.createdAt >= event.source.createdAt)
    observed = context.playerAt(id, event.source.turn - 1);
  return observed ? { name: identity.name, sources: [...rowSources(event), ...rowSources(observed)] } : undefined;
}

/** Find the latest agenda recorded before the vote and check that it belongs to the session. */
function voteAgenda(event: NewspaperEvent, evidence: NewspaperEvidence) {
  const congress = evidence.congress;
  if (!congress) return undefined;
  const { turn, createdAt } = event.source;
  const latest = [congress.baseline, ...congress.observations, ...(congress.voteAgendas ?? [])]
    .filter(row => row !== undefined)
    .filter(row => row.source.turn < turn || (row.source.turn === turn && row.source.createdAt < createdAt))
    .sort((a, b) => b.source.turn - a.source.turn || b.source.id - a.source.id)[0];
  if (!latest?.available) return undefined;
  // The recorder dates some results on the turn immediately after voting was observed.
  return (latest.votingNow ? latest.source.turn >= turn - 1 : latest.expectedSessionTurn === turn)
    ? latest : undefined;
}

/** Check whether two result rows could correspond to the same agenda entry. */
function hasCompetingResult(event: NewspaperEvent, isEnact: boolean, context: FactBuildContext): boolean {
  const { ResolutionType, ProposerPlayerID, Decision } = event.values;
  const proposer = recordedId(ProposerPlayerID);
  return context.events.some(other => {
    const values = other.values;
    const otherProposer = recordedId(values.ProposerPlayerID);
    return other.type === 'ResolutionResult' && other.source.id !== event.source.id &&
      other.source.turn === event.source.turn && values.ResolutionType === ResolutionType &&
      (values.IsEnact === isEnact || values.IsEnact === Number(isEnact)) &&
      (proposer === undefined || otherProposer === undefined || otherProposer === proposer) &&
      values.Decision !== Decision;
  });
}

/** Resolve vote choices from dated player evidence or an unambiguous public agenda entry. */
export function resolutionResultFacts(
  event: NewspaperEvent, context: FactBuildContext, isEnact: unknown, passed: unknown,
): FactObject {
  const type = event.values.ResolutionType;
  const sources = rowSources(event);
  if (isEnact === true && passed === true && event.values.DiplomaticVictory === true) {
    const name = event.values.VictoryWinnerName;
    const dated = typeof name === 'string' && name ? undefined : playerChoice(event, context, false);
    return {
      diplomaticVictory: fact(true, sources),
      ...(typeof name === 'string' && name ? { decisionName: fact(name, sources) }
        : dated ? { decisionName: fact(dated.name, dated.sources) } : {})
    };
  }
  if (typeof type !== 'string' || typeof isEnact !== 'boolean') return {};
  if (type === 'Choose Host') {
    const winner = isEnact && passed === true ? playerChoice(event, context, false) : undefined;
    return winner ? { decisionName: fact(winner.name, winner.sources) } : {};
  }
  if (!targetedTypes.has(type)) return {};

  const cityState = cityStateTypes.has(type);
  const player = cityState || type === 'Sanction' ? playerChoice(event, context, cityState) : undefined;
  // Keep anonymous player choices unnamed even when the agenda lists a target.
  if (!player && recordedId(event.values.Decision) === undefined) return {};
  const agenda = voteAgenda(event, context.evidence);
  const proposer = event.values.ProposerName;
  const matching = agenda?.proposals?.filter(proposal => proposal.isEnact === isEnact &&
    (!proposer || !proposal.proposer || proposer === proposal.proposer))
    .map(proposal => titleFields(proposal.name))
    .filter(title => title.resolutionType === type && (!player || title.choice === player.name)) ?? [];
  let fromAgenda = agenda && matching.length === 1 && matching[0].choice &&
    (player || !hasCompetingResult(event, isEnact, context)) ? { ...matching[0], source: agenda.source } : undefined;
  // A repeal sponsor may be challenging a different civilization's sphere.
  if (agenda && !fromAgenda && type === 'Sphere of Influence' && !isEnact && player) {
    const active = agenda.activeResolutions?.map(resolution => titleFields(resolution.name))
      .filter(title => title.resolutionType === type && title.choice === player.name) ?? [];
    if (active.length === 1) fromAgenda = { ...active[0], source: agenda.source };
  }
  const choice = player?.name ?? fromAgenda?.choice;
  if (!choice) return {};

  const choiceSources = player?.sources ?? (fromAgenda ? [...sources, fromAgenda.source] : sources);
  const sphere = type === 'Sphere of Influence' && fromAgenda;
  return {
    decisionName: fact(choice, choiceSources),
    measure: fact(sphere ? sphere.name : `${type}: ${choice}`,
      sphere && player ? [...choiceSources, sphere.source] : choiceSources)
  };
}

/** Compare proposals by the direction they would move the resolution and their recorded name. */
function proposalKey(proposal: NewspaperCongressProposal): string {
  return `${proposal.isEnact ? 'enact' : 'repeal'}/${congressLabel(proposal.name)}`;
}

/** Expose the display label and its separate measure and choice for rule comparisons. */
function agendaTitleFields(name: string, sources: readonly NewspaperSourceReference[]): Record<string, FactField> {
  const title = titleFields(name);
  return {
    name: fact(title.name, sources),
    resolutionType: fact(title.resolutionType, sources),
    ...(title.choice ? { choice: fact(title.choice, sources) } : {})
  };
}

/** Expose one proposal with the observation rows that support it. */
function proposalFields(
  proposal: NewspaperCongressProposal,
  sources: readonly NewspaperSourceReference[],
  observedTurn?: number
): FactObject {
  const fields: Record<string, FactField> = {
    ...agendaTitleFields(proposal.name, sources),
    isEnact: fact(proposal.isEnact, sources),
  };
  if (proposal.proposer !== undefined) fields.proposer = fact(proposal.proposer, sources);
  if (proposal.description !== undefined) fields.description = fact(proposal.description, sources);
  if (observedTurn !== undefined) fields.observedTurn = fact(observedTurn, sources);
  return fields;
}

/** Expose one active resolution with its recorded terms. */
function resolutionFields(resolution: NewspaperCongressResolution, sources: readonly NewspaperSourceReference[]): FactObject {
  const fields = agendaTitleFields(resolution.name, sources);
  if (resolution.description !== undefined) fields.description = fact(resolution.description, sources);
  if (resolution.enactedTurn !== undefined) fields.enactedTurn = fact(resolution.enactedTurn, sources);
  return fields;
}

/** Build game.congress from the newest known observation and the proposals first seen in this window. */
export function buildCongressFact(evidence: NewspaperEvidence, cutoffTurn: number): FactField | undefined {
  const congress = evidence.congress;
  if (!congress) return undefined;
  const previous = evidence.request.previousCheckTurn;
  const observations = [...congress.observations]
    .filter(observation => observation.source.turn > previous && observation.source.turn <= cutoffTurn)
    .sort((a, b) => a.source.turn - b.source.turn || a.source.id - b.source.id);
  const baseline = congress.baseline && congress.baseline.source.turn <= previous ? congress.baseline : undefined;
  const latest = observations.at(-1) ?? baseline;
  if (!latest) return undefined;

  const newProposals: FactObject[] = [];
  const newSources: NewspaperSourceReference[] = [];
  // Report each new entry once per window, even if it drops off and returns.
  const seen = new Set<string>();
  let priorAgenda = new Set((baseline?.proposals ?? []).map(proposalKey));
  let priorSource = baseline?.proposals ? baseline.source : undefined;
  for (const observation of observations) {
    const proposals = observation.available ? observation.proposals : [];
    if (!proposals) continue;
    const sources = priorSource ? [priorSource, observation.source] : [observation.source];
    for (const proposal of proposals) {
      const key = proposalKey(proposal);
      if (priorAgenda.has(key) || seen.has(key)) continue;
      seen.add(key);
      newProposals.push(proposalFields(proposal, sources, observation.source.turn));
      newSources.push(...sources);
    }
    priorAgenda = new Set(proposals.map(proposalKey));
    priorSource = observation.source;
  }

  const latestSources = [latest.source];
  const fields: Record<string, FactField> = {
    available: fact(latest.available, latestSources),
    observedTurn: fact(latest.source.turn, latestSources),
    // An older observation cannot describe what the league is doing at the cutoff.
    votingNow: fact(latest.available && latest.source.turn === cutoffTurn && latest.votingNow, latestSources),
  };
  if (latest.league !== undefined) fields.league = fact(latest.league, latestSources);
  if (latest.available && latest.expectedSessionTurn !== undefined && latest.expectedSessionTurn >= cutoffTurn)
    fields.expectedSessionTurn = fact(latest.expectedSessionTurn, latestSources);
  if (latest.available && latest.diplomaticVictoryVotesNeeded !== undefined)
    fields.diplomaticVictoryVotesNeeded = fact(latest.diplomaticVictoryVotesNeeded, latestSources);
  const proposals = latest.available ? latest.proposals : [];
  const activeResolutions = latest.available ? latest.activeResolutions : [];
  if (proposals) fields.proposals = fact(proposals.map(proposal => proposalFields(proposal, latestSources)), latestSources);
  if (activeResolutions) fields.activeResolutions = fact(
    activeResolutions.map(resolution => resolutionFields(resolution, latestSources)), latestSources
  );
  fields.newProposals = fact(newProposals, uniqueSources(newSources.length ? newSources : latestSources));
  return fact(fields, latestSources);
}
