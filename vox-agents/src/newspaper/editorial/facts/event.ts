import { eventReportTurn, isAnonymousSubject, type NewspaperEvent, type NewspaperSnapshot,
  type NewspaperSourceReference } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { isRecord } from '../../../utils/guards.js';
import { diplomacyPairKey } from '../diplomacy/diplomacy-facts.js';
import { uniqueSources } from '../shared/sources.js';
import { accessFact } from './access.js';
import { classifyDeal, coveringDeal } from './deal.js';
import { hexDistance, mapWrap } from './distance.js';
import { eventCityNames, eventCityTargets, eventConfig, eventPlot, recordedId, resolveEventCity } from './event-city.js';
import { resolutionResultFacts } from './congress.js';
import { fact, recordedFact, reference, rowSources, type FactBuildContext, type FactField, type FactObject } from './model.js';

const actingPlayerFields: Readonly<Record<string, string>> = {
  DeclareWar: 'OriginatingPlayerID', MakePeace: 'OriginatingPlayerID', DealMade: 'FromPlayerID', StealPlot: 'ToPlayerID',
  SetAlly: 'MinorPlayerID', MinorAlliesChanged: 'MinorPlayerID', MinorFriendsChanged: 'MinorPlayerID',
  CityCaptureComplete: 'NewOwnerID', CityFlipped: 'NewOwnerID', PlayerLiberated: 'LiberatingPlayerID',
  CombatResult: 'AttackingPlayerID', UnitKilledInCombat: 'KillerPlayerID', UnitCaptured: 'NewOwnerID',
  MinorGiftUnit: 'MajorPlayerID', PlayerBullied: 'BullyingPlayerID',
  DiplomaticMissionCompleted: 'PlayerID', CityStateEmbassyEstablished: 'PlayerID',
  PlayerProtected: 'MajorPlayerID', PlayerRevoked: 'MajorPlayerID', PlayerBoughtOut: 'BuyingPlayerID',
  MinorGift: 'MinorPlayerID', PlayerGifted: 'GivingPlayerID', UnitConverted: 'NewOwnerID',
  PlayerTradeRouteCompleted: 'OriginPlayerID', PlayerPlunderedTradeRoute: 'PlunderingPlayerID',
};

/** Named great person events and the development their recorded name reports. */
const namedPersonKinds: Readonly<Record<string, string>> = {
  UnitCreated: 'born', GreatPersonExpended: 'expended', UnitKilledInCombat: 'died',
};

/** Printable verbs for the outcomes reported by the espionage desk. */
const spyResultWords = new Map([
  ['Detected', 'spotted'], ['Identified', 'identified'], ['Killed', 'killed'], ['KilledNotIdentified', 'killed'],
]);

/** Name the find from the recorded GoodyHuts.Type, independently of the game's language. */
const ruinsFinds = new Map([
  ['GOODY_GOLD', 'a hoard of ancient treasure'],
  ['GOODY_PRODUCTION', 'a cache of supplies'],
  ['GOODY_SCIENCE', 'artifacts that advance our research'],
  ['GOODY_CULTURE', 'cultural artifacts'],
  ['GOODY_LOST_PROTOTYPE', 'lost military prototypes'],
  ['GOODY_MAP', 'a map of the surrounding country'],
  ['GOODY_POPULATION', 'survivors seeking a new home'],
  ['GOODY_TILES', 'a nomadic tribe willing to join us'],
  ['GOODY_PANTHEON_FAITH', 'an ancient oracle'],
  ['GOODY_GOLDEN_AGE', 'ancient relics'],
  ['GOODY_PROPHET_FAITH', 'a secret religious community'],
]);

const teamEvidenceByContext = new WeakMap<FactBuildContext, Map<number, number>>();

/** Convert a projected payload field to camel case, including acronyms such as ID. */
export function camelCase(field: string): string {
  return field.replace(/^[A-Z]+(?=[A-Z][a-z]|$)|^[A-Z]/, value => value.toLowerCase())
    .replace(/ID$/, 'Id');
}

/** Make a yes-or-no fact only from a recorded boolean or its numeric equivalent. */
export function recordedBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return undefined;
}

/** Keep structured permitted deal terms available under the same naming convention. */
function payloadValue(field: string, value: unknown): unknown {
  if (field === 'Person') return typeof value === 'string' && value.trim() ? value : undefined;
  if (/^Is[A-Z]/.test(field) || ['Starting', 'HasTech', 'Passed', 'WithGold', 'WithFaith', 'WasKilled', 'PledgeNowBroken',
    'MayFail'].includes(field)) {
    return value === null ? null : recordedBoolean(value);
  }
  if (['FromGives', 'ToGives'].includes(field) && isRecord(value) && !Object.keys(value).length) return [];
  if (field === 'TradedItems' && Array.isArray(value)) return value.map(item => isRecord(item)
    ? Object.fromEntries(Object.entries(item).map(([name, detail]) => [camelCase(name), detail])) : item);
  return value;
}

