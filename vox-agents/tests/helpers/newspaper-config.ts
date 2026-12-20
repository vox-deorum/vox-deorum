/** Shared stock editorial catalogue for tests that read it without changing it. */
import type { EditorialConstants } from '../../src/newspaper/editorial/config/constants.js';
import { prepareEditorialExpressions } from '../../src/newspaper/editorial/config/expressions.js';
import { loadEditorialConfig } from '../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig, EditorialTriggerRule } from '../../src/newspaper/editorial/config/schema.js';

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

/**
 * Compile trigger rules the way a check does, in a stock catalogue copy that holds only these rules and no choices.
 * Without constants, no shortcuts, stakes or terms are bound. The copy is not validated, so invalid rules reach the compiler.
 */
export async function compileTriggerRules(triggers: readonly EditorialTriggerRule[], constants?: EditorialConstants) {
  const stock = await stockEditorialConfig();
  const config: EditorialConfig = {
    ...stock,
    constants: constants ?? { ...stock.constants, stakes: {}, shortcuts: {}, terms: {} },
    triggers: [...triggers],
    templates: [], pages: [], designs: [], mastheadRules: [], styles: undefined,
  };
  return prepareEditorialExpressions(config);
}
