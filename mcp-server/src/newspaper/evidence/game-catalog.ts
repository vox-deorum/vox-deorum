/** Build the newspaper's serializable rules catalog from the verified Civ V database. */
import type { Selectable } from 'kysely';
import type { Unit } from '../../database/database.js';
import type { DatabaseManager } from '../../database/manager.js';

/** How the newspaper groups a unit it reports. */
export type UnitCategory =
  | 'settler'
  | 'nuclear'
  | 'trade'
  | 'religious'
  | 'worker'
  | 'missile'
  | 'land'
  | 'naval'
  | 'air'
  | 'other';

/**
 * Rules saved once per game so replay can classify recorded names without the game cache.
 * Keys are the localized descriptions the enum mappings use, and civilizations are localized
 * short descriptions, matching PlayerInformations.Civilization.
 */
export type NewspaperGameCatalog = {
  units: Record<string, { category: UnitCategory; civilizations?: string[] }>;
  buildings: Record<string, string[]>;
  improvements: Record<string, string[]>;
};

/** GameMetadata key holding the catalog JSON. */
export const newspaperGameCatalogKey = 'newspaperGameCatalog';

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
function unambiguousNames<T extends { Description: string | null }>(rows: T[], names: Map<string, string>): [string, T][] {
  const byName = new Map<string, T | undefined>();
  for (const row of rows) {
    const name = row.Description && names.get(row.Description);
    if (name?.trim()) byName.set(name, byName.has(name) ? undefined : row);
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

/** Build the catalog from the static game database, omitting ambiguous localized names. */
export async function buildNewspaperGameCatalog(manager: CatalogSource, gameLanguage?: string): Promise<NewspaperGameCatalog> {
  const db = manager.getDatabase();
  const [units, unitOverrides, buildings, buildingOverrides, improvements, civilizations] = await Promise.all([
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
  ]);
  const [names, civNames] = await Promise.all([
    localizeDescriptions(manager, [...units, ...buildings, ...improvements].map(row => row.Description)),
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
  return {
    units: Object.fromEntries(unambiguousNames(units, names).map(([name, unit]) => {
      const civilizations = uniqueUnits.get(unit.Type);
      return [name, { category: unitCategory(unit), ...(civilizations ? { civilizations } : {}) }];
    })),
    buildings: uniqueNames(buildings, names, uniqueBuildings),
    improvements: uniqueNames(improvements, names, uniqueImprovements),
  };
}

/** Keep only types that are unique to at least one civilization. */
function uniqueNames(
  rows: { Type: string; Description: string | null }[], names: Map<string, string>, civilizations: Map<string, string[]>,
): Record<string, string[]> {
  return Object.fromEntries(unambiguousNames(rows, names).flatMap(([name, row]) => {
    const civs = civilizations.get(row.Type);
    return civs ? [[name, civs] as const] : [];
  }));
}
