import { pascalCase } from "change-case";
import type { FlavorConfig, FlavorEntry, FlavorRule } from "./loader.js";
import { tacticalFlavorNameSet } from "./tactical-flavors.js";

/** Canonical columns include hidden flavors for complete game snapshots. */
export function flavorKeys(config: FlavorConfig): string[] {
  return Object.values(config).flatMap(group => Object.keys(group));
}

/** Whether a flavor entry declares a hidden rule. */
function isFlavorRule(entry: FlavorEntry): entry is FlavorRule {
  return typeof entry === "object" && !Array.isArray(entry) && ("hidden" in entry || "deriveFrom" in entry);
}

/** Convert PascalCase flavor keys to FLAVOR_ format for the game. */
export function convertToFlavorFormat(key: string): string {
  // Split at capital letters, but keep consecutive capitals together
  let result = '';
  for (let i = 0; i < key.length; i++) {
    const char = key[i];
    const nextChar = key[i + 1];

    // Add underscore before capital letter if:
    // - It's not the first character
    // - Previous char was lowercase OR next char is lowercase
    if (i > 0 && char === char.toUpperCase() &&
        (key[i - 1] === key[i - 1].toLowerCase() ||
         (nextChar && nextChar === nextChar.toLowerCase()))) {
      result += '_';
    }
    result += char.toUpperCase();
  }

  return 'FLAVOR_' + result;
}

/** Convert a game flavor map keyed by FLAVOR_ names to canonical PascalCase keys. */
export function toCanonicalFlavorValues(raw: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(raw).map(([key, value]) => [
    pascalCase(key.replace(/^FLAVOR_/, '')),
    value,
  ]));
}

/** Resolve visibility first so rules can refer to later entries by their original names. */
export function resolveFlavors(config: FlavorConfig, tactical: boolean) {
  const allKeys = flavorKeys(config);
  const allKeySet = new Set(allKeys);
  const hidden = new Map<string, FlavorRule>();
  for (const group of Object.values(config)) {
    for (const [key, entry] of Object.entries(group)) {
      if (isFlavorRule(entry)) hidden.set(key, entry);
    }
  }
  for (const [key, rule] of hidden) {
    if ("deriveFrom" in rule && (!allKeySet.has(rule.deriveFrom) || hidden.has(rule.deriveFrom))) {
      throw new Error(`Hidden flavor ${key} must derive from a visible canonical flavor: ${rule.deriveFrom}`);
    }
  }

  const visible = new Set(allKeys.filter(key => !hidden.has(key) && (tactical || !tacticalFlavorNameSet.has(key))));
  const names = new Map<string, string>();
  const keys = new Map<string, string>();
  const descriptions: Record<string, Record<string, string>> = {};
  const rows: { Category: string; Name: string; Description: string }[] = [];
  for (const [Category, group] of Object.entries(config)) {
    for (const [key, entry] of Object.entries(group)) {
      if (isFlavorRule(entry) || !visible.has(key)) continue;
      const label = typeof entry === "string" || Array.isArray(entry) ? entry :
        Object.entries(entry.whenPresent).find(([required]) => visible.has(required))?.[1] ?? entry.default;
      const [Name, Description] = typeof label === "string" ? [key, label] : label;
      if (keys.has(Name) || names.has(key)) throw new Error("Duplicate flavor: " + Name);
      keys.set(Name, key);
      names.set(key, Name);
      (descriptions[Category] ??= {})[Name] = Description;
      rows.push({ Category, Name, Description });
    }
  }

  /** Preserve sparse values, including explicit zero, in catalog order. */
  function grouped(values: Record<string, number>) {
    const groups: Record<string, Record<string, number>> = {};
    for (const { Category, Name } of rows) {
      const key = keys.get(Name)!;
      if (Object.hasOwn(values, key)) (groups[Category] ??= {})[Name] = values[key];
    }
    return groups;
  }

  /** Compute hidden values from effective visible values, defaulting absent sources to 50. */
  function hiddenValues(effective: Record<string, number>): Record<string, number> {
    const values: Record<string, number> = {};
    for (const [key, rule] of hidden) {
      values[key] = "deriveFrom" in rule ? effective[rule.deriveFrom] ?? 50 : 50;
    }
    return values;
  }

  return { rows, keys, names, descriptions, grouped, hidden, hiddenValues };
}
