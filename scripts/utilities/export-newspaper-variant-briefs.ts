/** Export the facts needed to plan placeholder variants for thin stock pools. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { variantStyleKinds, type VariantStyle } from '../../vox-agents/src/newspaper/contracts/style.js';
import { deskVariantRevision, readDeskCatalogue, type DeskCatalogue, type DeskTemplate } from '../../vox-agents/src/newspaper/desk/catalogue.js';
import { templateVariables } from '../../vox-agents/src/newspaper/desk/variables.js';
import { loadEditorialConfig } from '../../vox-agents/src/newspaper/editorial/config/load.js';
import type { AuthoredVariant, EditorialConfig, EditorialTemplate } from '../../vox-agents/src/newspaper/editorial/config/schema.js';
import { resolveVariantStyle } from '../../vox-agents/src/newspaper/editorial/config/styles.js';
import { readTemplateSources } from '../../vox-agents/src/newspaper/editorial/config/template-sources.js';
import { isRecord } from '../../vox-agents/src/utils/guards.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const defaultOutputDirectory = path.join(repositoryRoot, '.tmp', 'newspaper-variant-briefs');

type VariantPool = {
  template: EditorialTemplate;
  kind: 'ordinary' | 'merge';
  variants: AuthoredVariant[];
};

/** Count the same authored pools as the variant audit, including companion variants. */
function variantPools(config: EditorialConfig): VariantPool[] {
  const pools: VariantPool[] = [];
  for (const template of config.templates.toSorted((a, b) => a.id.localeCompare(b.id))) {
    if (template.mode !== 'authored') continue;
    if (!template.merge || template.variants.length > 0)
      pools.push({ template, kind: 'ordinary', variants: template.variants });
    if (template.merge) pools.push({ template, kind: 'merge', variants: template.merge.variants });
  }
  return pools;
}

/** Map template IDs to the base files workers will edit. */
async function templateFileIndex(directory: string): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  for (const { file, base } of await readTemplateSources(path.join(directory, 'templates'))) {
    for (const row of base) {
      if (isRecord(row) && typeof row.id === 'string') index.set(row.id, file);
    }
  }
  return index;
}

/** Keep expressions and guidance in a single Markdown table cell. */
function cell(value: string): string {
  return value.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
}

/** Render placeholders for this pool, including any links used by its variants. */
function renderPlaceholders(template: DeskTemplate, catalogue: DeskCatalogue, mergeValues: string[]): string[] {
  const computedNames = new Set(mergeValues.map(name => `merge.values.${name}`));
  const variables = templateVariables(template, catalogue).filter(variable => !computedNames.has(variable.name));
  const links = new Set(template.variants.flatMap(variant => variant.links.map(link => link.placeholder)));
  /** Format a placeholder with its source and printed form from the Writing Desk. */
  const describe = ({ name, source, prints }: (typeof variables)[number]) => `- \`{{${name}}}\`: ${source} (prints ${prints}).`;
  // A placeholder seen only in a sibling can depend on that sibling's conditions.
  const reliable = variables.filter(variable => !variable.mayBeEmpty && variable.group !== 'sibling').map(describe);
  const maybeEmpty = variables.filter(variable => variable.mayBeEmpty || variable.group === 'sibling').map(describe);
  const keptLinks = variables.filter(variable => variable.keep || variable.group === 'link' || links.has(variable.name)).map(describe);
  return [
    '### Reliable placeholders',
    '',
    ...(reliable.length ? reliable : ['None.']),
    '',
    '### Possibly empty placeholders',
    '',
    ...(maybeEmpty.length ? maybeEmpty : ['None.']),
    '',
    '### Links to keep',
    '',
    ...(keptLinks.length ? keptLinks : ['None.']),
    '',
  ];
}

