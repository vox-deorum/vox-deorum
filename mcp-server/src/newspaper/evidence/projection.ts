import type { Selectable } from 'kysely';
import type { PlayerInformation } from '../../knowledge/schema/public.js';
import type { CityInformation, GameEvent, PlayerSummary, TacticalZones } from '../../knowledge/schema/timed.js';
import { projectCityReportFields, projectPlayerReportFields } from '../../knowledge/helpers/report-projection.js';
import { diplomaticEventSubjects, type EventSubjects } from '../../knowledge/helpers/event-subjects.js';
import { resolutionResultEventType } from '../../knowledge/history.js';
import { DomainTypes } from '../../database/enums/DomainTypes.js';
import { TradeableItems } from '../../database/enums/TradeableItems.js';
import { pickFields } from '../../utils/fields.js';
import { parseRelationship } from '../../diplomacy/relationships.js';
import {
  newspaperAnonymousSubject, type NewspaperAccess, type NewspaperDiplomacyGap, type NewspaperDiplomacySnapshot,
  type NewspaperEvent, type NewspaperEventAccess, type NewspaperSnapshot, type NewspaperSourceReference,
  type NewspaperTacticalZone
} from '../contracts/evidence.js';
import {
  cityAtEvent, cityAtEventPlot, citiesAtTurn, cityOwner, foundedCity, knowsPlayer, liberationConquest, liberationHandover, plotKey, relatedSources,
  source, visibility,
  type NewspaperCityObservation
} from './recorded-city.js';
import { diplomatAtCapital, ownSpyAtCity, type RecordedRoster } from '../visibility/espionage.js';
import {
  bestGrade, cityGrade, dealTermsGrade, playerGrade, publicGrade, teamGrade, type Grade
} from '../visibility/access.js';
import { projectReceiverQuests } from './quest-deadlines.js';
import type { NewspaperGameCatalog } from './game-catalog.js';
import { combatPair } from './combat-pair.js';

type PlayerContact = Pick<Selectable<PlayerSummary>, 'Key'> &
  Partial<Pick<Selectable<PlayerSummary>, keyof PlayerSummary & `Player${number}`>>;

/** City projection needs dated contact and may use a narrow private roster observation. */
export interface NewspaperCityProjectionContext {
  receiverPlayerID: number;
  summaries: readonly PlayerContact[];
  players: Selectable<PlayerInformation>[];
  /** Snapshots for dated city joins, including nonvisible rows that prevent reuse of stale evidence. */
  cityHistory?: readonly NewspaperCityObservation[];
  /** Recorded founding, capture, flip and razing events, whoever saw them. */
  cityLifecycle?: readonly Selectable<GameEvent>[];
  /** Whether the receiver knew the parties on the lifecycle event's own turn. */
  canReadLifecycle?: (event: Selectable<GameEvent>) => boolean;
  /** Roster observations held internally for the newspaper's dated checks. */
  espionage?: {
    turn: number;
    receiverRoster?: RecordedRoster;
    earlierRoster?: RecordedRoster;
    rosters: ReadonlyMap<number, RecordedRoster>;
  };
}

/** Historical access context supplied by the query, never by live getters. */
export interface NewspaperProjectionContext extends NewspaperCityProjectionContext {
  summaries: Selectable<PlayerSummary>[];
  /** Rules from the game database, shared by all observations in this recording. */
  gameCatalog?: NewspaperGameCatalog;
  /** Recorded newspaper events of the same turn, in insertion order. */
  turnEvents?: readonly Selectable<GameEvent>[];
  /** Same-turn conversions, used to distinguish replacement units from new births. */
  unitLifecycle?: readonly Selectable<GameEvent>[];
  /** World wonder names inferred from snapshots when the recording has no catalog wonder list. */
  worldWonders?: ReadonlySet<string>;
}

/** National fields the newspaper reads for every visible player; the shared report projection trims them by access. */
const playerFields = [
  'Score', 'Era', 'Cities', 'Population', 'Territory', 'Gold', 'GoldPerTurn', 'HappinessPercentage',
  'GoldenAge', 'TourismPerTurn', 'CulturePerTurn', 'FaithPerTurn', 'SciencePerTurn', 'Technologies',
  'CurrentResearch', 'NextPolicyTurns', 'PolicyBranches', 'FoundedReligion', 'MajorityReligion',
  'OutgoingTradeRoutes', 'IncomingTradeRoutes', 'Votes', 'Resources', 'MilitaryUnits', 'MilitarySupply',
  'DiplomaticDeals'
] as const;
/** City fields reported only by the newspaper, outside the strategist's city list and its schema. */
const newspaperCityOnlyFields = ['UnhappinessSources'] as const;

/** Keep deals with known partners whose recorded text names no civilization the receiver had not met. */
function knownDeals(deals: unknown, context: NewspaperProjectionContext): unknown {
  if (!deals || typeof deals !== 'object' || Array.isArray(deals)) return deals;
  const unmet = context.players.filter(player => player.Key !== 63 && !knowsPlayer(player.Key, context))
    .map(player => player.Civilization);
  return Object.fromEntries(Object.entries(deals).flatMap(([label, list]) => {
    const partners = resolveRelationshipIdentity(label, context);
    if (partners.length !== 1 || !knowsPlayer(partners[0].Key, context) || !Array.isArray(list)) return [];
    return [[label, list.filter(deal => !unmet.some(name => JSON.stringify(deal).includes(name)))]];
  }));
}

/**
 * Select national facts for a visible player, keeping a known visible identity with empty values.
 * Met civilizations are read in full; the access grade tells the editor how exactly to present them.
 */
export function projectNewspaperPlayer(row: Selectable<PlayerSummary>, context: NewspaperProjectionContext): NewspaperSnapshot | undefined {
  const reference = source('PlayerSummaries', row);
  const level = visibility(row, context.receiverPlayerID);
  if (level !== 1 && level !== 2) return undefined;
  const info = context.players.find(player => player.Key === row.Key);
  const outgoing = diplomatAtCapital(context.receiverPlayerID, row.Key, context);
  const incoming = diplomatAtCapital(row.Key, context.receiverPlayerID, context);
  const values: Record<string, unknown> = projectPlayerReportFields(pickFields(row, playerFields), level,
    Number.POSITIVE_INFINITY, info?.IsMajor === 1);
  if ('DiplomaticDeals' in values) values.DiplomaticDeals = knownDeals(values.DiplomaticDeals, context);
  if (info?.IsMajor === 0) {
    const quests = projectReceiverQuests(row.Quests, context.receiverPlayerID);
    if (quests) {
      values.QuestDeadlines = quests.deadlines;
      if (quests.terms.length) values.QuestTerms = quests.terms;
    }
  }
  if (outgoing) {
    values.OurDiplomatThere = outgoing.present;
    values.OurDiplomatPoints = outgoing.present ? outgoing.points : 0;
  }
  if (incoming) values.TheirDiplomatHere = incoming.present;
  if ('MilitaryStrength' in row) values.MilitaryStrength = row.MilitaryStrength;
  if (!info && !Object.keys(values).length) return undefined;
  const related = relatedSources(reference, [...outgoing?.sources ?? [], ...incoming?.sources ?? []]);
  // A visible summary means contact; a summary older than the dated contact still reads as met.
  const access = publicGrade(playerGrade(row.Key, context) ?? { level: 'rumor', source: 'met' });
  return { source: reference, subjectID: row.Key, access, values, ...(related.length ? { relatedSources: related } : {}) };
}

/** Find every recorded identity matching a summary label before applying dated contact. */
function resolveRelationshipIdentity(label: string, context: NewspaperProjectionContext): Selectable<PlayerInformation>[] {
  return context.players.filter(player =>
    player.Civilization === label || (player.IsMajor !== 1 && `City-State ${player.Civilization}` === label));
}