/** Index the team of each readable diplomacy row by its player summary ID, once per context. */
function teamEvidence(context: FactBuildContext): Map<number, number> {
  const existing = teamEvidenceByContext.get(context);
  if (existing) return existing;
  const bySummaryId = new Map<number, number>();
  const diplomacy = context.evidence.diplomacy;
  for (const row of [...(diplomacy?.baseline ?? []), ...(diplomacy?.history ?? [])]) {
    bySummaryId.set(row.source.id, row.teamID);
  }
  teamEvidenceByContext.set(context, bySummaryId);
  return bySummaryId;
}

/** Read team membership only from the dated player row or its recorded identity. */
export function observedTeamId(row: NewspaperSnapshot, context: FactBuildContext): number | undefined {
  return context.metadata.playerIdentities?.[row.subjectID]?.teamId ?? teamEvidence(context).get(row.source.id);
}

/** Link visible members of each requested team, requiring dated evidence for every team. */
function teamMembers(ids: readonly unknown[], event: NewspaperEvent, context: FactBuildContext) {
  const teams = new Set(ids.map(recordedId));
  if (teams.has(undefined)) return;
  const unseen = new Set(teams);
  const members = context.players.flatMap(({ subjectID }) => {
    const observed = context.playerAt(subjectID, event.source.turn);
    if (!observed) return [];
    const team = observedTeamId(observed, context);
    if (!teams.has(team)) return [];
    unseen.delete(team);
    return [observed];
  });
  if (unseen.size) return;
  return {
    value: members.map(member => reference('player', member.subjectID)),
    sources: uniqueSources([...rowSources(event), ...members.flatMap(rowSources)]),
  };
}

/** Group the affected teams by the signer who promised war or peace. War leads a mixed deal. */
function dealCommitment(deal: NonNullable<ReturnType<typeof classifyDeal>>, event: NewspaperEvent, context: FactBuildContext) {
  const first = deal.clauses.find(item => item.type === 'ThirdPartyWar') ??
    deal.clauses.find(item => item.type === 'ThirdPartyPeace');
  if (!first) return;
  const clauses = deal.clauses.filter(item => item.type === first.type);
  const actor = eventPlayerFact(first.giver, event, context);
  const partner = eventPlayerFact(first.giver === deal.from ? deal.to : deal.from, event, context);
  const targets = teamMembers(clauses.filter(item => item.giver === first.giver).map(item => item.data1), event, context);
  const partnerTargets = teamMembers(clauses.filter(item => item.giver !== first.giver).map(item => item.data1), event, context);
  if (!actor || !partner || !targets || !partnerTargets) return;
  return fact({ type: fact(first.type), actor, partner, targets, partnerTargets }, rowSources(event));
}

/** A player link requires both dated permission and a known player at the cutoff. */
export function eventPlayerFact(value: unknown, event: NewspaperEvent, context: FactBuildContext,
  sources: readonly NewspaperSourceReference[] = rowSources(event)): FactField | undefined {
  const id = recordedId(value);
  if (id === undefined || !context.players.some(player => player.subjectID === id)) return undefined;
  const observed = context.playerAt(id, event.source.turn);
  return observed ? fact(reference('player', id), [...sources, ...rowSources(observed)]) : undefined;
}

