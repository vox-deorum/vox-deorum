/** Shared setup for the stock foreign desk tests, which run many full checks against one catalogue. */
import { expect } from 'vitest';
import type { NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { context, event } from '../../../../helpers/newspaper-diplomacy.js';
import { cityRow, playerIdentitiesFrom, runStockCheck } from '../../../../helpers/newspaper-editorial.js';

/** The stock catalogue these tests copy or pass to publish. publish adds the fixture briefs itself. */
export const config = await stockEditorialConfig();
const playerIdentities = playerIdentitiesFrom(context);

/** Supply a public city observation on the Y 0 row, with its recorded wonders. */
export function city(id: number, turn: number, owner: number, name: string, x: number, wonders: string[] = []): NewspaperSnapshot {
  return cityRow(id, turn, x, owner, name, { Y: 0, Wonders: wonders });
}

export const home = city(10, 8, 0, 'Paris', 0);

/** Run an ordinary publication check with the stock catalogue, or a copy of it, and dated contact evidence. */
export async function publish(input: NewspaperEvidence, cities: NewspaperSnapshot[] = [], earlierCities: NewspaperSnapshot[] = [],
  earlierPlayers: NewspaperSnapshot[] = [], teamOverrides: Record<number, number> = {},
  catalogue: EditorialConfig = config) {
  const current = new Map(input.diplomacy?.history.filter(row => row.source.turn === input.request.cutoffTurn)
    .map(row => [row.subjectID, row.source]));
  const projected: NewspaperEvidence = {
    ...input, cities, players: input.players.map(row => ({ ...row, source: current.get(row.subjectID) ?? row.source })),
    history: {
      fromTurn: -1, baseline: { players: [], cities: [] },
      snapshots: {
        cities: [...earlierCities, ...cities],
        players: [
          ...input.players.map(row => ({ ...row, source: { ...row.source, turn: 0, createdAt: 0 } })),
          ...(input.diplomacy?.history.filter(row => row.source.turn < input.request.cutoffTurn)
            .map(row => ({ subjectID: row.subjectID, source: row.source, values: {} })) ?? []),
          ...earlierPlayers,
        ],
      },
      events: input.events, gaps: [],
    },
  };
  const playerTeamIds = { ...context.playerTeamIds, ...teamOverrides };
  const identities = Object.fromEntries(Object.entries(playerIdentities).map(([id, identity]) =>
    [id, { ...identity, teamId: playerTeamIds[id] }]));
  return runStockCheck(projected, catalogue, {
    playerIdentities: identities, accessScores: catalogue.constants.access, context: { ...context, playerTeamIds },
  });
}

export type Published = Awaited<ReturnType<typeof publish>>;

/** Read the rating and template values for a subject that qualified for coverage. */
export function ruleStory({ audit }: Published, rule: string, subject: string) {
  const match = audit(rule).subjects.find(entry => entry.subject === subject);
  expect(match?.outcome).toBe('fired');
  const values = Object.fromEntries(match!.expressions.filter(({ field }) => field.startsWith('values.'))
    .map(({ field, value }) => [field.slice('values.'.length), value]));
  return { ...match!, values };
}

/** Read the rule result for a completed deal. */
export function dealStory(published: Published, rule: string, id = 1) {
  return ruleStory(published, rule, `event/${id}`);
}

/** Check which rules covered the same deal event. */
export function dealRules({ result }: Published, id = 1) {
  return result.decision.triggerAudit.filter(entry => entry.subjects.some(subject =>
    subject.subject === `event/${id}` && subject.outcome === 'fired'))
    .map(entry => entry.rule);
}

export type Term = readonly [type: string, label: string, data1?: number, data2?: number];

/** Record the same directional terms and printable labels supplied by DealMade. */
export function deal(id: number, from: number, to: number, fromTerms: Term[], toTerms: Term[], turn = 9) {
  return event('DealMade', id, turn, from, to, {
    FromPlayerID: from, ToPlayerID: to,
    FromGives: fromTerms.length ? fromTerms.map(([, label]) => label) : {},
    ToGives: toTerms.length ? toTerms.map(([, label]) => label) : {},
    TradedItems: [[from, fromTerms] as const, [to, toTerms] as const].flatMap(([giver, terms]) =>
      terms.map(([ItemType, , Data1, Data2]) => ({ FromPlayerID: giver, ItemType, Data1, Data2 }))),
  });
}

export const gold: Term = ['Gold', '10 Gold'];
export const silk: Term = ['Resources', '1 Silk'];
export const embassy: Term = ['AllowEmbassy', 'Embassy'];
export const borders: Term = ['OpenBorders', 'Open Borders'];
export const map: Term = ['Maps', 'World Map'];
export const technology: Term = ['Techs', 'Technology: Printing Press'];
export const pact: Term = ['DefensivePact', 'Defensive Pact'];
export const friendship: Term = ['DeclarationOfFriendship', 'Declaration of Friendship'];
export const gpt: Term = ['GoldPerTurn', '5 Gold per Turn'];
export const lumpSum: Term = ['Gold', '100 Gold'];
export const vassalage: Term = ['Vassalage', 'Vassalage'];
export const cityTransfer: Term = ['Cities', 'City of Salvador', 6, 0];
export const treaty: Term = ['PeaceTreaty', 'Peace Treaty'];
