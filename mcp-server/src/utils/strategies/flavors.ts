import type { FlavorConfig } from "./loader.js";
import { tacticalFlavorNameSet } from "./tactical-flavors.js";

/** Canonical columns include hidden flavors for complete game snapshots. */
export function flavorKeys(config: FlavorConfig): string[] {
  return Object.values(config).flatMap(group => Object.keys(group));
}

/** Resolve visibility first so rules can refer to later entries by their original names. */
export function resolveFlavors(config: FlavorConfig, tactical: boolean) {
  const visible = new Set(flavorKeys(config).filter(key => tactical || !tacticalFlavorNameSet.has(key)));
  const names = new Map<string, string>();
  const keys = new Map<string, string>();
  const descriptions: Record<string, Record<string, string>> = {};
  const rows: { Category: string; Name: string; Description: string }[] = [];
  for (const [Category, group] of Object.entries(config)) {
    for (const [key, entry] of Object.entries(group)) {
      if (!visible.has(key)) continue;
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

  return { rows, keys, names, descriptions, grouped };
}