/** Describe one thin pool and leave a table for the parent agent's plan. */
function renderPool(pool: VariantPool, file: string, deskTemplate: DeskTemplate | undefined,
  catalogue: DeskCatalogue, minimumVariants: number): string[] {
  const { template, kind, variants } = pool;
  const merge = kind === 'merge' ? template.merge : undefined;
  const otherVariants = kind === 'merge' ? template.variants : template.merge?.variants;
  const triggerSummary = deskTemplate?.triggerSummary ?? template.triggerSummary ?? template.triggers.map(id =>
    catalogue.triggers.find(trigger => trigger.id === id)?.summary ?? id.replaceAll('-', ' ')).join(' ');
  const poolTemplate: DeskTemplate = {
    ...template, file, triggerSummary, merge: merge ?? undefined,
    variants: variants.map(variant => ({
      ...variant, text: variant, settled: variant.settled === true, revision: deskVariantRevision(variant),
    })),
  };
  const mergeValues = Object.keys(merge?.values ?? {});
  return [
    `## ${template.id} (${kind})`,
    '',
    `Trigger: ${triggerSummary}`,
    ...(merge ? ['', `Minimum matching stories: ${merge.min}.`] : []),
    '',
    `Append ${minimumVariants - variants.length} missing variants to \`${merge ? 'merge.variants' : 'variants'}\`.`,
    '',
    '### Existing variants',
    '',
    '| Variant id | Voice | Stance | Genre | When (JSON string) |',
    '| --- | --- | --- | --- | --- |',
    ...variants.map(variant => {
      const { voice, stance, genre } = resolveVariantStyle(variant);
      const when = variant.when === undefined ? '' : `\`${cell(JSON.stringify(variant.when))}\``;
      return `| ${variant.id} | ${voice} | ${stance} | ${genre} | ${when} |`;
    }),
    '',
    ...(otherVariants?.length ? [`IDs in the other pool: ${otherVariants.map(({ id }) => `\`${id}\``).join(', ')}.`, ''] : []),
    ...renderPlaceholders(poolTemplate, catalogue, mergeValues),
    ...(merge ? [
      '### Merge values',
      '',
      ...mergeValues.map(name => `- \`${name}\`: \`{{merge.values.${name}}}\``),
      ...(mergeValues.length ? [] : ['None.']),
      '',
    ] : []),
    '### Planned variants',
    '',
    '| Variant id | Voice | Stance | Genre | Copy `when` from |',
    '| --- | --- | --- | --- | --- |',
    '',
  ];
}

/** List registered tags from rarest to most common across all authored pools. */
function renderStyleTags(config: EditorialConfig, styles: VariantStyle[]): string {
  const tags = variantStyleKinds.flatMap(kind => (config.styles?.[kind] ?? []).map(({ id, guidance }) => ({
    kind, id, guidance, count: styles.filter(style => style[kind] === id).length,
  }))).sort((a, b) => a.count - b.count || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return [
    '# Stock newspaper style tags',
    '',
    `Counts across ${styles.length} authored variants, including ordinary and merge pools.`,
    '',
    '| Kind | Tag | Variants | Guidance |',
    '| --- | --- | ---: | --- |',
    ...tags.map(({ kind, id, count, guidance }) => `| ${kind} | ${id} | ${count} | ${cell(guidance ?? '')} |`),
    '',
  ].join('\n');
}

/** Read the stock catalogue and write briefs for pools below the requested floor. */
async function main(): Promise<void> {
  const usage = 'Usage: npm run newspaper:export-variant-briefs -- [output-directory] [--min-variants 5]';
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { help: { type: 'boolean' }, 'min-variants': { type: 'string', default: '5' } },
  });
  if (values.help) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  const minimumVariants = Number(values['min-variants']);
  if (!Number.isSafeInteger(minimumVariants) || minimumVariants < 1)
    throw new Error('--min-variants must be a positive integer.');
  const outputDirectory = path.resolve(positionals[0] ?? defaultOutputDirectory);

  const [config, catalogue] = await Promise.all([loadEditorialConfig(), readDeskCatalogue()]);
  if (!catalogue.available) throw new Error(catalogue.reason ?? 'The Writing Desk catalogue is unavailable.');
  const files = await templateFileIndex(catalogue.directory);
  const deskTemplates = new Map(catalogue.templates.map(template => [template.id, template]));
  const pools = variantPools(config);
  const briefs = new Map<string, string[]>();
  const thinPools = pools.filter(pool => pool.variants.length < minimumVariants);
  for (const pool of thinPools) {
    const { id } = pool.template;
    const file = files.get(id);
    if (file === undefined) throw new Error(`No base template file for ${id}.`);
    const lines = briefs.get(file) ?? [`# Newspaper variant brief: ${file}`, ''];
    lines.push(...renderPool(pool, file, deskTemplates.get(id), catalogue, minimumVariants));
    briefs.set(file, lines);
  }

  await mkdir(outputDirectory, { recursive: true });
  for (const [file, lines] of briefs)
    await writeFile(path.join(outputDirectory, `${path.basename(file, '.json')}.md`), lines.join('\n'), 'utf8');
  const styles = pools.flatMap(pool => pool.variants.map(resolveVariantStyle));
  await writeFile(path.join(outputDirectory, 'style-tags.md'), renderStyleTags(config, styles), 'utf8');
  process.stdout.write(`Exported briefs for ${thinPools.length} pools in ${briefs.size} template files to ${outputDirectory}.\n`);
}

/** Report command failures on stderr with a nonzero exit code. */
main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
