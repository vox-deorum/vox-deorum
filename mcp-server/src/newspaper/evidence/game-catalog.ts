/** Build the newspaper's serializable rules catalog from the verified Civ V database. */
import type { Selectable } from 'kysely';
import { z } from 'zod';
import type { Resolution, Unit } from '../../database/database.js';
import type { DatabaseManager } from '../../database/manager.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('NewspaperGameCatalog');

const unitCategorySchema = z.enum(['settler', 'nuclear', 'trade', 'religious', 'worker', 'missile', 'land', 'naval', 'air', 'other']);

/** How the newspaper groups a unit it reports. */
export type UnitCategory = z.infer<typeof unitCategorySchema>;

/** Validate a catalog section, keeping the entries this server understands. */
function catalogEntries<T>(entrySchema: z.ZodType<T>) {
  return z.record(z.string(), z.unknown()).transform(entries => Object.fromEntries(
    Object.entries(entries).flatMap(([name, entry]) => {
      const result = entrySchema.safeParse(entry);
      return result.success ? [[name, result.data] as const] : [];
    }),
  ));
}

const civilizationLabelsSchema = z.array(z.string());
const idNamesSchema = catalogEntries(z.string()).optional();
const resolutionChoiceSchema = z.enum(['player', 'enactPlayer', 'other', 'unknown']);
const catalogSchema = z.object({
  units: catalogEntries(z.object({ category: unitCategorySchema, civilizations: civilizationLabelsSchema.optional() })),
  buildings: catalogEntries(civilizationLabelsSchema),
  improvements: catalogEntries(civilizationLabelsSchema),
  beliefs: idNamesSchema,
  eras: idNamesSchema,
  religions: idNamesSchema,
  resources: idNamesSchema,
  technologies: idNamesSchema,
  wonders: z.array(z.string()).optional(),
  nationalWonders: z.array(z.string()).optional(),
  cityEvents: idNamesSchema,
  cityEventChoices: idNamesSchema,
  playerEvents: idNamesSchema,
  playerEventChoices: idNamesSchema,
  worldCityEventChoices: z.array(z.number()).optional(),
  worldPlayerEventChoices: z.array(z.number()).optional(),
  chanceCityEventChoices: z.array(z.number()).optional(),
  chancePlayerEventChoices: z.array(z.number()).optional(),
  resolutionChoices: catalogEntries(resolutionChoiceSchema).optional(),
});

/**
 * Rules saved with the game so replay can classify recorded names without the game cache.
 * Keys are the localized descriptions the enum mappings use, and civilizations are localized
 * short descriptions, matching PlayerInformations.Civilization.
 */
export type NewspaperGameCatalog = z.infer<typeof catalogSchema>;

const storedCatalogSchema = catalogSchema.extend({
  version: z.number().int().optional(),
  language: z.string().optional(),
  gameLanguage: z.string().optional(),
});

/** GameMetadata key holding the catalog JSON. */
export const newspaperGameCatalogKey = 'newspaperGameCatalog';

/** First catalog version whose scripted choice lists exclude spy missions and chance-based world choices. */
const chanceChoiceCatalogVersion = 7;

/** Bump when a saved catalog needs to be rebuilt. */
export const newspaperGameCatalogVersion = chanceChoiceCatalogVersion;

/** Decode the saved rules, including older recordings that have no version or language. */
export function parseNewspaperGameCatalog(value: string) {
  const catalog = storedCatalogSchema.parse(JSON.parse(value));
  // Without a rebuild, old choice lists may expose spy missions or treat a failed roll as public news.
  if ((catalog.version ?? 0) < chanceChoiceCatalogVersion) {
    delete catalog.cityEventChoices;
    delete catalog.playerEventChoices;
    delete catalog.worldCityEventChoices;
    delete catalog.worldPlayerEventChoices;
    delete catalog.chanceCityEventChoices;
    delete catalog.chancePlayerEventChoices;
  }
  return catalog;
}