/** Project permitted relationship facts separately from the raw national summary. */
export function projectNewspaperDiplomacy(
  row: Selectable<PlayerSummary>, context: NewspaperProjectionContext, gaps: NewspaperDiplomacyGap[]
): NewspaperDiplomacySnapshot | undefined {
  const level = visibility(row, context.receiverPlayerID);
  if (level !== 1 && level !== 2) return undefined;
  const reference = source('PlayerSummaries', row);
  /** Record a gap without exposing the unresolved raw label or its private data. */
  function gap(kind: NewspaperDiplomacyGap['kind']): void {
    if (!gaps.some(entry => entry.source.id === row.ID && entry.kind === kind)) gaps.push({ source: reference, subjectID: row.Key, kind });
  }
  const info = context.players.find(player => player.Key === row.Key);
  if (!info) {
    gap('unresolvedIdentity');
    return undefined;
  }
  const result: NewspaperDiplomacySnapshot = {
    source: reference, subjectID: row.Key, teamID: info.TeamID, isMajor: info.IsMajor === 1, relationships: []
  };
  /** Require a unique, dated visible identity before including an entry. */
  function resolve(label: string): Selectable<PlayerInformation> | undefined {
    const candidates = resolveRelationshipIdentity(label, context);
    if (candidates.length !== 1) {
      gap(candidates.length ? 'ambiguousIdentity' : 'unresolvedIdentity');
      return undefined;
    }
    if (!knowsPlayer(candidates[0].Key, context)) {
      gap('unresolvedIdentity');
      return undefined;
    }
    return candidates[0];
  }
  const entries = row.Relationships;
  if (!entries || typeof entries !== 'object' || (Array.isArray(entries) && entries.length > 0)) gap('missingRelationships');
  else for (const [label, value] of Object.entries(entries)) {
    const target = resolve(label);
    if (!target || target.Key === row.Key) continue;
    const facts = parseRelationship(value);
    if (facts.state === 'unknown') gap('unknownRelationship');
    // Weariness is the observing major's own and is released for a visible major at war with another major.
    const { warWeariness, ...published } = facts;
    const releaseWeariness = warWeariness !== undefined && result.isMajor && target.IsMajor === 1 &&
      facts.state === 'war';
    result.relationships.push({
      targetPlayerID: target.Key, targetTeamID: target.TeamID, ...published,
      ...(releaseWeariness ? { warWeariness } : {})
    });
  }
  if (info.IsMajor !== 1) {
    if (row.MajorAlly === null) result.majorAllyPlayerID = null;
    else if (typeof row.MajorAlly === 'string') {
      const ally = resolve(row.MajorAlly);
      if (ally?.IsMajor === 1) result.majorAllyPlayerID = ally.Key;
    }
  }
  return result;
}

/**
 * Select every recorded fact of a visible city. Visibility decides the subject; spies do not gate detail.
 * Our spy's presence and the access grade are dated at observation or, for the current view, at the cutoff.
 */
export function projectNewspaperCity(
  row: Selectable<CityInformation>, context: NewspaperCityProjectionContext, cutoff = context, current = false
): NewspaperSnapshot | undefined {
  const reference = source('CityInformations', row);
  const level = visibility(row, context.receiverPlayerID);
  if (level !== 1 && level !== 2) return undefined;
  const owner = cityOwner(row, context);
  const presence = ownSpyAtCity(row, current ? cutoff : context);
  const { Key: _key, ...fields } = projectCityReportFields(row, 2);
  const values: Record<string, unknown> = { ...fields, ...pickFields(row, ['IsCapital']) };
  // A revealed plot shows the city, but the owner of a civilization the receiver had not met stays anonymous.
  if (typeof values.Owner === 'string' && values.Owner !== 'City-States' && !context.players.some(player =>
    player.Civilization === values.Owner && knowsPlayer(player.Key, context))) values.Owner = newspaperAnonymousSubject;
  if (presence) {
    values.OurSpyPresent = presence.present;
    values.OurSpyPoints = presence.present ? presence.points : 0;
  }
  // Unhappiness causes are newspaper-only. Omit an unrecorded reading and keep an observed empty object.
  const unhappiness = pickFields(row, newspaperCityOnlyFields).UnhappinessSources;
  if (unhappiness !== undefined && unhappiness !== null) values.UnhappinessSources = structuredClone(unhappiness);
  if (owner) values.OwnerID = owner.id;
  const related = relatedSources(reference, [
    ...owner?.event ? [source('GameEvents', owner.event)] : [],
    ...presence?.sources ?? []
  ]);
  return { source: reference, subjectID: row.Key, access: publicGrade(cityGrade(row, current ? cutoff : context)), values,
    ...(related.length ? { relatedSources: related } : {}) };
}

export type TacticalRow = Pick<Selectable<TacticalZones>, 'ID' | 'Turn' | 'CreatedAt' | 'ZoneID' | 'City' | 'Domain' | 'Posture' | 'Units'>;

/** Keep the recorded zone labels only when the receiver already knows them at the cutoff. */
export function projectTacticalZones(
  rows: readonly TacticalRow[], cities: readonly NewspaperSnapshot[], players: readonly NewspaperSnapshot[],
  context: NewspaperProjectionContext
): NewspaperTacticalZone[] {
  const known = new Set(players.map(player => player.subjectID));
  const labels = new Set(['Barbarians']);
  for (const player of context.players) {
    // The military recorder labels city-states with GetName(), stored as Leader in PlayerInformations.
    if (known.has(player.Key))
      labels.add(player.IsMajor === 1 ? player.Civilization : `City-State ${player.Leader}`);
  }
  return rows.map(row => ({
    source: source('TacticalZones', row),
    zoneID: row.ZoneID,
    // Sea zones use the negative of their city's ID. A nearby visible unit does not reveal the city.
    ...(row.City && cities.some(city => city.subjectID === Math.abs(row.ZoneID) && city.values.Name === row.City)
      ? { city: row.City } : {}),
    domain: row.Domain,
    posture: row.Posture,
    units: Object.fromEntries(Object.entries(row.Units)
      .filter(([label]) => labels.has(label)).map(([label, counts]) => [label, { ...counts }]))
  }));
}

/** Private deal terms, copied whole when every named party is met and graded for presentation. */
export interface DealTermsConfig {
  /** Signer ID fields, used for the terms grade. */
  partyFields: string[];
  /** Readable term lists, copied only when every entry is text. */
  textFields: string[];
  /** Scalar term fields such as durations. */
  scalarFields: string[];
  /** Structured traded items and the subjects each item names. */
  items: {
    field: string;
    fields: string[];
    playerField: string;
    /** Item types whose team field names a third party the receiver must know. */
    teamItemTypes: string[];
    teamField: string;
  };
}

/** How one supported event type becomes newspaper evidence. Event types without a config are never reported. */
export interface NewspaperEventConfig {
  /** Payload fields copied by generic projection. Private types provide their own projection. */
  fields: string[];
  /** Player and team ID fields naming the event's subjects. A met subject admits the event; unmet ones are anonymized. */
  subjects: EventSubjects;
  /** Subject fields whose -1 sentinel means no player took this role. */
  optionalPlayers?: string[];
  /** Nested city labels, keyed by payload object, with the payload field naming that city's owner. */
  cities?: Record<string, string>;
  /** City ID fields paired with their owner fields. */
  cityIDs?: Record<string, string>;
  /** Which city supplies the main plot when there is more than one. */
  mainCityID?: string;
  /** Private terms, copied whole when every party is met. */
  dealTerms?: DealTermsConfig;
  /** Report an event whose subjects are all unmet as an anonymous teaser that keeps only these fields. */
  teaser?: {
    fields: string[];
    allows?: (payload: Record<string, unknown>, context: NewspaperProjectionContext) => boolean;
  };
  /** Private event types are projected only for their exact recorded parties, never from visibility flags. */
  private?: boolean;
  /** Require recorded access in addition to any dated subject contact. */
  requiresRecordedAccess?: boolean;
  /** Report only to the player named by PlayerID, never to teammates. Used with requiresRecordedAccess. */
  ownerOnly?: boolean;
}

/** Subjects for events naming a single player. */
const playerSubject: EventSubjects = { playerIdFields: ['PlayerID'] };
/** Subjects for events naming a single team. */
const teamSubject: EventSubjects = { playerIdFields: [], teamIdFields: ['TeamID'] };
/** Both election outcomes report privately to the affected player. */
const privateElection: NewspaperEventConfig = { fields: [], subjects: playerSubject, private: true };
/** City changes only the owner learns, labelled with the city name recorded when they happened. */
const ownerCityChange = (fields: string[]): NewspaperEventConfig => ({
  fields: ['PlayerID', 'CityID', 'CityX', 'CityY', ...fields], subjects: playerSubject,
  cities: { City: 'PlayerID' }, requiresRecordedAccess: true, ownerOnly: true
});

// In event-visibility.lua, these hooks get level 1 for a revealed tile only. NuclearDetonation
// also broadcasts level 1 to players who met the actor, so its flag alone cannot establish revelation.
const revealedPlotEvents = new Set([
  'CityCreated', 'CityConvertsReligion', 'CityPuppeted', 'CityRazed', 'CityCaptureComplete'
]);

