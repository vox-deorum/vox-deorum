/** Expand shared values in an authored trigger file before catalogue validation. */
import { z } from 'zod';
import { isRecord } from '../../../utils/guards.js';
import { editorialValueNameSchema } from './constants.js';
import { expressionSchema } from './layouts.js';

const valuesSchema = z.record(editorialValueNameSchema, expressionSchema);
const triggerFileSchema = z.strictObject({
  valueGroups: z.record(z.string().min(1), valuesSchema),
  rules: z.array(z.unknown()),
});

/** Resolve file-local groups so rules, overlays, and saved replays use ordinary values. */
export function resolveTriggerFile(value: unknown, file: string): unknown[] {
  if (Array.isArray(value)) return value;
  const parsed = triggerFileSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Invalid trigger file ${file}: ${z.prettifyError(parsed.error)}`);
  const { valueGroups, rules } = parsed.data;
  return rules.map((entry, index) => {
    if (!isRecord(entry) || !Object.hasOwn(entry, 'useValues')) return entry;
    const { useValues, values, ...rule } = entry;
    if (typeof useValues !== 'string' || !Object.hasOwn(valueGroups, useValues))
      throw new Error(`Unknown value group ${JSON.stringify(useValues)} in ${file}, rule ${rule.id ?? index + 1}.`);
    return { ...rule, values: { ...valueGroups[useValues], ...valuesSchema.optional().parse(values) } };
  });
}