/** Rebuild missing, unreadable, or older catalogs; unversioned catalogs count as version 0. */
export function needsNewspaperGameCatalog(value: string | undefined): boolean {
  if (value === undefined) return true;
  try {
    return (parseNewspaperGameCatalog(value).version ?? 0) < newspaperGameCatalogVersion;
  } catch {
    return true;
  }
}

/** The database access and localization the catalog needs from the DatabaseManager. */
type CatalogSource = Pick<DatabaseManager, 'getDatabase' | 'localizeObjects'>;

/** The unit columns that decide its category. */
type UnitRule = Pick<Selectable<Unit>, 'Type' | 'Description' | 'Domain' | 'Combat' | 'RangedCombat' |
  'NukeDamageLevel' | 'Trade' | 'Found' | 'FoundAbroad' | 'FoundReligion' | 'SpreadReligion' | 'RemoveHeresy' |
  'WorkRate' | 'DefaultUnitAI' | 'Special'>;

/** Civilization types that never own unique items in the catalog. */
const nonMajorCivilizationTypes = new Set(['CIVILIZATION_BARBARIAN', 'CIVILIZATION_MINOR']);

/** Read a positive numeric game flag, which is how the rules mark a capability. */
function isPositive(value: number | null | undefined): boolean {
  return typeof value === 'number' && value > 0;
}

/** Map a unit domain to the combat category the newspaper reports. */
function combatCategory(domain: string | null): UnitCategory | undefined {
  switch (domain) {
    case 'DOMAIN_LAND': return 'land';
    case 'DOMAIN_SEA': return 'naval';
    case 'DOMAIN_AIR': return 'air';
    default: return undefined;
  }
}

/** Classify a unit by the first positive role it serves, then by its combat domain. */
function unitCategory(unit: UnitRule): UnitCategory {
  if (isPositive(unit.Found) || isPositive(unit.FoundAbroad)) return 'settler';
  if (isPositive(unit.NukeDamageLevel)) return 'nuclear';
  if (isPositive(unit.Trade)) return 'trade';
  if (isPositive(unit.FoundReligion) || isPositive(unit.SpreadReligion) || isPositive(unit.RemoveHeresy)) {
    return 'religious';
  }
  if (isPositive(unit.WorkRate) || unit.DefaultUnitAI === 'UNITAI_WORKER_SEA') return 'worker';
  if (unit.Special === 'SPECIALUNIT_MISSILE') return 'missile';
  if (isPositive(unit.Combat) || isPositive(unit.RangedCombat)) return combatCategory(unit.Domain) ?? 'other';
  return 'other';
}

/** Localize descriptions in one batch and keep each result under its database value. */
async function localizeDescriptions(
  manager: CatalogSource, descriptions: readonly (string | null)[], language?: string,
): Promise<Map<string, string>> {
  const keys = [...new Set(descriptions.filter(
    (value): value is string => typeof value === 'string' && value.trim().length > 0))];
  if (!keys.length) return new Map();
  const rows = await manager.localizeObjects(keys.map(Description => ({ Description })), 0, language);
  return new Map(keys.map((key, index) => [key, rows[index].Description]));
}

/** Index names only when one game type has that localized description. */
function unambiguousNames<T extends { Description: string | null }>(
  rows: T[], names: Map<string, string>, dropped: Set<string>,
): [string, T][] {
  const byName = new Map<string, T | undefined>();
  for (const row of rows) {
    const name = row.Description && names.get(row.Description);
    if (!name?.trim()) continue;
    if (byName.has(name)) {
      dropped.add(name);
      byName.set(name, undefined);
    } else byName.set(name, row);
  }
  return [...byName].flatMap(([name, row]) => row ? [[name, row] as [string, T]] : []);
}