/** Newspaper reporting policy for every supported event type. War and peace share one policy. */
export const newspaperEventConfigs: Record<string, NewspaperEventConfig> = {
  DeclareWar: {
    fields: ['OriginatingPlayerID', 'TargetTeamID', 'IsAggressor'],
    subjects: diplomaticEventSubjects.DeclareWar
  },
  MakePeace: {
    fields: ['OriginatingPlayerID', 'TargetTeamID'],
    subjects: diplomaticEventSubjects.MakePeace
  },
  DealMade: {
    fields: ['FromPlayerID', 'ToPlayerID', 'StartTurn'],
    subjects: diplomaticEventSubjects.DealMade,
    dealTerms: {
      partyFields: ['FromPlayerID', 'ToPlayerID'],
      textFields: ['FromGives', 'ToGives'],
      scalarFields: ['TurnsRemaining', 'Duration', 'EndTurn', 'PeaceTreatyType'],
      items: {
        field: 'TradedItems',
        fields: ['FromPlayerID', 'ItemType', 'Data1', 'Data2', 'Data3', 'Duration'],
        playerField: 'FromPlayerID',
        teamItemTypes: ['ThirdPartyWar', 'ThirdPartyPeace'],
        teamField: 'Data1'
      }
    }
  },
  TeamMeet: { fields: ['CurrentTeamID', 'OtherTeamID'], subjects: diplomaticEventSubjects.TeamMeet },
  [resolutionResultEventType]: {
    fields: [], // The public projector below selects and normalizes the recorded fields.
    subjects: diplomaticEventSubjects.ResolutionResult
  },
  SetAlly: {
    fields: ['MinorPlayerID', 'OldAllyPlayerID', 'NewAllyPlayerID'], subjects: diplomaticEventSubjects.SetAlly,
    optionalPlayers: ['OldAllyPlayerID', 'NewAllyPlayerID']
  },
  MinorAlliesChanged: {
    fields: ['MinorPlayerID', 'MajorPlayerID', 'IsNowAlly'], subjects: diplomaticEventSubjects.MinorAlliesChanged
  },
  MinorFriendsChanged: {
    fields: ['MinorPlayerID', 'MajorPlayerID', 'IsNowFriend', 'OldFriendship', 'NewFriendship'],
    subjects: diplomaticEventSubjects.MinorFriendsChanged
  },
  CityCaptureComplete: {
    fields: ['OldOwnerID', 'NewOwnerID', 'CityID', 'CityX', 'CityY', 'Population', 'IsConquest', 'IsCapital', 'TotalGreatWorks'],
    subjects: diplomaticEventSubjects.CityCaptureComplete,
    cities: { City: 'NewOwnerID' },
    // The recording has no original-capital flag, so a captured capital stands in for it.
    teaser: { fields: ['IsCapital'], allows: ({ IsCapital }) => IsCapital === true || IsCapital === 1 }
  },
  CityFlipped: {
    fields: ['OldOwnerID', 'NewOwnerID', 'CityID'],
    subjects: diplomaticEventSubjects.CityFlipped,
    cities: { City: 'NewOwnerID' },
    cityIDs: { CityID: 'OldOwnerID' }
  },
  CityTrained: {
    fields: ['PlayerID', 'CityID', 'UnitID', 'WithGold', 'WithFaith'], subjects: playerSubject,
    cities: { City: 'PlayerID' }, cityIDs: { CityID: 'PlayerID' }
  },
  CityConstructed: {
    fields: ['OwnerID', 'BuildingType', 'IsGoldPurchase', 'IsFaithPurchase'],
    subjects: { playerIdFields: ['OwnerID'] }, cityIDs: { CityID: 'OwnerID' },
    teaser: {
      fields: ['BuildingType'],
      allows: ({ BuildingType }, { gameCatalog, worldWonders }) => typeof BuildingType === 'string' &&
        (gameCatalog?.wonders?.includes(BuildingType) ?? worldWonders?.has(BuildingType)) === true
    }
  },
  BuildFinished: {
    fields: ['PlayerID', 'PlotX', 'PlotY', 'ImprovementType'], subjects: playerSubject, cities: { Plot: 'PlayerID' }
  },
  CityProjectComplete: {
    fields: ['PlayerID', 'CityID', 'ProjectType'], subjects: playerSubject,
    cities: { City: 'PlayerID' }, cityIDs: { CityID: 'PlayerID' }
  },
  CityInvestedBuilding: {
    fields: ['PlayerID', 'CityID', 'BuildingClass', 'Invested'],
    subjects: playerSubject, cities: { City: 'PlayerID' }, cityIDs: { CityID: 'PlayerID' }
  },
  CityBeginsWLTKD: { fields: ['PlayerID', 'CityX', 'CityY', 'Change'], subjects: playerSubject },
  CityEndsWLTKD: {
    fields: ['OwnerID'], subjects: { playerIdFields: ['OwnerID'] }, cities: { City: 'OwnerID' },
    requiresRecordedAccess: true
  },
  CityEventActivated: {
    fields: ['PlayerID'], subjects: playerSubject, cities: { City: 'PlayerID' }, cityIDs: { CityID: 'PlayerID' }
  },
  CityEventChoiceActivated: {
    fields: ['PlayerID'], subjects: playerSubject, cities: { City: 'PlayerID' }, cityIDs: { CityID: 'PlayerID' }
  },
  EventActivated: { fields: ['PlayerID'], subjects: playerSubject },
  EventChoiceActivated: { fields: ['PlayerID'], subjects: playerSubject },
  PlayerCityFounded: { fields: ['PlayerID', 'PlotX', 'PlotY'], subjects: playerSubject },
  UnitCityFounded: { fields: ['PlayerID', 'UnitID', 'UnitType', 'PlotX', 'PlotY'], subjects: playerSubject },
  CityPuppeted: { fields: ['PlayerID', 'CityID'], subjects: playerSubject, cities: { City: 'PlayerID' }, cityIDs: { CityID: 'PlayerID' } },
  CityRazed: { fields: ['PlayerID', 'CityX', 'CityY'], subjects: playerSubject, cities: { City: 'PlayerID' } },
  SetPopulation: { fields: ['CityX', 'CityY', 'OldPopulation', 'NewPopulation'], subjects: { playerIdFields: [] } },
  CapitalChanged: {
    fields: ['PlayerID', 'NewCapitalCityID', 'OldCapitalCityID'], subjects: playerSubject,
    cityIDs: { NewCapitalCityID: 'PlayerID', OldCapitalCityID: 'PlayerID' }, mainCityID: 'NewCapitalCityID'
  },
  CombatResult: {
    fields: ['AttackingPlayerID', 'AttackingUnitID', 'AttackerRemainingHP', 'AttackerDamage', 'AttackerMaxHp',
      'DefendingPlayerID', 'DefendingUnitID', 'DefenderRemainingHP', 'DefenderDamage', 'DefenderMaxHp',
      'InterceptingPlayerID', 'InterceptingUnitID', 'InterceptorDamage', 'PlotX', 'PlotY'],
    subjects: { playerIdFields: ['AttackingPlayerID', 'DefendingPlayerID', 'InterceptingPlayerID'] },
    optionalPlayers: ['AttackingPlayerID', 'DefendingPlayerID', 'InterceptingPlayerID']
  },
  UnitKilledInCombat: {
    fields: ['KillerPlayerID', 'KilledPlayerID', 'KilledUnitType', 'KillingUnitID'],
    subjects: { playerIdFields: ['KillerPlayerID', 'KilledPlayerID'] }
  },
  UnitCaptured: {
    fields: ['NewOwnerID', 'OldOwnerID', 'CapturingUnitID', 'CapturedUnitID', 'WasKilled', 'CaptureType'],
    subjects: { playerIdFields: ['NewOwnerID', 'OldOwnerID'] }
  },
  NuclearDetonation: { fields: ['PlayerID', 'PlotX', 'PlotY'], subjects: playerSubject, teaser: { fields: [] } },
  NaturalWonderDiscovered: { fields: ['TeamID', 'FeatureType', 'PlotX', 'PlotY', 'IsFirst'], subjects: teamSubject },
  StealPlot: {
    fields: ['FromPlayerID', 'ToPlayerID', 'PlotX', 'PlotY'], subjects: diplomaticEventSubjects.StealPlot,
    requiresRecordedAccess: true
  },
  GoodyHutReceivedBonus: { fields: ['PlayerID', 'GoodyKey', 'PlotX', 'PlotY'], subjects: playerSubject },
  GoodyHutTechResearched: { fields: ['PlayerID', 'TechID'], subjects: playerSubject },
  PlayerEndOfMayaLongCount: { fields: ['PlayerID', 'OldBaktun', 'CurrentBaktun'], subjects: playerSubject },
  BarbariansCampCleared: { fields: ['PlayerID', 'PlotX', 'PlotY'], subjects: playerSubject },
  BarbariansCampFounded: { fields: ['PlotX', 'PlotY'], subjects: { playerIdFields: [] } },
  PlayerProtected: { fields: ['MajorPlayerID', 'MinorPlayerID'], subjects: diplomaticEventSubjects.PlayerProtected },
  PlayerRevoked: {
    fields: ['MajorPlayerID', 'MinorPlayerID', 'PledgeNowBroken'], subjects: diplomaticEventSubjects.PlayerRevoked
  },
  PlayerBoughtOut: { fields: ['BuyingPlayerID', 'MinorPlayerID'], subjects: diplomaticEventSubjects.PlayerBoughtOut },
  MinorGift: {
    fields: ['MinorPlayerID', 'MajorPlayerID', 'FriendshipBoost', 'IsFirstDiscovery', 'GiftType'],
    subjects: { playerIdFields: ['MinorPlayerID', 'MajorPlayerID'] }, requiresRecordedAccess: true
  },
  PlayerGifted: {
    fields: ['GivingPlayerID', 'ReceivingPlayerID'], subjects: diplomaticEventSubjects.PlayerGifted,
    requiresRecordedAccess: true
  },
  MinorGiftUnit: {
    fields: ['MinorPlayerID', 'MajorPlayerID', 'UnitType'], subjects: diplomaticEventSubjects.MinorGiftUnit
  },
  DiplomaticMissionCompleted: {
    fields: ['PlayerID', 'MinorPlayerID', 'UnitID', 'UnitType', 'Person', 'IsGreatDiplomat', 'Influence'],
    subjects: diplomaticEventSubjects.DiplomaticMissionCompleted, requiresRecordedAccess: true
  },
  CityStateEmbassyEstablished: {
    fields: ['PlayerID', 'MinorPlayerID', 'UnitID', 'UnitType', 'Person'],
    subjects: diplomaticEventSubjects.CityStateEmbassyEstablished, requiresRecordedAccess: true
  },
  PlayerBullied: {
    fields: ['BullyingPlayerID', 'MinorPlayerID', 'Amount', 'UnitType', 'YieldType'],
    subjects: diplomaticEventSubjects.PlayerBullied
  },
  UnitCreated: { fields: ['PlayerID', 'UnitID', 'UnitType', 'PlotX', 'PlotY', 'Person'], subjects: playerSubject },
  GreatWorkCreated: { fields: ['PlayerID', 'GreatWorkType'], subjects: playerSubject },
  UnitPromoted: { fields: ['PlayerID', 'PromotionType'], subjects: playerSubject, requiresRecordedAccess: true },
  UnitUpgraded: { fields: ['PlayerID', 'IsGoodyHut'], subjects: playerSubject, requiresRecordedAccess: true },
  UnitConverted: {
    fields: ['OldOwnerID', 'NewOwnerID', 'IsUpgrade'], subjects: diplomaticEventSubjects.UnitConverted,
    requiresRecordedAccess: true
  },
  GreatPersonExpended: {
    fields: ['PlayerID', 'UnitID', 'GreatPersonType', 'CityX', 'CityY', 'Person'], subjects: playerSubject,
    cities: { City: 'PlayerID' }
  },
  PlayerGoldenAge: { fields: ['PlayerID', 'TurnChange'], subjects: playerSubject },
  // The hook passes the city's new ID in the liberated player's list. The recorder's city label is not kept.
  PlayerLiberated: {
    fields: ['LiberatingPlayerID', 'LiberatedPlayerID', 'CityID'],
    subjects: diplomaticEventSubjects.PlayerLiberated,
    cityIDs: { CityID: 'LiberatedPlayerID' }
  },
  PlayerTradeRouteCompleted: {
    fields: ['OriginPlayerID', 'DestinationPlayerID', 'OriginCityID', 'DestinationCityID', 'Domain', 'ConnectionType'],
    subjects: diplomaticEventSubjects.PlayerTradeRouteCompleted,
    cities: { OriginCity: 'OriginPlayerID', DestinationCity: 'DestinationPlayerID' },
    cityIDs: { OriginCityID: 'OriginPlayerID', DestinationCityID: 'DestinationPlayerID' }
  },
  PlayerPlunderedTradeRoute: {
    fields: ['PlunderingPlayerID', 'OriginOwnerID', 'DestinationOwnerID', 'PlunderGoldValue', 'OriginCityID', 'DestinationCityID', 'Domain'],
    subjects: diplomaticEventSubjects.PlayerPlunderedTradeRoute,
    cities: { OriginCity: 'OriginOwnerID', DestinationCity: 'DestinationOwnerID' },
    cityIDs: { OriginCityID: 'OriginOwnerID', DestinationCityID: 'DestinationOwnerID' }
  },
  TeamSetEra: { fields: ['TeamID', 'NewEra'], subjects: teamSubject },
  // The same hook also runs when a team loses a technology, recorded with a negative change.
  TeamTechResearched: { fields: ['TeamID', 'TechID', 'ChangeAmount'], subjects: teamSubject },
  TeamSetHasTech: { fields: ['TeamID', 'TechID', 'HasTech'], subjects: teamSubject },
  CircumnavigatedGlobe: { fields: ['TeamID'], subjects: teamSubject },
  PlayerAdoptPolicy: { fields: ['PlayerID', 'PolicyID'], subjects: playerSubject },
  PlayerAdoptPolicyBranch: { fields: ['PlayerID', 'BranchType'], subjects: playerSubject },
  // Current recordings store branch unlocks as PlayerAdoptPolicyBranch; older ones may keep this name.
  IdeologyAdopted: { fields: ['PlayerID', 'BranchType'], subjects: playerSubject },
  IdeologySwitched: { fields: ['PlayerID', 'OldBranchType', 'NewBranchType'], subjects: playerSubject },
  PlayerAnarchyBegins: { fields: ['PlayerID', 'IsEntering', 'Duration'], subjects: playerSubject },
  PantheonFounded: {
    fields: ['PlayerID', 'CityID', 'ReligionType', 'BeliefName'],
    subjects: playerSubject,
    cities: { City: 'PlayerID' },
    cityIDs: { CityID: 'PlayerID' }
  },
  ReligionFounded: {
    fields: ['PlayerID', 'HolyCityID', 'ReligionID', 'PantheonBelief', 'FounderBelief1', 'FounderBelief2', 'FollowerBelief1', 'FollowerBelief2'],
    subjects: playerSubject,
    cities: { HolyCity: 'PlayerID' },
    cityIDs: { HolyCityID: 'PlayerID' },
    teaser: { fields: ['ReligionID'] }
  },
  ReligionEnhanced: { fields: ['PlayerID', 'ReligionID', 'FirstEnhancerBelief', 'SecondEnhancerBelief'], subjects: playerSubject },
  ReligionReformed: { fields: ['PlayerID', 'ReligionID', 'ReformationBelief'], subjects: playerSubject },
  PlayerStateReligionAdopted: { fields: ['PlayerID', 'NewReligionID'], subjects: playerSubject },
  PlayerStateReligionChanged: { fields: ['PlayerID', 'OldReligionID', 'NewReligionID'], subjects: playerSubject },
  PlayerSecularizes: { fields: ['PlayerID', 'StateReligion', 'IsSecularizing'], subjects: playerSubject },
  CityConvertsReligion: {
    fields: ['OwnerID', 'ReligionID', 'CityX', 'CityY'],
    subjects: { playerIdFields: ['OwnerID'] },
    cities: { City: 'OwnerID' }
  },
  EspionageResult: {
    fields: [],
    subjects: { playerIdFields: ['SourcePlayerID', 'TargetPlayerID'] },
    private: true
  },
  ElectionResultSuccess: privateElection,
  ElectionResultFailure: privateElection,
  CityCapitalConnectionChanged: ownerCityChange(['OldLink', 'NewLink']),
  CityBlockadeChanged: ownerCityChange(['Status']),
  ResourceMonopolyChanged: {
    fields: ['PlayerID', 'ResourceType', 'Status', 'ControlledCopies', 'TotalCopies'],
    subjects: playerSubject, requiresRecordedAccess: true, ownerOnly: true
  }
};

