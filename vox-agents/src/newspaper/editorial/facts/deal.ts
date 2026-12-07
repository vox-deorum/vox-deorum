import type { NewspaperEvent } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { isRecord } from '../../../utils/guards.js';
import type { FactBuildContext } from './model.js';

const dealKinds = {
  Vassalage: 'vassalage-deal', VassalageRevoke: 'vassal-release-deal', Cities: 'city-deal',
  ThirdPartyWar: 'third-party-war-deal', ThirdPartyPeace: 'third-party-peace-deal',
  DefensivePact: 'defensive-pact-deal', DeclarationOfFriendship: 'friendship-deal',
  ResearchAgreement: 'research-agreement', VoteCommitment: 'vote-deal', Techs: 'technology-deal', Maps: 'map-deal',
  OpenBorders: 'open-borders-deal', AllowEmbassy: 'embassy-agreement', Resources: 'resource-deal',
  Gold: 'gold-deal', GoldPerTurn: 'gold-deal', PeaceTreaty: 'peace-treaty',
} as const;
const importanceOrder = ['crisis', 'major', 'agreement', 'transfer', 'routine', 'money'] as const;

type DealItem = { type: keyof typeof dealKinds; giver: number; data1?: number; data2?: number; itemName?: string };
type ClauseImportance = typeof importanceOrder[number];
type ResourceKind = 'strategic' | 'luxury' | null;

/** Read printable terms, checking the clause count when provided and accepting Lua's empty object. */
export function dealTerms(value: unknown, count?: number): string[] | undefined {
  if (isRecord(value) && !Object.keys(value).length) value = [];
  if (Array.isArray(value) && (count === undefined || value.length === count) &&
      value.every(term => typeof term === 'string' && term.trim().length)) return value;
  return undefined;
}

/** Match each clause to the next printable term from the same giver. */
export function labeledClauses<T extends { giver: number }>(items: T[], from: number, left: string[], right: string[]) {
  let fromIndex = 0;
  let toIndex = 0;
  return items.map(item => ({ ...item, label: item.giver === from ? left.at(fromIndex++) : right.at(toIndex++) }));
}

/** Look up a localized resource name after removing the quantity. */
function classifyResource(label: string, resources: unknown): ResourceKind {
  const name = label.trim().replace(/^\d+\s+/, '');
  const value = isRecord(resources) && Object.hasOwn(resources, name) ? resources[name] : undefined;
  return typeof value === 'string' ? 'strategic' : typeof value === 'number' ? 'luxury' : null;
}

/** Rank a clause by what it changes for the newspaper's receiver. */
function clauseImportance(item: DealItem, receiver: number, resourceKind: ResourceKind): ClauseImportance {
  switch (item.type) {
    case 'Vassalage': return item.giver === receiver ? 'crisis' : 'major';
    case 'VassalageRevoke': case 'ThirdPartyWar': case 'Cities': return 'major';
    case 'Techs': case 'Maps': return 'transfer';
    case 'OpenBorders': case 'AllowEmbassy': return 'routine';
    case 'Resources': return resourceKind === 'strategic' ? 'transfer' : 'routine';
    case 'Gold': case 'GoldPerTurn': return 'money';
    default: return 'agreement';
  }
}

/** Join distinct terms as a readable headline list. */
function headlineList(labels: string[]): string {
  const terms = [...new Set(labels)];
  if (terms.length <= 2) return terms.join(' and ');
  return `${terms.slice(0, -1).join(', ')}, and ${terms.at(-1)}`;
}