/** Index the civilizations that use each unique type. */
function uniqueCivilizations(
  rows: { Type: string | null; CivilizationType: string | null }[], labels: Map<string, string>,
): Map<string, string[]> {
  const types = new Map<string, string[]>();
  for (const { Type, CivilizationType } of rows) {
    const label = CivilizationType && labels.get(CivilizationType);
    if (!Type || !label) continue;
    const civs = types.get(Type);
    if (!civs) types.set(Type, [label]);
    else if (!civs.includes(label)) civs.push(label);
  }
  return types;
}

/** Index localized labels by their database IDs, which are local to a recording's rule set. */
function idNames(rows: { ID: number | null; Description: string | null }[], names: Map<string, string>): Record<string, string> {
  return Object.fromEntries(rows.flatMap(({ ID, Description }) => {
    const name = Description && names.get(Description);
    return ID !== null && name?.trim() ? [[ID, name]] : [];
  }));
}

const playerDecisions = new Set([
  'RESOLUTION_DECISION_ANY_MEMBER', 'RESOLUTION_DECISION_MAJOR_CIV_MEMBER',
  'RESOLUTION_DECISION_OTHER_MAJOR_CIV_MEMBER', 'RESOLUTION_DECISION_CITY_CSD'
]);

/** Classify the choice the DLL puts in the result hook: the proposer target or an automatic ballot winner. */
function resolutionChoices(rows: Selectable<Pick<Resolution,
  'ID' | 'Type' | 'Description' | 'ProposerDecision' | 'ChangeLeagueHost' | 'DiplomaticVictory'>>[], names: Map<string, string>) {
  const choices = new Map<string, z.infer<typeof resolutionChoiceSchema>>();
  for (const row of rows) {
    const choice = row.ProposerDecision && playerDecisions.has(row.ProposerDecision) ? 'player'
      : row.ChangeLeagueHost === 1 || row.DiplomaticVictory === 1 ? 'enactPlayer' : 'other';
    const name = row.Description && names.get(row.Description);
    for (const key of [row.ID?.toString(), row.Type, name]) {
      if (!key) continue;
      const previous = choices.get(key);
      choices.set(key, previous && previous !== choice ? 'unknown' : choice);
    }
  }
  return Object.fromEntries(choices);
}