/** Recorded name fields and the evidence key each becomes. Unlisted values stay private. */
export const eventNameFields = {
  TechID: 'Tech', PolicyID: 'Policy', BranchType: 'Branch', OldBranchType: 'OldBranch', NewBranchType: 'NewBranch',
  ReligionID: 'Religion', OldReligionID: 'OldReligion', NewReligionID: 'NewReligion', StateReligion: 'StateReligion',
  UnitType: 'Unit', KilledUnitType: 'Unit', GreatPersonType: 'Unit', BuildingType: 'Building',
  // Building investment records a readable building class under the same reported name.
  BuildingClass: 'Building',
  ProjectType: 'Project', FeatureType: 'Feature', ImprovementType: 'Improvement',
  GreatWorkType: 'GreatWork', PromotionType: 'Promotion', ResourceType: 'Resource',
  // A great person's own name is recorded in the unit metadata rather than as a payload field.
  Person: 'Person'
} as const;

/** Name fields that older recordings may hold as game database IDs. */
const eventCatalogFields: Partial<Record<string, 'beliefs' | 'eras' | 'religions'>> = {
  PantheonBelief: 'beliefs', FounderBelief1: 'beliefs', FounderBelief2: 'beliefs', FollowerBelief1: 'beliefs',
  FollowerBelief2: 'beliefs', FirstEnhancerBelief: 'beliefs', SecondEnhancerBelief: 'beliefs', ReformationBelief: 'beliefs',
  NewEra: 'eras', ReligionID: 'religions', OldReligionID: 'religions', NewReligionID: 'religions', StateReligion: 'religions'
};