/** Identify the leading terms and supporting terms of a completed deal. */
export function classifyDeal(event: NewspaperEvent, receiver: number, resources?: unknown) {
  if (event.type !== 'DealMade') return;
  const { FromPlayerID: from, ToPlayerID: to, TradedItems: raw } = event.values;
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from === to || !Array.isArray(raw) || !raw.length) return;
  const items: DealItem[] = [];
  for (const row of raw) {
    if (!isRecord(row) || typeof row.ItemType !== 'string' || !Object.hasOwn(dealKinds, row.ItemType) ||
        (row.FromPlayerID !== from && row.FromPlayerID !== to)) return;
    items.push({ type: row.ItemType as DealItem['type'], giver: row.FromPlayerID,
      data1: typeof row.Data1 === 'number' ? row.Data1 : undefined,
      data2: typeof row.Data2 === 'number' ? row.Data2 : undefined,
      ...((row.ItemType === 'Resources' || row.ItemType === 'Techs') && typeof row.Data1Name === 'string' && row.Data1Name.trim()
        ? { itemName: row.Data1Name } : {}) });
  }

  const base = { from, to, clauses: items };
  if (items.some(item => item.type === 'PeaceTreaty')) return { ...base, kind: 'peace-treaty' } as const;
  if (receiver !== from && receiver !== to) return base;

  const fromCount = items.filter(item => item.giver === from).length;
  const left = dealTerms(event.values.FromGives, fromCount);
  const right = dealTerms(event.values.ToGives, items.length - fromCount);
  if (!left || !right) return base;
  const weGive = (receiver === from ? left : right).join(', ') || null;
  const weGet = (receiver === from ? right : left).join(', ') || null;

  const ranked = labeledClauses(items, from, left, right).map(item => {
    const label = item.label!; // Both term lists have one label per clause.
    const resourceKind = item.type === 'Resources' ? classifyResource(label, resources) : null;
    return { ...item, label, resourceKind, tier: clauseImportance(item, receiver, resourceKind) };
  });
  const tier = importanceOrder.find(rank => ranked.some(item => item.tier === rank))!;
  const leading = ranked.filter(item => item.tier === tier);
  const extras = ranked.filter(item => item.tier !== tier);
  const headline = [...new Set(leading.map(item => item.type))];
  const kind = tier === 'money' ? 'gold-deal' : headline.length === 1 ? dealKinds[headline[0]] : 'accord-deal';
  const headlineTerms = headlineList(leading.map(item => item.label));
  const give = leading.some(item => item.giver === receiver);
  const get = leading.some(item => item.giver !== receiver);
  const direction = give && get ? 'exchange' : give ? 'give' : 'get';
  const extrasWeGive = extras.filter(item => item.giver === receiver).map(item => item.label).join(', ') || null;
  const extrasWeGet = extras.filter(item => item.giver !== receiver).map(item => item.label).join(', ') || null;
  const paidBy = extrasWeGive ? (extrasWeGet ? 'both' : 'us') : extrasWeGet ? 'them' : 'none';
  const angle = direction === 'exchange'
    ? (paidBy === 'them' ? 'they-paid' : paidBy === 'us' ? 'we-paid' : paidBy === 'both' ? 'traded' : 'even')
    : direction === 'give' ? (extrasWeGet ? 'sold' : 'gave') : (extrasWeGive ? 'bought' : 'received');
  const importance = tier === 'crisis' || tier === 'major' || tier === 'routine' ? tier : 'notable';
  const result = { ...base, weGive, weGet, kind, importance,
    headline, headlineTerms, direction, paidBy, angle, extrasWeGive, extrasWeGet,
    bundled: extras.some(item => item.tier !== 'money') } as const;
  if (kind !== 'resource-deal') return result;

  // Strategic resources outrank luxury and unclassified resources.
  const resourceKind = leading.some(item => item.resourceKind === null) ? null : leading[0].resourceKind;
  return { ...result, resourceKind };
}

type DealEffect = { event: NewspaperEvent; peaceTreaty: boolean };

const dealEffects = new WeakMap<FactBuildContext, Map<string, DealEffect[]>>();

