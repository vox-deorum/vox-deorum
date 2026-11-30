/** Export saved Writing Desk drafts by base template filename. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDeskDraftsFile, parseDeskDrafts } from '../../vox-agents/src/newspaper/desk/drafts.js';
import { readTemplateSources } from '../../vox-agents/src/newspaper/editorial/config/template-sources.js';
import { isRecord } from '../../vox-agents/src/utils/guards.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const draftsFile = path.join(repositoryRoot, 'vox-agents', defaultDeskDraftsFile);
const templatesDirectory = fileURLToPath(new URL('../../vox-agents/newspaper/templates/', import.meta.url));
const defaultOutputDirectory = path.join(repositoryRoot, '.tmp', 'newspaper-drafts');

type DraftVariant = ReturnType<typeof parseDeskDrafts>['variants'][number];
type DraftCandidate = DraftVariant['candidates'][number];

/** Sort strings the same way on every machine. */
function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Read the template sources and map each template ID to its base JSON filename. */
async function templateFileIndex(): Promise<Map<string, string>> {
  const sources = await readTemplateSources(templatesDirectory);
  const index = new Map<string, string>();
  for (const { file, base } of sources) {
    for (const row of base) {
      if (isRecord(row) && typeof row.id === 'string') index.set(row.id, file);
    }
  }
  return index;
}

/** Group drafts by template source filename, sorted by template ID then variant ID. */
function groupByFile(variants: DraftVariant[], templateFiles: ReadonlyMap<string, string>): Map<string, DraftVariant[]> {
  const groupsByFile = new Map<string, DraftVariant[]>();
  const unmatched = new Set<string>();
  const sorted = variants.toSorted((left, right) =>
    compareIds(left.templateId, right.templateId) || compareIds(left.variantId, right.variantId));
  for (const variant of sorted) {
    const file = templateFiles.get(variant.templateId);
    if (file === undefined) {
      unmatched.add(variant.templateId);
      continue;
    }
    const drafts = groupsByFile.get(file) ?? [];
    drafts.push(variant);
    groupsByFile.set(file, drafts);
  }
  if (unmatched.size)
    throw new Error(`No template source for these draft IDs:\n${[...unmatched].map(id => `  ${id}`).join('\n')}`);
  return groupsByFile;
}

/** Render one candidate with its headline, optional lines, paragraphs, model, and warnings. */
function renderCandidate(candidate: DraftCandidate, position: number): string[] {
  const lines = [`#### Candidate ${position}`, '', `Model: ${candidate.model}`, '', `**${candidate.headline}**`, ''];
  if (candidate.subheadline) lines.push(`*${candidate.subheadline}*`, '');
  if (candidate.byline) lines.push(`Byline: ${candidate.byline}`, '');
  for (const paragraph of candidate.body) lines.push(paragraph, '');
  if (candidate.warnings.length) lines.push('Warnings:', ...candidate.warnings.map(warning => `- ${warning}`), '');
  return lines;
}

/** Render one template source file as Markdown. */
function renderFile(file: string, groups: DraftVariant[]): string {
  const lines = [`# Newspaper drafts: ${file}`, ''];
  let templateId: string | undefined;
  for (const group of groups) {
    if (group.templateId !== templateId) {
      templateId = group.templateId;
      lines.push(`## ${group.templateId}`, '');
    }
    lines.push(`### ${group.variantId}`, '');
    for (const [index, candidate] of group.candidates.entries()) lines.push(...renderCandidate(candidate, index + 1));
  }
  return lines.join('\n');
}

/** Read the saved drafts, check every template ID, and write one Markdown file per source. */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const usage = 'Usage: npm run newspaper:export-drafts -- [output-directory]';
  if (args.includes('--help')) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  if (args.length > 1 || args[0]?.startsWith('-')) throw new Error(usage);
  const outputDirectory = path.resolve(args[0] ?? defaultOutputDirectory);

  let raw: string;
  try {
    raw = await readFile(draftsFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    process.stdout.write(`No saved drafts at ${draftsFile}.\n`);
    return;
  }

  const { variants } = parseDeskDrafts(raw);
  if (!variants.length) {
    process.stdout.write(`No saved drafts at ${draftsFile}.\n`);
    return;
  }

  const groupsByFile = groupByFile(variants, await templateFileIndex());
  await mkdir(outputDirectory, { recursive: true });
  for (const [file, drafts] of groupsByFile) {
    const filename = `${file.slice(0, -'.json'.length)}.md`;
    await writeFile(path.join(outputDirectory, filename), renderFile(file, drafts), 'utf8');
  }
  process.stdout.write(`Exported ${groupsByFile.size} Markdown files to ${outputDirectory}.\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