/** City and empire events have separate ID tables; only world choices can notify other players. */
const scriptedEventNames = new Map<string, readonly [
  idField: string, names: 'cityEvents' | 'cityEventChoices' | 'playerEvents' | 'playerEventChoices',
  output: string, worldChoices?: 'worldCityEventChoices' | 'worldPlayerEventChoices',
  chanceChoices?: 'chanceCityEventChoices' | 'chancePlayerEventChoices'
]>([
  ['CityEventActivated', ['EventID', 'cityEvents', 'EventName']],
  ['CityEventChoiceActivated', ['ChoiceID', 'cityEventChoices', 'ChoiceName', 'worldCityEventChoices', 'chanceCityEventChoices']],
  ['EventActivated', ['EventID', 'playerEvents', 'EventName']],
  ['EventChoiceActivated', ['EventChoiceID', 'playerEventChoices', 'ChoiceName', 'worldPlayerEventChoices', 'chancePlayerEventChoices']],
] as const);

/** One named subject of an event, with its grade when the receiver had met it. */
interface EventSubject {
  field: string;
  barbarian: boolean;
  grade?: Grade;
}

/** Grade every named subject at the event turn, skipping absent fields and optional roles nobody took. */
function eventSubjects(config: NewspaperEventConfig, payload: Record<string, unknown>,
  context: NewspaperProjectionContext): EventSubject[] {
  const subjects: EventSubject[] = [];
  const barbarianTeam = context.players.find(player => player.Key === 63)?.TeamID;
  for (const field of config.subjects.playerIdFields) {
    if (!(field in payload) || (config.optionalPlayers?.includes(field) && payload[field] === -1)) continue;
    subjects.push({ field, barbarian: payload[field] === 63, grade: playerGrade(payload[field], context, true) });
  }
  for (const field of config.subjects.teamIdFields ?? []) {
    if (!(field in payload)) continue;
    subjects.push({ field, barbarian: barbarianTeam !== undefined && payload[field] === barbarianTeam,
      grade: teamGrade(payload[field], context, true) });
  }
  return subjects;
}

/** Retain only a known player's enriched public identity, without nested private fields. */
function playerIdentity(value: unknown, id: unknown, context: NewspaperProjectionContext): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  if (!knowsPlayer(id, context)) return undefined;
  return pickFields(row, ['Name', 'Civilization']);
}

/** Check that every structured item names a known player and, for third-party items, a known team; text needs items. */
function knownItemSubjects(terms: DealTermsConfig, payload: Record<string, unknown>, context: NewspaperProjectionContext): boolean {
  const { items } = terms;
  const value = payload[items.field];
  // Free text can name a third party only the structured clauses can vouch for, so text without them is withheld.
  if (!Array.isArray(value) || !value.length) {
    return !terms.textFields.some(key => Array.isArray(payload[key]) && payload[key].length > 0);
  }
  return value.every(subject => {
    if (!subject || typeof subject !== 'object') return false;
    const row = subject as Record<string, unknown>;
    if (!knowsPlayer(row[items.playerField], context)) return false;
    if (!items.teamItemTypes.includes(resolveName(row.ItemType, TradeableItems) ?? '')) return true;
    const members = context.players.filter(player => player.TeamID === row[items.teamField]);
    return members.length > 0 && members.every(player => knowsPlayer(player.Key, context));
  });
}

/** Copy the recorded structured item fields after the whole deal passes the subject check. */
function copyItems(value: unknown, fields: string[], catalog?: NewspaperGameCatalog): unknown {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  return value.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const values = pickFields(item as Record<string, unknown>, fields);
    const type = resolveName(values.ItemType, TradeableItems);
    if (type) values.ItemType = type;
    const names = type === 'Resources' ? catalog?.resources : type === 'Techs' ? catalog?.technologies : undefined;
    const name = typeof values.Data1 === 'number' ? resolveName(values.Data1, names) : undefined;
    if (name) values.Data1Name = name;
    return [values];
  });
}

/**
 * Copy every representation of private terms together, or none of them. Terms need every signer and every
 * third party met, since their text names them; the returned grade decides how exactly they are told.
 */
function copyDealTerms(terms: DealTermsConfig, payload: Record<string, unknown>, values: Record<string, unknown>,
  context: NewspaperProjectionContext): Grade | undefined {
  const parties = terms.partyFields.map(field => payload[field]);
  if (!knownItemSubjects(terms, payload, context) ||
    !parties.every((id): id is number => typeof id === 'number' && knowsPlayer(id, context))) return undefined;
  for (const key of terms.textFields) {
    const list = payload[key];
    if (list === null) values[key] = null;
    else if (Array.isArray(list) && list.every(term => typeof term === 'string')) values[key] = [...list];
    // Lua's empty arrays can be recorded as empty objects.
    else if (list && typeof list === 'object' && Object.keys(list).length === 0) values[key] = {};
  }
  for (const key of terms.scalarFields) {
    if (key in payload && (payload[key] === null || typeof payload[key] !== 'object')) values[key] = payload[key];
  }
  if (terms.items.field in payload) {
    const items = copyItems(payload[terms.items.field], terms.items.fields, context.gameCatalog);
    if (items !== undefined) values[terms.items.field] = items;
  }
  return dealTermsGrade(parties, context);
}

/** Keep names already resolved by the recorder. Numeric IDs have no recorded name. */
function recordedName(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Keep recorded names and translate legacy numbers through the recording's rules. */
function resolveName(value: unknown, names?: Readonly<Record<string, string>>): string | undefined {
  const name = recordedName(typeof value === 'number' && value >= 0 ? names?.[value] : value);
  return name === 'None' ? undefined : name;
}

/** Read one configured name field, deriving a great person's own name from recorded unit metadata. */
function nameFieldText(payload: Record<string, unknown>, field: keyof typeof eventNameFields): string | undefined {
  const unit = payload.Unit as Record<string, unknown> | undefined;
  return recordedName(field === 'Person' ? unit?.GreatPerson : payload[field]);
}

/** Copy one configured field, publishing recorded names under their name key. */
function copyField(payload: Record<string, unknown>, field: string, values: Record<string, unknown>, catalog?: NewspaperGameCatalog): void {
  const section = eventCatalogFields[field];
  if (section || field === 'Domain') {
    const text = resolveName(payload[field], field === 'Domain' ? DomainTypes : section && catalog?.[section]);
    if (text) values[eventNameFields[field as keyof typeof eventNameFields] ?? field] = text;
  } else if (Object.hasOwn(eventNameFields, field)) {
    const text = nameFieldText(payload, field as keyof typeof eventNameFields);
    if (text) values[eventNameFields[field as keyof typeof eventNameFields]] = text;
  } else if (Object.hasOwn(payload, field)) values[field] = payload[field];
}

/** Read a known owner's unit type only when the recorded lookup can be trusted. */
function recordedUnitType(payload: Record<string, unknown>, field: string, ownerField: string,
  context: NewspaperProjectionContext, confirmedByCombat = false): string | undefined {
  if (!knowsPlayer(payload[ownerField], context) || (!confirmedByCombat && !isGlobalObjectID(payload[`${field}ID`])))
    return undefined;
  return resolveName((payload[field] as { UnitType?: unknown } | undefined)?.UnitType);
}

/** Copy a participant's unit type and category without exposing the rest of its metadata. */
function copyUnit(
  payload: Record<string, unknown>, field: string, ownerField: string,
  values: Record<string, unknown>, context: NewspaperProjectionContext, confirmedByCombat = false
): void {
  const unit = recordedUnitType(payload, field, ownerField, context, confirmedByCombat);
  if (!unit) return;
  values[field] = unit;
  const info = context.gameCatalog?.units[unit];
  if (info) values[`${field}Category`] = info.category;
}

/** Check access to each upgrade unit, copying its name when the recorded ID is trustworthy. */
function copyUpgradeUnit(payload: Record<string, unknown>, field: string, ownerField: string, output: string,
  values: Record<string, unknown>, context: NewspaperProjectionContext): boolean {
  const unit = payload[field] as { VisibleTo?: unknown } | undefined;
  if (playerGrade(payload[ownerField], context)?.source !== 'party' &&
    !(Array.isArray(unit?.VisibleTo) && unit.VisibleTo.includes(context.receiverPlayerID))) return false;
  const name = recordedUnitType(payload, field, ownerField, context);
  if (name) values[output] = name;
  return true;
}

/** A first-contact gift stores a unit type in GiftValue for militaristic city-states. */
const minorGiftAmounts = new Set(['GOLD', 'FAITH', 'CULTURE', 'FOOD']);

/** Treat wonder classification as a catalog fact, even for a nameless world wonder teaser. */
function markWonders(values: Record<string, unknown>, catalog: NewspaperGameCatalog | undefined): void {
  const { Building } = values;
  if (typeof Building !== 'string') return;
  if (catalog?.wonders?.includes(Building)) values.WorldWonder = true;
  else if (catalog?.nationalWonders?.includes(Building)) values.NationalWonder = true;
}

/** Disambiguate historic false statuses using the hook's positive award or zero-turn ending. */
function goldenAgeStarting(payload: Record<string, unknown>): boolean | undefined {
  const { Starting, TurnChange } = payload;
  const explicitStart = recordedBoolean(Starting);
  if (explicitStart === undefined) return undefined;
  if (typeof TurnChange !== 'number') return explicitStart ? true : undefined;
  if (!Number.isInteger(TurnChange) || TurnChange < 0) return undefined;
  if (TurnChange > 0) return true;
  return explicitStart ? undefined : false;
}

/** Find creations of the same owner's unit during the training turn. */
function trainingCreations(row: Selectable<GameEvent>, context: NewspaperProjectionContext): Selectable<GameEvent>[] {
  const { PlayerID, UnitID } = row.Payload;
  if (!knowsPlayer(PlayerID, context) || typeof UnitID !== 'number' || !Number.isInteger(UnitID) || UnitID < 0) return [];
  return context.turnEvents?.filter(event => event.Type === 'UnitCreated' && event.Turn === row.Turn &&
    event.Payload.PlayerID === PlayerID && event.Payload.UnitID === UnitID) ?? [];
}

/** Normalize a recorded boolean flag, including legacy numeric captures. */
function recordedBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return undefined;
}

