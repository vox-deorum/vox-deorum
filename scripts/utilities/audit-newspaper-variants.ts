/** Report thin variant pools and unused style tags in the stock newspaper catalogue. */
import { parseArgs } from 'node:util';
import { variantStyleKinds } from '../../vox-agents/src/newspaper/contracts/style.js';
import { loadEditorialConfig } from '../../vox-agents/src/newspaper/editorial/config/load.js';
import type { AuthoredVariant, EditorialConfig } from '../../vox-agents/src/newspaper/editorial/config/schema.js';
import { defaultVariantStyle, resolveVariantStyle } from '../../vox-agents/src/newspaper/editorial/config/styles.js';

type VariantPool = { templateId: string; kind: 'ordinary' | 'merge'; variants: AuthoredVariant[] };

/** Count ordinary and merge pools separately because the editor draws from them separately. */
function auditVariants(config: EditorialConfig, minimumVariants: number) {
  const templates = config.templates.filter(template => template.mode === 'authored')
    .sort((a, b) => a.id.localeCompare(b.id));
  const pools: VariantPool[] = [];
  for (const { id, variants, merge } of templates) {
    if (!merge || variants.length > 0) pools.push({ templateId: id, kind: 'ordinary', variants });
    if (merge) pools.push({ templateId: id, kind: 'merge', variants: merge.variants });
  }
  const counts = pools.map(({ templateId, kind, variants }) => ({ templateId, kind, variantCount: variants.length }));
  const thinPools = counts.filter(pool => pool.variantCount < minimumVariants);
  const variantStyles = pools.flatMap(pool => pool.variants.map(resolveVariantStyle));
  const styles = variantStyleKinds.map(kind => {
    const definitions = config.styles?.[kind] ?? [{ id: defaultVariantStyle[kind] }];
    const tags = definitions.map(({ id }) => ({ id, variantCount: variantStyles.filter(style => style[kind] === id).length }));
    return { kind, missingCount: tags.filter(tag => tag.variantCount === 0).length, tags };
  });
  return {
    minimumVariants,
    templateCount: templates.length,
    variantCount: variantStyles.length,
    thinTemplateCount: new Set(thinPools.map(pool => pool.templateId)).size,
    thinPools,
    pools: counts,
    styles,
  };
}

/** Print coverage gaps and how often every registered style tag appears. */
function markdown(report: ReturnType<typeof auditVariants>): string {
  return [
    '# Stock newspaper variant audit',
    '',
    `${report.templateCount} authored templates, ${report.pools.length} variant pools, ${report.variantCount} variants.`,
    `${report.thinTemplateCount} templates have a pool with fewer than ${report.minimumVariants} variants (${report.thinPools.length} pools).`,
    'Ordinary and merge variants are counted separately. Counts include conditional and unsettled variants.',
    '',
    '| Style kind | Registered tags | Unused tags | Unused IDs |',
    '| --- | ---: | ---: | --- |',
    ...report.styles.map(({ kind, missingCount, tags }) => {
      const unused = tags.filter(tag => tag.variantCount === 0).map(tag => tag.id);
      return `| ${kind} | ${tags.length} | ${missingCount} | ${unused.join(', ') || 'None'} |`;
    }),
    '',
    '| Style kind | Tag | Variants | Share of variants |',
    '| --- | --- | ---: | ---: |',
    ...report.styles.flatMap(({ kind, tags }) => [...tags]
      .sort((a, b) => b.variantCount - a.variantCount || a.id.localeCompare(b.id))
      .map(({ id, variantCount }) => {
        const percentage = report.variantCount ? 100 * variantCount / report.variantCount : 0;
        return `| ${kind} | ${id} | ${variantCount} | ${percentage.toFixed(1)}% |`;
      })),
    ...(report.thinPools.length ? [
      '',
      '| Template | Pool | Variants |',
      '| --- | --- | ---: |',
      ...report.thinPools.map(({ templateId, kind, variantCount }) => `| ${templateId} | ${kind} | ${variantCount} |`),
    ] : []),
  ].join('\n');
}

const { values } = parseArgs({
  options: { json: { type: 'boolean' }, 'min-variants': { type: 'string', default: '3' } },
});
const minimumVariants = Number(values['min-variants']);
if (!Number.isSafeInteger(minimumVariants) || minimumVariants < 1)
  throw new Error('--min-variants must be a positive integer.');

const report = auditVariants(await loadEditorialConfig(), minimumVariants);
process.stdout.write(`${values.json ? JSON.stringify(report, null, 2) : markdown(report)}\n`);
