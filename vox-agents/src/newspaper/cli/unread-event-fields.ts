import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  eventNameFields, newspaperEventConfigs, type NewspaperEventConfig,
} from '../../../../mcp-server/dist/newspaper/evidence/projection.js';
import { errorMessage } from '../../utils/errors.js';
import { camelCase } from '../editorial/facts/event.js';

const catalogue = new URL('../../../newspaper/', import.meta.url);
const projectedNames: Readonly<Partial<Record<string, string>>> = eventNameFields;

const unreadEventFieldsHelp = `List projected newspaper event fields and facts with no mention in stock JSON.

Usage: npm run --silent newspaper:unread-event-fields [-- --help]

Build MCP first with npm run build -w mcp-server. The report prints JSON to stdout
and needs no recording. It uses maintained lists and rules for extra projected
fields, derived facts, and city and plot facts. Update them when projection or
buildEventFacts changes.

The scan looks for whole camelCase names in stock trigger and template JSON.
A name in prose or for another event can count as a read. Indirect or computed
reads and overlays are outside the scan.
`;

// Maintained list of outputs added outside the generic config by projection and dated evidence queries.
const extraFields: Readonly<Record<string, readonly string[]>> = {
  BuildFinished: ['UniqueImprovement', 'FirstUniqueCompletion'],
  CityCaptureComplete: ['CapturedGreatWorks'],
  CityConstructed: ['CityID', 'WorldWonder', 'NationalWonder', 'UniqueBuilding', 'FirstUniqueCompletion'],
  CityEndsWLTKD: ['PlotX', 'PlotY'],
  CityEventActivated: ['CityID', 'EventName'],
  CityEventChoiceActivated: ['CityID', 'ChoiceName', 'MayFail'],
  CityTrained: ['Unit', 'UnitCategory', 'UniqueUnit', 'Port', 'FirstUniqueCompletion'],
  CombatResult: ['AttackingUnit', 'AttackingUnitCategory', 'DefendingUnit', 'DefendingUnitCategory',
    'InterceptingUnit', 'InterceptingUnitCategory'],
  ElectionResultFailure: ['InfluenceChange', 'CityState', 'CityX', 'CityY'],
  ElectionResultSuccess: ['InfluenceChange', 'CityState', 'CityX', 'CityY'],
  EspionageResult: ['Perspective', 'SpyResult', 'Tech', 'AmountStolen', 'CityX', 'CityY', 'CityName'],
  EventActivated: ['EventName'],
  EventChoiceActivated: ['ChoiceName', 'MayFail'],
  MinorGift: ['GiftValue'],
  PlayerGifted: ['GoldAmount', 'PlotX', 'PlotY', 'Unit'],
  PlayerGoldenAge: ['Starting'],
  PlayerLiberated: ['FormerOwnerID'],
  PlayerPlunderedTradeRoute: ['PlunderingUnit', 'PlunderingUnitCategory'],
  ResolutionResult: ['IsEnact', 'Passed', 'ResolutionType', 'Decision', 'ProposerName', 'DiplomaticVictory', 'VictoryWinnerName'],
  UnitCaptured: ['Unit', 'CapturingUnit', 'CapturingUnitCategory'],
  UnitConverted: ['OldUnit', 'NewUnit'],
  UnitKilledInCombat: ['Person'],
  UnitPromoted: ['Unit', 'UnitCategory', 'UnitLevel'],
  UnitUpgraded: ['OldUnit', 'NewUnit'],
};

// Maintained list of event-specific facts added by buildEventFacts.
const extraFacts: Readonly<Record<string, readonly string[]>> = {
  CityCaptureComplete: ['coveredByDeal'],
  DealMade: ['deal', 'dealRelationBefore', 'dealRelation', 'dealPairBefore', 'commitment'],
  EspionageResult: ['spyResultWord'],
  GreatPersonExpended: ['kind'],
  PlayerLiberated: ['formerOwner'],
  PlayerTradeRouteCompleted: ['routeDistance'],
  ResourceMonopolyChanged: ['previousStatus'],
  ResolutionResult: ['decisionName', 'measure'],
  TeamTechResearched: ['coveredByDeal'],
  UnitCreated: ['kind'],
  UnitKilledInCombat: ['kind'],
};