/** The DLL emits both hooks for regular and goody hut upgrades of the same unit. */
function hasUpgradeHook(row: Selectable<GameEvent>, context: NewspaperProjectionContext): boolean {
  const { OldOwnerID, NewOwnerID, OriginalUnitID, ConvertingUnitID } = row.Payload;
  if (typeof OldOwnerID !== 'number' || OldOwnerID !== NewOwnerID ||
    typeof OriginalUnitID !== 'number' || typeof ConvertingUnitID !== 'number') return false;
  return context.turnEvents?.some(event => event.Type === 'UnitUpgraded' && event.Turn === row.Turn &&
    event.Payload.PlayerID === OldOwnerID && event.Payload.OldUnitID === OriginalUnitID &&
    event.Payload.NewUnitID === ConvertingUnitID) ?? false;
}

/** A gift or upgrade can create a replacement instead of a new birth. */
function replacementUnit(row: Selectable<GameEvent>, context: NewspaperProjectionContext): boolean {
  const { PlayerID, UnitID } = row.Payload;
  if (typeof UnitID !== 'number' || UnitID < 0) return false;
  return context.unitLifecycle?.some(event => event.Type === 'UnitConverted' && event.Turn === row.Turn &&
    event.Payload.NewOwnerID === PlayerID && event.Payload.ConvertingUnitID === UnitID) ?? false;
}

/** Cite dated positions and return the primary city row used for the event. */
function copyCityPositions(config: NewspaperEventConfig, row: Selectable<GameEvent>,
  values: Record<string, unknown>, context: NewspaperProjectionContext, related: NewspaperSourceReference[]): NewspaperCityObservation | undefined {
  let city: NewspaperCityObservation | undefined;
  const fields = Object.entries(config.cityIDs ?? {});
  for (const [idField, ownerField] of fields) {
    const prefix = idField.slice(0, -2);
    const endpoint = row.Type === 'PlayerTradeRouteCompleted'
      ? row.Payload[prefix] as Record<string, unknown> | undefined : undefined;
    const position = cityAtEvent(row, row.Payload[idField], row.Payload[ownerField], context, recordedName(endpoint?.Name));
    if (!position) continue;
    if (fields.length === 1 || idField === config.mainCityID) {
      city = position.row;
      values.CityX = position.row.X;
      values.CityY = position.row.Y;
    }
    if (fields.length > 1) {
      values[`${prefix}X`] = position.row.X;
      values[`${prefix}Y`] = position.row.Y;
    }
    related.push(source('CityInformations', position.row));
    if (position.ownerEvent) related.push(source('GameEvents', position.ownerEvent));
  }
  return city;
}

/** Find the city last recorded at the event's plot before its turn, when no city ID was joined. A capture ends the row. */
function cityAtPlot(row: Selectable<GameEvent>, context: NewspaperProjectionContext): NewspaperCityObservation | undefined {
  const { CityX, CityY, PlotX, PlotY } = row.Payload;
  const [x, y] = typeof CityX === 'number' ? [CityX, CityY] : [PlotX, PlotY];
  return typeof x === 'number' && typeof y === 'number'
    ? citiesAtTurn(row.Turn - 1, context).find(city => city.X === x && city.Y === y) : undefined;
}

/** Identify city and unit IDs from CvPlayer::GetNextObjectID, which starts above 2^17. */
function isGlobalObjectID(id: unknown): boolean {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > (1 << 17);
}

/** Check labels that can come from a per-owner ID lookup or from the plot of an expended unit. */
function canNameRecordedCity(row: Selectable<GameEvent>, city: Record<string, unknown>, label: string | undefined,
  mainCity: NewspaperCityObservation | undefined, context: NewspaperProjectionContext): boolean {
  const { CityID, PlayerID, CityX, CityY } = row.Payload;
  switch (row.Type) {
    case 'CityTrained':
    case 'CityInvestedBuilding':
    case 'CityPuppeted':
      return label !== undefined && (isGlobalObjectID(CityID) || mainCity !== undefined);
    case 'GreatPersonExpended': {
      if (!label) return false;
      // Plot metadata names the owner at expenditure. The unit may be visiting someone else's city.
      const owner = recordedName(city.Owner);
      if (owner) {
        const matches = context.players.filter(player => owner === (player.IsMajor === 1 || player.Key === 63
          ? player.Civilization : `City-State ${player.Leader}`));
        if (!matches.some(player => player.Key === PlayerID)) return false;
        if (matches.length === 1 && isGlobalObjectID(city.CityID)) return true;
      }
      const position = cityAtEvent(row, city.CityID, PlayerID, context)?.row;
      return position?.Name === label && position.X === CityX && position.Y === CityY;
    }
    default:
      return true;
  }
}

/** Check whether an event names a city or plot, so its location can be graded. */
function hasLocation(config: NewspaperEventConfig, payload: Record<string, unknown>): boolean {
  return config.cityIDs !== undefined || config.cities !== undefined ||
    typeof payload.CityX === 'number' || typeof payload.PlotX === 'number';
}

/** Project an event whose subjects are all unmet as an anonymous teaser, or drop it. */
function projectTeaser(row: Selectable<GameEvent>, config: NewspaperEventConfig, subjects: EventSubject[],
  context: NewspaperProjectionContext): NewspaperEvent | undefined {
  const teaser = config.teaser;
  if (!teaser || teaser.allows?.(row.Payload, context) === false) return undefined;
  const values: Record<string, unknown> = {};
  for (const subject of subjects) values[subject.field] = subject.grade ? row.Payload[subject.field] : newspaperAnonymousSubject;
  for (const field of teaser.fields) copyField(row.Payload, field, values, context.gameCatalog);
  if (row.Type === 'CityConstructed') markWonders(values, context.gameCatalog);
  return { source: source('GameEvents', row), type: row.Type, access: { level: 'rumor', source: 'unmet' }, values };
}

const legacyPlayerChoices = new Set(['Sanction', 'Embargo', 'Open Door', 'Sphere of Influence']);
const legacyBallots = new Set(['Choose Host', 'World Leader']);
const legacyOtherChoices = new Set(['Ban Luxury', 'World Religion', 'World Ideology']);

/** Publish player choices as a contact-checked name or anonymous marker, even on historic ballots. */
function resolutionDecision(payload: Record<string, unknown>, context: NewspaperProjectionContext): unknown {
  const { ResolutionType, Decision, IsEnact } = payload;
  if (typeof Decision !== 'number' || !Number.isSafeInteger(Decision) || Decision < 0) return undefined;
  if (typeof ResolutionType !== 'string' && typeof ResolutionType !== 'number') return undefined;
  const kind = context.gameCatalog?.resolutionChoices?.[ResolutionType] ?? (
    typeof ResolutionType !== 'string' ? undefined : legacyPlayerChoices.has(ResolutionType) ? 'player'
      : legacyBallots.has(ResolutionType) ? 'enactPlayer' : legacyOtherChoices.has(ResolutionType) ? 'other' : undefined
  );
  if (kind === 'other') return Decision;
  if (kind !== 'player' && !(kind === 'enactPlayer' && recordedBoolean(IsEnact) === true)) return undefined;
  return knowsPlayer(Decision, context)
    ? context.players.find(player => player.Key === Decision)?.Civilization : newspaperAnonymousSubject;
}

