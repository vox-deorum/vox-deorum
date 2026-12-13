/** Read which authored conditions admitted the copy the editor could print for a story, without naming stock IDs. */
import type { EditorialCheckResult } from '../../../../../src/newspaper/editorial/check.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';

/**
 * List the distinct template and variant conditions behind every copy that was eligible for a printed article.
 * Copy with no condition adds nothing, so the result names only the distinctions the catalogue drew.
 */
export function eligibleConditions(result: EditorialCheckResult, config: EditorialConfig, articleId: string): string[] {
  const eligible = new Set(result.decision.variantDraws?.[articleId]?.map(option => option.id));
  const conditions = config.templates.flatMap(template => template.variants
    .filter(variant => eligible.has(variant.id))
    .flatMap(variant => [template.when, variant.when].flat()))
    .filter((condition): condition is string => typeof condition === 'string');
  return [...new Set(conditions)];
}