/** Inventory top-level event values and their editorial names without opening a recording. */
function eventFields(type: string, config: NewspaperEventConfig): Map<string, string> {
  const cityLabels = Object.keys(config.cities ?? {});
  const playerLabels = config.private || type === 'ResolutionResult' ? [] :
    config.subjects.playerIdFields.map(field => field.replace(/ID$/, ''));
  const teamFields = config.subjects.teamIdFields ?? [];
  const cityIds = Object.keys(config.cityIDs ?? {});
  const cityCoordinates = [
    ...(cityIds.length === 1 || config.mainCityID ? ['CityX', 'CityY'] : []),
    ...(cityIds.length > 1 ? cityIds.flatMap(field => [field.replace(/ID$/, 'X'), field.replace(/ID$/, 'Y')]) : []),
  ];
  const terms = config.dealTerms;
  const keys = [
    ...[...config.fields, ...config.teaser?.fields ?? []].map(field => projectedNames[field] ?? field),
    ...config.subjects.playerIdFields, ...teamFields, ...teamFields.map(field => field.replace(/ID$/, 'Members')),
    ...playerLabels, ...cityLabels, ...cityCoordinates, ...extraFields[type] ?? [],
    ...(terms ? [...terms.textFields, ...terms.scalarFields, terms.items.field] : []),
  ];
  return new Map(keys.map(key => [key, camelCase(cityLabels.includes(key) ? `${key}Name` : key)]));
}

/** Find fields and facts whose whole camelCase name does not occur in stock JSON. */
export function unreadEventFields(configs: Readonly<Record<string, NewspaperEventConfig>>, text: string) {
  const mentions = new Set(text.match(/[\w$]+/g));
  return Object.keys(configs).sort().map(type => {
    const config = configs[type];
    const fields = eventFields(type, config);
    const ids = Object.keys(config.cityIDs ?? {});
    const playerIds = config.subjects.playerIdFields;
    const teamIds = config.subjects.teamIdFields ?? [];
    // Maintain the city and plot rules here alongside buildEventFacts and its event-city helpers.
    const hasPlot = (fields.has('CityX') && fields.has('CityY')) || (fields.has('PlotX') && fields.has('PlotY'));
    const facts = new Set([
      ...fields.values(), 'access', 'id', 'turn', 'type',
      ...[...playerIds, ...teamIds, ...ids].map(field => camelCase(field.replace(/ID$/, ''))),
      ...(playerIds.length || teamIds.includes('TeamID') ? ['player'] : []),
      ...(teamIds.includes('TeamID') ? ['players'] : []),
      ...(hasPlot ? ['plot', 'distance'] : []),
      ...(config.mainCityID || ids.length === 1 ||
        (!ids.length && hasPlot && !['BarbariansCampFounded', 'PlayerGifted'].includes(type)) ? ['city'] : []),
      ...extraFacts[type] ?? [],
    ]);
    return {
      eventType: type,
      unreadFields: [...fields].filter(([, name]) => !mentions.has(name)).map(([key]) => key).sort(),
      unreadFacts: [...facts].filter(name => !mentions.has(name)).sort(),
    };
  });
}

/** Read exactly the stock trigger and template JSON files, independent of the invoking directory. */
async function readStockCoverageText(): Promise<string> {
  const sections = await Promise.all(['triggers/', 'templates/'].map(async section => {
    const directory = new URL(section, catalogue);
    const entries = await readdir(directory, { withFileTypes: true });
    return Promise.all(entries.filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .map(entry => readFile(new URL(entry.name, directory), 'utf8')));
  }));
  return sections.flat().join('\n');
}

/** Print help or scan the stock catalogue without opening the replay database. */
async function main(args: string[]): Promise<void> {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(unreadEventFieldsHelp);
    return;
  }
  if (args.length) throw new Error('Run without arguments for the report, or use --help.');
  const rows = unreadEventFields(newspaperEventConfigs, await readStockCoverageText());
  process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2)).catch(async error => {
    const { createLogger } = await import('../../utils/logger.js');
    createLogger('Newspaper').error(errorMessage(error));
    process.exitCode = 1;
  });
}