/** Project a public World Congress outcome with dated contact for the proposer and any player choice. */
function projectPublicResolution(row: Selectable<GameEvent>, context: NewspaperProjectionContext): NewspaperEvent {
  const payload = row.Payload;
  const values: Record<string, unknown> = {};
  const enact = recordedBoolean(payload.IsEnact);
  if (enact !== undefined) values.IsEnact = enact;
  const passed = recordedBoolean(payload.Passed);
  if (passed !== undefined) values.Passed = passed;
  if (typeof payload.ResolutionType === 'string' || typeof payload.ResolutionType === 'number') {
    values.ResolutionType = payload.ResolutionType;
  }
  const proposer = payload.ProposerPlayerID;
  const known = proposer === -1 || knowsPlayer(proposer, context);
  if (typeof proposer === 'number') values.ProposerPlayerID = known ? proposer : newspaperAnonymousSubject;
  const decision = resolutionDecision(payload, context);
  if (decision !== undefined) values.Decision = decision;
  const identity = payload.ProposerPlayer;
  const label = known && identity && typeof identity === 'object'
    ? recordedName((identity as Record<string, unknown>).Civilization) : undefined;
  if (label) values.ProposerName = label;
  return { source: source('GameEvents', row), type: row.Type, access: { level: 'exact', source: 'public' }, values };
}

/**
 * Project a supported event under its configured policy. A met subject admits the event and unmet subjects
 * are anonymized; an event with only unmet subjects becomes a teaser or is dropped. An event with no named
 * civilization still needs recorded access.
 */