/** Match a recorded effect to the transaction that applied it, before DealMade was emitted. */
export function coveringDeal(event: NewspaperEvent, context: FactBuildContext): NewspaperEvent | undefined {
  const { Tech, TeamID, ChangeAmount, CityX, CityY, OldOwnerID, NewOwnerID, IsConquest } = event.values;
  const conquest = IsConquest === true || IsConquest === 1;
  let key: string;
  if (event.type === 'TeamTechResearched' && typeof Tech === 'string' && typeof TeamID === 'number' &&
      (ChangeAmount === undefined || typeof ChangeAmount === 'number' && ChangeAmount > 0)) {
    key = JSON.stringify([event.source.turn, 'tech', TeamID, Tech]);
  } else if (event.type === 'CityCaptureComplete' && (conquest || IsConquest === false || IsConquest === 0) &&
      [CityX, CityY, OldOwnerID, NewOwnerID].every(Number.isSafeInteger)) {
    key = JSON.stringify([event.source.turn, 'city', OldOwnerID, NewOwnerID, CityX, CityY]);
  } else return;
  // The game marks cities ceded in a peace treaty as conquests.
  const matches = (dealEffectIndex(context).get(key) ?? []).filter(deal =>
    deal.event.source.id > event.source.id && (event.type !== 'CityCaptureComplete' || !conquest || deal.peaceTreaty));
  return matches.length === 1 ? matches[0].event : undefined;
}

/** Index only reportable effects with the recorded recipient and the specific technology or plot. */
function dealEffectIndex(context: FactBuildContext): Map<string, DealEffect[]> {
  const existing = dealEffects.get(context);
  if (existing) return existing;
  const effects = new Map<string, DealEffect[]>();
  dealEffects.set(context, effects);
  const visible = new Set(context.players.map(player => player.subjectID));
  const identities = context.metadata.playerIdentities ?? {};
  const teamSizes = new Map<number, number>();
  for (const { teamId } of Object.values(identities)) {
    if (teamId !== undefined) teamSizes.set(teamId, (teamSizes.get(teamId) ?? 0) + 1);
  }
  /** A team peace call can only identify a player when that team has one member. */
  const isSoleTeamMember = (player: number): boolean => {
    const team = identities[player]?.teamId;
    return team !== undefined && teamSizes.get(team) === 1;
  };
  for (const event of context.events) {
    const deal = classifyDeal(event, context.receiverId);
    if (!deal || !('kind' in deal) ||
        ![deal.from, deal.to].every(player => visible.has(player) && context.playerAt(player, event.source.turn))) continue;
    const partner = deal.from === context.receiverId ? deal.to : deal.from;
    if (!context.metadata.playerIdentities?.[partner]?.name) continue;
    const peaceTreaty = deal.kind === 'peace-treaty';
    if (peaceTreaty && ![deal.from, deal.to].every(isSoleTeamMember)) continue;
    const left = dealTerms(event.values.FromGives) ?? [];
    const right = dealTerms(event.values.ToGives) ?? [];
    for (const clause of labeledClauses(deal.clauses, deal.from, left, right)) {
      const giverIsFrom: boolean = clause.giver === deal.from;
      const { label } = clause;
      const recipient = giverIsFrom ? deal.to : deal.from;
      let detail: unknown[] | undefined;
      if (!peaceTreaty && clause.type === 'Techs' && label?.startsWith('Technology: ')) {
        const team = context.metadata.playerIdentities?.[recipient]?.teamId;
        if (team !== undefined) detail = ['tech', team, label.slice('Technology: '.length)];
      } else if (clause.type === 'Cities' && Number.isSafeInteger(clause.data1) && Number.isSafeInteger(clause.data2)) {
        detail = ['city', clause.giver, recipient, clause.data1, clause.data2];
      }
      if (!detail) continue;
      const key = JSON.stringify([event.source.turn, ...detail]);
      const candidates = effects.get(key);
      if (!candidates) effects.set(key, [{ event, peaceTreaty }]);
      else if (candidates.at(-1)?.event !== event) candidates.push({ event, peaceTreaty });
    }
  }
  return effects;
}