/** Build the catalog from the static game database, omitting ambiguous localized names. */
export async function buildNewspaperGameCatalog(manager: CatalogSource, gameLanguage?: string): Promise<NewspaperGameCatalog> {
  const db = manager.getDatabase();
  const [units, unitOverrides, buildings, buildingOverrides, improvements, civilizations,
    beliefs, eras, religions, resources, technologies, wonders, nationalWonders, resolutions,
    cityEvents, cityChoices, playerEvents, playerChoices, worldCityChoices, worldPlayerChoices] = await Promise.all([
    db.selectFrom('Units').select(['Type', 'Description', 'Domain', 'Combat', 'RangedCombat', 'NukeDamageLevel',
      'Trade', 'Found', 'FoundAbroad', 'FoundReligion', 'SpreadReligion', 'RemoveHeresy', 'WorkRate',
      'DefaultUnitAI', 'Special']).execute(),
    db.selectFrom('Civilization_UnitClassOverrides as overrides')
      .innerJoin('UnitClasses as classes', 'classes.Type', 'overrides.UnitClassType')
      .whereRef('overrides.UnitType', 'is not', 'classes.DefaultUnit')
      .select(['overrides.CivilizationType', 'overrides.UnitType as Type']).execute(),
    db.selectFrom('Buildings').select(['Type', 'Description', 'CivilizationRequired']).execute(),
    db.selectFrom('Civilization_BuildingClassOverrides as overrides')
      .innerJoin('BuildingClasses as classes', 'classes.Type', 'overrides.BuildingClassType')
      .whereRef('overrides.BuildingType', 'is not', 'classes.DefaultBuilding')
      .select(['overrides.CivilizationType', 'overrides.BuildingType as Type']).execute(),
    db.selectFrom('Improvements').select(['Type', 'Description', 'SpecificCivRequired', 'CivilizationType']).execute(),
    db.selectFrom('Civilizations').select(['Type', 'ShortDescription']).execute(),
    db.selectFrom('Beliefs').select(['ID', 'ShortDescription as Description']).execute(),
    db.selectFrom('Eras').select(['ID', 'Description']).execute(),
    db.selectFrom('Religions').select(['ID', 'Description']).execute(),
    db.selectFrom('Resources').select(['ID', 'Description']).execute(),
    db.selectFrom('Technologies').select(['ID', 'Description']).execute(),
    db.selectFrom('Buildings as buildings').innerJoin('BuildingClasses as classes', 'classes.Type', 'buildings.BuildingClass')
      .where('classes.MaxGlobalInstances', '=', 1).where('buildings.IsCorporation', 'is not', 1)
      .select('buildings.Description').execute(),
    // Keep buildable, visible national wonders, excluding palaces, corporations and dummy buildings.
    db.selectFrom('Buildings as buildings').innerJoin('BuildingClasses as classes', 'classes.Type', 'buildings.BuildingClass')
      .where('classes.MaxPlayerInstances', '=', 1).where('classes.Type', '!=', 'BUILDINGCLASS_PALACE')
      .where('buildings.IsCorporation', 'is not', 1).where('buildings.IsDummy', 'is not', 1)
      .where('buildings.ShowInPedia', 'is not', 0).where('buildings.Cost', '>', 0)
      .select(['buildings.Type', 'buildings.Description']).execute(),
    db.selectFrom('Resolutions').select(['ID', 'Type', 'Description', 'ProposerDecision', 'ChangeLeagueHost', 'DiplomaticVictory']).execute(),
    db.selectFrom('CityEvents').select(['ID', 'Description']).execute(),
    db.selectFrom('CityEventChoices').select(['ID', 'Description', 'EventChance', 'IsEspionageMission', 'IsCounterSpyMission',
      'TriggerPlayerEventChoice']).execute(),
    db.selectFrom('Events').select(['ID', 'Description']).execute(),
    db.selectFrom('EventChoices').select(['ID', 'Type', 'Description', 'EventChance']).execute(),
    db.selectFrom('CityEventChoices as choices')
      .innerJoin('CityEventChoice_Notification as notification', 'notification.CityEventChoiceType', 'choices.Type')
      .where('notification.IsWorldEvent', '=', 1).where('notification.EspionageEvent', 'is not', 1)
      .where('notification.NotificationType', '!=', '').select('choices.ID').distinct().orderBy('choices.ID').execute(),
    db.selectFrom('EventChoices as choices')
      .innerJoin('EventChoice_Notification as notification', 'notification.EventChoiceType', 'choices.Type')
      .where('notification.IsWorldEvent', '=', 1).where('notification.NotificationType', '!=', '')
      .select('choices.ID').distinct().orderBy('choices.ID').execute(),
  ]);
  const spyPlayerChoices = new Set<string>();
  const cityEventChoices = cityChoices.filter(choice => {
    if (!choice.IsEspionageMission && !choice.IsCounterSpyMission) return true;
    // The city hook names the target, and this linked choice fires a separate hook for the spy owner.
    if (choice.TriggerPlayerEventChoice) spyPlayerChoices.add(choice.TriggerPlayerEventChoice);
    return false;
  });
  const playerEventChoices = playerChoices.filter(choice => !spyPlayerChoices.has(choice.Type));
  const [names, civNames] = await Promise.all([
    localizeDescriptions(manager, [...units, ...buildings, ...improvements, ...beliefs, ...eras, ...religions,
      ...resources, ...technologies, ...resolutions, ...cityEvents, ...cityEventChoices, ...playerEvents,
      ...playerEventChoices].map(row => row.Description)),
    // Player information uses the game language even when event enum localization was overridden.
    localizeDescriptions(manager, civilizations.map(row => row.ShortDescription), gameLanguage),
  ]);
  const civLabels = new Map(civilizations.flatMap(({ Type, ShortDescription }) => {
    const label = ShortDescription && civNames.get(ShortDescription);
    return label && !nonMajorCivilizationTypes.has(Type) ? [[Type, label] as const] : [];
  }));
  const uniqueUnits = uniqueCivilizations(unitOverrides, civLabels);
  const uniqueBuildings = uniqueCivilizations(buildingOverrides, civLabels);
  // A direct civilization requirement decides the owner, ignoring class override records.
  for (const { Type, CivilizationRequired } of buildings) {
    if (!CivilizationRequired) continue;
    const label = civLabels.get(CivilizationRequired);
    if (label) uniqueBuildings.set(Type, [label]);
    else uniqueBuildings.delete(Type);
  }
  const uniqueImprovements = uniqueCivilizations(improvements.filter(row => isPositive(row.SpecificCivRequired)), civLabels);
  const dropped = new Set<string>();
  const cityChoiceNames = idNames(cityEventChoices, names);
  const playerChoiceNames = idNames(playerEventChoices, names);
  const chanceCityChoices = new Set(cityEventChoices.flatMap(({ ID, EventChance }) =>
    ID !== null && isPositive(EventChance) && Object.hasOwn(cityChoiceNames, ID) ? [ID] : []));
  const chancePlayerChoices = new Set(playerEventChoices.flatMap(({ ID, EventChance }) =>
    ID !== null && isPositive(EventChance) && Object.hasOwn(playerChoiceNames, ID) ? [ID] : []));
  const catalog = {
    units: Object.fromEntries(unambiguousNames(units, names, dropped).map(([name, unit]) => {
      const civilizations = uniqueUnits.get(unit.Type);
      return [name, { category: unitCategory(unit), ...(civilizations ? { civilizations } : {}) }];
    })),
    buildings: uniqueNames(buildings, names, uniqueBuildings, dropped),
    improvements: uniqueNames(improvements, names, uniqueImprovements, dropped),
    beliefs: idNames(beliefs, names),
    eras: idNames(eras, names),
    religions: idNames(religions, names),
    resources: idNames(resources, names),
    technologies: idNames(technologies, names),
    wonders: [...new Set(wonders.flatMap(({ Description }) => {
      const name = Description && names.get(Description);
      return name?.trim() ? [name] : [];
    }))].sort(),
    nationalWonders: unambiguousNames(buildings, names, dropped)
      .filter(([, building]) => nationalWonders.some(wonder => wonder.Type === building.Type))
      .map(([name]) => name).sort(),
    cityEvents: idNames(cityEvents, names),
    cityEventChoices: cityChoiceNames,
    playerEvents: idNames(playerEvents, names),
    playerEventChoices: playerChoiceNames,
    worldCityEventChoices: worldCityChoices.flatMap(({ ID }) =>
      ID !== null && !chanceCityChoices.has(ID) && Object.hasOwn(cityChoiceNames, ID) ? [ID] : []),
    worldPlayerEventChoices: worldPlayerChoices.flatMap(({ ID }) =>
      ID !== null && !chancePlayerChoices.has(ID) && Object.hasOwn(playerChoiceNames, ID) ? [ID] : []),
    chanceCityEventChoices: [...chanceCityChoices],
    chancePlayerEventChoices: [...chancePlayerChoices],
    resolutionChoices: resolutionChoices(resolutions, names),
  };
  if (dropped.size) logger.debug('Omitted ambiguous newspaper catalog names', { names: [...dropped].sort() });
  return catalog;
}

/** Keep only types that are unique to at least one civilization. */
function uniqueNames(
  rows: { Type: string; Description: string | null }[], names: Map<string, string>, civilizations: Map<string, string[]>,
  dropped: Set<string>,
): Record<string, string[]> {
  return Object.fromEntries(unambiguousNames(rows, names, dropped).flatMap(([name, row]) => {
    const civs = civilizations.get(row.Type);
    return civs ? [[name, civs] as const] : [];
  }));
}