export function projectNewspaperEvent(row: Selectable<GameEvent>, context: NewspaperProjectionContext): NewspaperEvent | undefined {
  // Public outcomes reach every major civ, including historic rows stored before the policy widened.
  if (row.Type === resolutionResultEventType) return projectPublicResolution(row, context);
  const config = newspaperEventConfigs[row.Type];
  // Private events use their participant projection and never become generic evidence.
  if (!config || config.private) return undefined;
  const payload = row.Payload;
  const catalog = context.gameCatalog;
  const receiverCiv = catalog && (row.Type === 'BuildFinished' || row.Type === 'CityTrained' || row.Type === 'CityConstructed')
    ? context.players.find(player => player.Key === context.receiverPlayerID)?.Civilization : undefined;
  const improvement = row.Type === 'BuildFinished' ? recordedName(payload.ImprovementType) : undefined;
  // Report unique improvements from the builder's records. Ordinary builds and repairs have no story.
  if (row.Type === 'BuildFinished' && (payload.PlayerID !== context.receiverPlayerID ||
    !improvement || !receiverCiv || !catalog || !Object.hasOwn(catalog.improvements, improvement) ||
    !catalog.improvements[improvement].includes(receiverCiv))) return undefined;
  const subjects = eventSubjects(config, payload, context);
  const civilizations = subjects.filter(subject => !subject.barbarian);
  const eventLevel = visibility(row, context.receiverPlayerID) ?? 0;
  if (config.requiresRecordedAccess && eventLevel !== 1 && eventLevel !== 2) return undefined;
  if (config.ownerOnly && payload.PlayerID !== context.receiverPlayerID) return undefined;
  if ((row.Type === 'DiplomaticMissionCompleted' || row.Type === 'CityStateEmbassyEstablished') &&
    payload.PlayerID !== context.receiverPlayerID) return undefined;
  if ((row.Type === 'UnitPromoted' || row.Type === 'GoodyHutReceivedBonus' || row.Type === 'GoodyHutTechResearched' ||
    row.Type === 'PlayerEndOfMayaLongCount') && payload.PlayerID !== context.receiverPlayerID) return undefined;
  if (row.Type === 'GoodyHutReceivedBonus' && !resolveName(payload.GoodyKey)) return undefined;
  if (row.Type === 'UnitConverted' && (recordedBoolean(payload.IsUpgrade) !== true || hasUpgradeHook(row, context))) return undefined;
  if (row.Type === 'PlayerGifted' && subjects.find(subject => subject.field === 'GivingPlayerID')?.grade?.source !== 'party')
    return undefined;
  if (row.Type === 'BarbariansCampFounded' && (eventLevel !== 2 || !plotKey(payload.PlotX, payload.PlotY))) return undefined;
  const scripted = scriptedEventNames.get(row.Type);
  let scriptedName: string | undefined;
  let mayFail: boolean | undefined;
  if (scripted) {
    const [idField, names, , worldChoices, chanceChoices] = scripted;
    const id = payload[idField];
    // A choice must resolve by ID through the catalog that excludes espionage choices.
    if (worldChoices && typeof id !== 'number') return undefined;
    scriptedName = resolveName(id, catalog?.[names]);
    const owner = civilizations[0]?.grade;
    mayFail = chanceChoices && typeof id === 'number' && catalog?.[chanceChoices]?.includes(id);
    const world = !mayFail && worldChoices && typeof id === 'number' && catalog?.[worldChoices]?.includes(id);
    // The DLL sends private notifications only to the owner, and world notifications to met players.
    if (!scriptedName || !owner || (payload.PlayerID !== context.receiverPlayerID && !world)) return undefined;
  }
  if (!civilizations.length) {
    if (eventLevel < 1) return undefined;
  } else if (!civilizations.some(subject => subject.grade)) return projectTeaser(row, config, subjects, context);
  const pair = combatPair(row, context.turnEvents);
  const liveCapture = pair && !pair.lethal && knowsPlayer(pair.capture.Payload.NewOwnerID, context) &&
    knowsPlayer(pair.capture.Payload.OldOwnerID, context);
  if (row.Type === 'UnitKilledInCombat' && liveCapture) return undefined;
  const related: NewspaperSourceReference[] = [];

  const replacement = row.Type === 'UnitCreated' && !!nameFieldText(payload, 'Person') && replacementUnit(row, context);
  const values: Record<string, unknown> = {};
  for (const field of config.fields) {
    if (field === 'Person' && replacement) continue;
    copyField(payload, field, values, catalog);
  }
  if (scripted && scriptedName) {
    values[scripted[2]] = scriptedName;
    if (mayFail) values.MayFail = true;
  }
  if (row.Type === 'UnitPromoted') {
    copyUnit(payload, 'Unit', 'PlayerID', values, context);
    const level = (payload.Unit as { Level?: unknown } | undefined)?.Level;
    if (values.Unit && typeof level === 'number' && Number.isSafeInteger(level) && level >= 0) values.UnitLevel = level;
  }
  if (row.Type === 'UnitUpgraded') {
    const oldVisible = copyUpgradeUnit(payload, 'OldUnit', 'PlayerID', 'OldUnit', values, context);
    const newVisible = copyUpgradeUnit(payload, 'NewUnit', 'PlayerID', 'NewUnit', values, context);
    if (!oldVisible && !newVisible) return undefined;
  }
  if (row.Type === 'UnitConverted') {
    const oldVisible = copyUpgradeUnit(payload, 'OriginalUnit', 'OldOwnerID', 'OldUnit', values, context);
    const newVisible = copyUpgradeUnit(payload, 'ConvertingUnit', 'NewOwnerID', 'NewUnit', values, context);
    if (!oldVisible && !newVisible) return undefined;
  }
  if (row.Type === 'MinorGift' && typeof payload.GiftType === 'string' &&
    minorGiftAmounts.has(payload.GiftType) && typeof payload.GiftValue === 'number' && payload.GiftValue > 0) {
    values.GiftValue = payload.GiftValue;
  }
  if (row.Type === 'PlayerGifted') {
    if (typeof payload.GoldAmount === 'number' && payload.GoldAmount >= 0) values.GoldAmount = payload.GoldAmount;
    if (eventLevel === 2 && plotKey(payload.PlotX, payload.PlotY)) {
      values.PlotX = payload.PlotX;
      values.PlotY = payload.PlotY;
    }
    if (payload.GivingPlayerID === context.receiverPlayerID && knowsPlayer(payload.ReceivingPlayerID, context)) {
      const unit = resolveName(payload.UnitType);
      if (unit) values.Unit = unit;
    }
  }
  if (row.Type === 'CityCaptureComplete' && typeof payload.CapturedGreatWorks === 'number' &&
    Number.isSafeInteger(payload.CapturedGreatWorks) && payload.CapturedGreatWorks >= 0) {
    values.CapturedGreatWorks = payload.CapturedGreatWorks;
  }
  if (row.Type === 'CombatResult') {
    copyUnit(payload, 'AttackingUnit', 'AttackingPlayerID', values, context);
    copyUnit(payload, 'DefendingUnit', 'DefendingPlayerID', values, context);
    copyUnit(payload, 'InterceptingUnit', 'InterceptingPlayerID', values, context);
  }
  if (row.Type === 'UnitCaptured') {
    const unit = recordedUnitType(payload, 'CapturedUnit', 'OldOwnerID', context);
    if (unit) values.Unit = unit;
    // The paired kill confirms the captor's ID and records the victim's type directly.
    copyUnit(payload, 'CapturingUnit', 'NewOwnerID', values, context, pair !== undefined);
    if (liveCapture && !values.Unit) {
      const unit = resolveName(pair.kill.Payload.KilledUnitType);
      if (unit) {
        values.Unit = unit;
        related.push(source('GameEvents', pair.kill));
      }
    }
  }
  if (row.Type === 'PlayerPlunderedTradeRoute')
    copyUnit(payload, 'PlunderingUnit', 'PlunderingPlayerID', values, context);
  if (row.Type === 'PlayerBullied' && values.Unit === 'None') delete values.Unit;
  if (row.Type === 'MinorAlliesChanged' && (typeof values.IsNowAlly === 'boolean' || typeof values.IsNowAlly === 'number')) {
    values.IsNowAlly = values.IsNowAlly !== false && values.IsNowAlly !== 0;
  }
  const founding = row.Type === 'PlayerCityFounded' || row.Type === 'UnitCityFounded';
  const celebrationEnd = row.Type === 'CityEndsWLTKD';
  const celebration = celebrationEnd ? cityAtEventPlot(row, payload.PlotX, payload.PlotY, payload.OwnerID, context) : undefined;
  const mainCity = founding ? foundedCity(row, context)
    : celebrationEnd ? celebration?.row : copyCityPositions(config, row, values, context, related);
  if (founding && mainCity) related.push(source('CityInformations', mainCity));
  if (celebrationEnd && (mainCity || eventLevel === 2) && plotKey(payload.PlotX, payload.PlotY)) {
    values.PlotX = payload.PlotX;
    values.PlotY = payload.PlotY;
    if (mainCity) related.push(source('CityInformations', mainCity));
    if (celebration?.ownerEvent) related.push(source('GameEvents', celebration.ownerEvent));
  }
  if (mainCity && (scripted || row.Type === 'CityConstructed')) values.CityID = mainCity.Key;
  if (row.Type === 'PlayerLiberated') {
    const handover = liberationHandover(row, context);
    if (handover) {
      const { City, CityX, CityY } = handover.Payload;
      const label = City as Record<string, unknown> | undefined;
      const name = recordedName(label?.City) ?? recordedName(label?.Name);
      const capture = liberationConquest(handover, context);
      if (name && plotKey(CityX, CityY) !== undefined) {
        values.CityName = name;
        values.CityX = CityX;
        values.CityY = CityY;
      }
      if (capture) {
        values.FormerOwnerID = capture.Payload.OldOwnerID;
        related.push(source('GameEvents', capture));
      }
      if (capture || values.CityName) related.push(source('GameEvents', handover));
    }
  }
  if (row.Type === 'CityTrained') {
    // Report the receiver's launches only when the dated city join identifies the port.
    const port = payload.PlayerID === context.receiverPlayerID &&
      recordedBoolean(payload.WithGold) === false && recordedBoolean(payload.WithFaith) === false ? recordedName(mainCity?.Name) : undefined;
    const matches = trainingCreations(row, context);
    const preceding = port ? matches.filter(event => event.ID < row.ID) : [];
    const launchCreation = preceding.length === 1 ? preceding[0] : undefined;
    const created = launchCreation ?? (matches.length === 1 ? matches[0] : undefined);
    const unit = recordedName(created?.Payload.UnitType);
    if (created && unit) {
      values.Unit = unit;
      if (payload.PlayerID === context.receiverPlayerID) {
        const info = catalog?.units[unit];
        if (info) values.UnitCategory = info.category;
        if (receiverCiv && info?.civilizations?.includes(receiverCiv)) values.UniqueUnit = true;
      }
      if (launchCreation) values.Port = port;
      related.push(source('GameEvents', created));
    }
  }
  if (row.Type === 'CityConstructed' && payload.OwnerID === context.receiverPlayerID && typeof values.Building === 'string' &&
    receiverCiv && catalog && Object.hasOwn(catalog.buildings, values.Building) &&
    catalog.buildings[values.Building].includes(receiverCiv)) values.UniqueBuilding = true;
  if (row.Type === 'CityConstructed') markWonders(values, catalog);
  if (row.Type === 'BuildFinished') values.UniqueImprovement = true;
  if (row.Type === 'PlayerGoldenAge') {
    const starting = goldenAgeStarting(payload);
    if (starting !== undefined) values.Starting = starting;
  }
  // Enriched subjects are optional. Unknown identities never accompany an event.
  for (const field of config.subjects.playerIdFields) {
    const key = field.replace(/ID$/, '');
    const identity = playerIdentity(payload[key], payload[field], context);
    if (identity) values[key] = identity;
  }
  // Keep nested city labels only with an explicitly known recorded owner.
  for (const [key, ownerField] of Object.entries(config.cities ?? {})) {
    // Use the dated owner join for project completions.
    if (row.Type === 'CityProjectComplete' || celebrationEnd || scripted) {
      const name = recordedName(mainCity?.Name);
      if (name) values[key] = { Name: name };
      continue;
    }
    const city = payload[key] as Record<string, unknown> | null;
    if (city && typeof city === 'object' && knowsPlayer(payload[ownerField], context)) {
      const label = recordedName(city.Name) ?? recordedName(city.City);
      if (key === 'City' && !canNameRecordedCity(row, city, label, mainCity, context)) continue;
      // Use the dated city name when the recorder's lookup disagrees with the owner join.
      const labels = key === 'City' && mainCity && label && label !== mainCity.Name
        ? { Name: mainCity.Name } : pickFields(city, ['Name', 'City']);
      if (Object.keys(labels).length) values[key] = labels;
    }
  }
  // An unmet subject keeps only the anonymous marker, and its city IDs are dropped.
  const grades: Record<string, NewspaperAccess> = {};
  for (const subject of subjects) {
    if (subject.grade) {
      grades[subject.field] = publicGrade(subject.grade);
      related.push(...subject.grade.sources ?? []);
    } else values[subject.field] = newspaperAnonymousSubject;
  }
  // A team ID can identify its founding player's slot. Order met members before the anonymous entries.
  for (const field of config.subjects.teamIdFields ?? []) {
    if (!grades[field]) continue;
    const members = context.players.filter(player => player.TeamID === payload[field]);
    const known = members.filter(player => knowsPlayer(player.Key, context));
    if (known.length === members.length) continue;
    if (!knowsPlayer(payload[field], context)) values[field] = newspaperAnonymousSubject;
    values[field.replace(/ID$/, 'Members')] = [
      ...known.map(player => player.Key), ...Array(members.length - known.length).fill(newspaperAnonymousSubject)
    ];
  }
  for (const [idField, ownerField] of Object.entries(config.cityIDs ?? {})) {
    if (subjects.some(subject => subject.field === ownerField && !subject.grade)) delete values[idField];
  }
  const terms = config.dealTerms ? copyDealTerms(config.dealTerms, payload, values, context) : undefined;
  const plotLevel = eventLevel === 1 && !revealedPlotEvents.has(row.Type) ? undefined : eventLevel;
  const city = hasLocation(config, payload)
    ? cityGrade(mainCity ?? (founding || celebrationEnd || row.Type === 'BarbariansCampFounded' || row.Type === 'PlayerGifted'
      ? undefined : cityAtPlot(row, context)), context, plotLevel) : undefined;
  // An unseen city taken from an unmet civilization keeps no label: a city-state's capital bears its name.
  if (city?.source === 'unrevealed' && subjects.some(subject => subject.field === 'OldOwnerID' && !subject.grade)) {
    for (const key of [...Object.keys(config.cities ?? {}), ...Object.keys(config.cityIDs ?? {}), 'CityID']) delete values[key];
  }
  related.push(...terms?.sources ?? [], ...city?.sources ?? []);
  const best = bestGrade([...subjects.map(subject => subject.grade), city]) ?? { level: 'rumor', source: 'met' };
  const access: NewspaperEventAccess = {
    ...publicGrade(best),
    ...(Object.keys(grades).length ? { subjects: grades } : {}),
    ...(city ? { city: publicGrade(city) } : {}),
    ...(terms ? { terms: publicGrade(terms) } : {})
  };
  const reference = source('GameEvents', row);
  const citations = relatedSources(reference, related);
  return { source: reference, type: row.Type, access, values, ...(citations.length ? { relatedSources: citations } : {}) };
}
