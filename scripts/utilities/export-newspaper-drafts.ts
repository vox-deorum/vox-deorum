/** Export saved Writing Desk drafts by base template filename. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDeskDraftsFile, parseDeskDrafts } from '../../vox-agents/src/newspaper/desk/drafts.js';
import { templateDesks } from '../../vox-agents/src/newspaper/editorial/config/load.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const draftsFile = path.join(repositoryRoot, 'vox-agents', defaultDeskDraftsFile);
const defaultOutputDirectory = path.join(repositoryRoot, '.tmp', 'newspaper-drafts');

type DraftVariant = ReturnType<typeof parseDeskDrafts>['variants'][number];
type DraftCandidate = DraftVariant['candidates'][number];

/** Sort strings the same way on every machine. */
function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Group drafts by template source file stem (desk), sorted by template ID then variant ID. */
function groupByDesk(variants: DraftVariant[], desks: ReadonlyMap<string, string>): Map<string, DraftVariant[]> {
  const groupsByDesk = new Map<string, DraftVariant[]>();
  const unmatched = new Set<string>();
  const sorted = variants.toSorted((left, right) =>
    compareIds(left.templateId, right.templateId) || compareIds(left.variantId, right.variantId));
  for (const variant of sorted) {
    const desk = desks.get(variant.templateId);
    if (desk === undefined) {
      unmatched.add(variant.templateId);
      continue;
    }
    const drafts = groupsByDesk.get(desk) ?? [];
    drafts.push(variant);
    groupsByDesk.set(desk, drafts);
  }
  if (unmatched.size)
    throw new Error(`No template source for these draft IDs:\n${[...unmatched].map(id => `  ${id}`).join('\n')}`);
  return groupsByDesk;
}

/** Render one candidate as an article, followed by any draft warnings. */
function renderCandidate(candidate: DraftCandidate): string[] {
  const lines = [`#### ${candidate.headline}`, ''];
  if (candidate.subheadline) lines.push(`Byline: *${candidate.subheadline}*`, '');
  if (candidate.byline) lines.push(`Credit: ${candidate.byline}`, '');
  for (const paragraph of candidate.body) lines.push(paragraph, '');
  if (candidate.warnings.length) lines.push('Warnings:', ...candidate.warnings.map(warning => `- ${warning}`), '');
  return lines;
}

/** Render the drafts of one template source file as Markdown. */
function renderFile(desk: string, groups: DraftVariant[]): string {
  const lines = [`# Newspaper drafts: ${desk}.json`, ''];
  let templateId: string | undefined;
  for (const group of groups) {
    if (group.templateId !== templateId) {
      templateId = group.templateId;
      lines.push(`## ${group.templateId}`, '');
    }
    lines.push(`### ${group.variantId}`, '');
    for (const candidate of group.candidates) lines.push(...renderCandidate(candidate));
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

  const groupsByDesk = groupByDesk(variants, await templateDesks());
  await mkdir(outputDirectory, { recursive: true });
  for (const [desk, drafts] of groupsByDesk)
    await writeFile(path.join(outputDirectory, `${desk}.md`), renderFile(desk, drafts), 'utf8');
  process.stdout.write(`Exported ${groupsByDesk.size} Markdown files to ${outputDirectory}.\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
