/** Shared stock editorial catalogue for tests that read it without changing it. */
import { loadEditorialConfig } from '../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../src/newspaper/editorial/config/schema.js';

let stock: Promise<EditorialConfig> | undefined;

/** Freeze a value and everything it holds, so a test cannot change what later tests read. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Load the stock catalogue once per test file; build changed copies with spreads instead of editing it. */
export function stockEditorialConfig(): Promise<EditorialConfig> {
  return stock ??= loadEditorialConfig().then(deepFreeze);
}