/** Build permitted fields, semantic subject references, and cutoff distance for one event. */
export function buildEventFacts(event: NewspaperEvent, context: FactBuildContext,
  relationAt: (partner: number, turn: number) => FactField | undefined): FactObject {
  const { type, values } = event;
  const config = eventConfig(type);
  const sources = rowSources(event);
  const fields: Record<string, FactField> = Object.assign(Object.create(null), {
    type: fact(type, sources), turn: fact(eventReportTurn(event), sources)
  });
  const playerFields = config?.subjects.playerIdFields ?? [];
  const teamFields = config?.subjects.teamIdFields ?? [];
  // Enriched labels in the evidence are not substitutes for resolved subject references.
  const labelFields = new Set([...playerFields.map(field => field.slice(0, -2)), ...Object.keys(config?.cities ?? {})]);
  for (const [key, raw] of Object.entries(values)) {
    if (labelFields.has(key)) continue;
    const value = recordedFact(payloadValue(key, raw), sources);
    if (value) fields[camelCase(key)] = value;
  }
  const access = accessFact(event.access, context.accessScores, sources);
  if (access) fields.access = access;
  const namedKind = namedPersonKinds[type];
  if (fields.person && namedKind) fields.kind = fact(namedKind, sources);
  if (type === 'GoodyHutReceivedBonus' && typeof values.GoodyKey === 'string') {
    const find = ruinsFinds.get(values.GoodyKey);
    if (find) fields.ruinsFind = fact(find, sources);
  }
  if (type === 'EspionageResult' && typeof fields.spyResult?.value === 'string') {
    const word = spyResultWords.get(fields.spyResult.value);
    if (word) fields.spyResultWord = fact(word, sources);
  }
  const receiver = type === 'DealMade' ? context.playerAt(context.receiverId, event.source.turn) : undefined;
  const resources = receiver?.values.Resources;
  const deal = classifyDeal(event, context.receiverId, resources);
  if (deal) {
    const dealSources = receiver && 'kind' in deal && deal.kind !== 'peace-treaty' &&
      deal.clauses.some(clause => clause.type === 'Resources') ? [...sources, ...rowSources(receiver)] : sources;
    const projected = recordedFact(deal, dealSources);
    if (projected) fields.deal = projected;
    if ('importance' in deal) {
      const partner = deal.from === context.receiverId ? deal.to : deal.from;
      const priorTurn = event.source.turn - 1;
      const before = relationAt(partner, priorTurn);
      if (before) fields.dealRelationBefore = before;
      else {
        const current = relationAt(partner, event.source.turn);
        if (current) fields.dealRelation = current;
      }
      fields.dealPairBefore = fact(reference('pair', diplomacyPairKey(context.receiverId, partner), priorTurn), sources);
    }
    const commitment = dealCommitment(deal, event, context);
    if (commitment) fields.commitment = commitment;
  }
  // The earlier tier cites its own row, which can predate the reporting period.
  const { previousStatus } = event;
  if (previousStatus) fields.previousStatus = fact(previousStatus.status, [...sources, previousStatus.source]);
  const coveredBy = coveringDeal(event, context);
  if (coveredBy) fields.coveredByDeal = fact(coveredBy.source.id, [...sources, ...rowSources(coveredBy)]);
  const actingField = actingPlayerFields[type] ?? (playerFields.length === 1 ? playerFields[0] : undefined);
  for (const field of [...playerFields, ...teamFields]) {
    // A civilization the receiver had not met is a role with no identity: rules can only ask whether it is anonymous.
    const anonymous = isAnonymousSubject(values[field]);
    const player = anonymous ? fact({ anonymous: fact(true, sources) }, sources)
      : playerFields.includes(field) ? eventPlayerFact(values[field], event, context, sources) : undefined;
    if (!player) continue;
    fields[camelCase(field.slice(0, -2))] = player;
    if (field === actingField || (anonymous && field === 'TeamID' && teamFields.length === 1)) fields.player = player;
  }
  if (type === 'ResolutionResult') Object.assign(fields,
    resolutionResultFacts(event, context, fields.isEnact?.value, fields.passed?.value));
  if (type === 'PlayerLiberated') {
    const formerOwner = eventPlayerFact(values.FormerOwnerID, event, context, sources);
    if (formerOwner) fields.formerOwner = formerOwner;
  }
  // A single projected TeamID names the team that owns the event. Diplomatic events with
  // separately named team roles keep their own acting player above.
  if (teamFields.length === 1 && teamFields[0] === 'TeamID') {
    const members = teamMembers([values.TeamID], event, context);
    if (members) {
      fields.players = members;
      if (members.value.length === 1 && !fields.player) fields.player = fact(members.value[0], members.sources);
    }
  }

  const { main, named } = eventCityTargets(event);
  for (const [field, label] of eventCityNames(event)) fields[camelCase(field)] = fact(label, sources);
  if (type === 'PlayerTradeRouteCompleted' && named.length === 2) {
    fields.routeDistance = fact(hexDistance(named[0].plot, named[1].plot, mapWrap(context.metadata)), sources);
  }
  for (const target of named) {
    const city = resolveEventCity(event, target, context);
    if (city && target.field) {
      const linked = fact(reference('city', city.subjectID), [...sources, ...rowSources(city)]);
      fields[camelCase(target.field)] = linked;
      if (target === main) fields.city = linked;
    }
  }
  if (main && !main.field) {
    const city = resolveEventCity(event, main, context);
    if (city) fields.city = fact(reference('city', city.subjectID), [...sources, ...rowSources(city)]);
  }
  const plot = eventPlot(event);
  if (plot) {
    fields.plot = fact({ x: fact(plot.x, sources), y: fact(plot.y, sources) }, sources);
    const { own, nearestOwn } = context.distanceFromPlot(plot);
    if (own && nearestOwn) fields.distance = fact({
      own: fact(own.value, [...sources, ...own.sources ?? []]),
      nearestOwn: fact(nearestOwn.value, [...sources, ...nearestOwn.sources ?? []]),
    }, sources);
  }
  fields.id = fact(event.source.id, sources);
  return fields;
}
