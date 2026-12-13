/** Shared evidence, catalogues and lookups for the probe overlay tests, loaded from the on-disk folder. */
import { fileURLToPath } from 'node:url';
import type {
  NewspaperEvent, NewspaperEvidence, NewspaperSnapshot, NewspaperTacticalZone,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState, type PublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';
import { scaleEditorialConstants } from '../../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions, loadEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { editorialConfigSchema, type EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { renderAuthoredText } from '../../../../../src/newspaper/editorial/presentation/issue.js';
import { evaluateTriggerRules } from '../../../../../src/newspaper/editorial/rules/evaluate.js';
import { matchTemplates } from '../../../../../src/newspaper/editorial/selection/templates.js';
import { uniqueSources } from '../../../../../src/newspaper/editorial/shared/sources.js';
import { withEditionBriefs } from '../../../../helpers/newspaper-briefs.js';
import { evidence as buildEvidence, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';

const probeDirectory = fileURLToPath(new URL('../../../../../newspaper/probes/', import.meta.url));
export const probeTriggerId = 'probe-treasury';
export const probeTemplateId = 'probe-treasury-account';
export const probeDesignId = 'probe-communist-press';

type Inline = PublicationState['issues'][number]['items'][number]['headline'];

let probes: Promise<EditorialConfig> | undefined;

/** Load the probe overlay over the stock catalogue once per test file. */
export function probeConfig(): Promise<EditorialConfig> {
  return probes ??= loadEditorialConfig(probeDirectory);
}

/** Build a validated catalogue variant with only the named probe rules and templates. */
export async function probeCatalogue(triggerIds: string[], templateIds: string[]): Promise<EditorialConfig> {
  const config = await probeConfig();
  return editorialConfigSchema.parse({
    ...config,
    triggers: config.triggers.filter((trigger) => triggerIds.includes(trigger.id)),
    templates: config.templates.filter((template) => templateIds.includes(template.id)),
  });
}

/** Build the catalogue for one probe rule and its account template. */
export function singleProbe(rule: string): Promise<EditorialConfig> {
  return probeCatalogue([rule], [`${rule}-account`]);
}

/** Isolate the design being tested, using Endless Scroll for cases that do not depend on the design. */
export function publicationCatalogue(config: EditorialConfig, designId = 'endless-scroll'): EditorialConfig {
  const design = config.designs.find(entry => entry.id === designId)!;
  return editorialConfigSchema.parse({
    ...config,
    designs: [{ ...design, ...(designId === 'endless-scroll' ? { when: undefined } : {}) }],
    mastheadRules: [],
  });
}

/** Supply dated contact and cover the stock rules' lookback windows. */
export function probeEvidence({
  gold = 0, branch = 'Tradition', events = [], riderX = 10, turn = 10, previous = 5,
  ownCities = [], relationships = [], foreignCityValues = {}, playerValues = {}, tacticalZones,
}: {
  gold?: number; branch?: string; events?: NewspaperEvent[]; riderX?: number;
  turn?: number; previous?: number;
  ownCities?: { name: string; capital?: boolean; unhappiness?: unknown }[];
  relationships?: ReturnType<typeof relationship>[];
  foreignCityValues?: NewspaperSnapshot['values'];
  playerValues?: Record<number, NewspaperSnapshot['values']>;
  tacticalZones?: NewspaperTacticalZone[];
} = {}): NewspaperEvidence {
  const history = [0, 1, 2].map((id) =>
    snapshot(id, relationships.length ? turn : previous, id === 0 ? relationships : []));
  const projected = buildEvidence(events, history, turn, previous);
  for (const row of projected.players) row.source = history.find((entry) => entry.subjectID === row.subjectID)!.source;
  projected.players[0].values = { Gold: gold, PolicyBranches: { [branch]: [] } };
  for (const [id, values] of Object.entries(playerValues))
    Object.assign(projected.players.find((row) => row.subjectID === Number(id))!.values, values);
  projected.cities = [
    ...ownCities.map((city, index) => ({
      subjectID: 100 + index,
      source: { table: 'CityInformations' as const, id: 300 + turn * 10 + index, turn, createdAt: turn * 1000 },
      values: {
        OwnerID: 0, Name: city.name, IsCapital: city.capital ? 1 : 0, X: 0, Y: 0,
        ...(city.unhappiness === undefined ? {} : { UnhappinessSources: city.unhappiness }),
      },
    })),
    { subjectID: 11, source: { table: 'CityInformations', id: 201, turn, createdAt: turn * 1000 },
      values: { OwnerID: 1, Name: 'Persepolis', X: riderX, Y: 0, ...foreignCityValues } },
    { subjectID: 12, source: { table: 'CityInformations', id: 202, turn, createdAt: turn * 1000 },
      values: { OwnerID: 2, Name: 'Attila’s Court', X: 3, Y: 0 } },
  ];
  projected.request.historyFromTurn = -1;
  projected.history = {
    fromTurn: -1,
    baseline: { players: [], cities: [] },
    snapshots: { players: projected.players, cities: projected.cities },
    events,
    gaps: [],
  };
  if (tacticalZones !== undefined) projected.tacticalZones = tacticalZones;
  return projected;
}

/** Find the projected player row for one player. */
export function playerSource(projected: NewspaperEvidence, id: number) {
  return projected.players.find((player) => player.subjectID === id)!.source;
}

/** Build the fact model for projected evidence with the chosen catalogue. */
function buildFacts(projected: NewspaperEvidence, catalogue: EditorialConfig) {
  return buildNewspaperFacts(projected, {
    playerIdentities: {
      0: { name: 'France', major: true, teamId: 100 },
      1: { name: 'Persia', major: true, teamId: 101 },
      2: { name: 'The Huns', major: true, teamId: 102 },
    },
  }, { ideologies: catalogue.constants.types.ideologies });
}

/** Run the editor on projected evidence with unrelated briefs (four by default), so a probe has room to lead. */
export function checkWithBriefs(
  projected: NewspaperEvidence,
  catalogue: EditorialConfig,
  state = createInitialPublicationState(),
  campaignId = 'campaign',
  briefs = 4,
) {
  const { evidence, config } = withEditionBriefs(projected, catalogue, briefs);
  return runEditorialCheck({
    campaignId,
    timelineId: 'probe',
    receiver: { playerId: 0, label: 'France' },
    evidence,
    facts: buildFacts(evidence, config),
    speedMultiplier: 1,
    state,
    config,
  });
}

/** Inspect trigger and template behavior before the editor tries to fill a layout. */
export async function inspect(projected: NewspaperEvidence, config: EditorialConfig) {
  const facts = buildFacts(projected, config);
  const compiled = await getEditorialExpressions(config);
  const rules = await evaluateTriggerRules({
    rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1,
  });
  const candidates = await matchTemplates(rules.developments, config, compiled, {
    facts, constants: scaleEditorialConstants(config.constants, 1),
  });
  return { decision: { triggerAudit: rules.audit }, developments: rules.developments, candidates };
}

/** Find and render one eligible prose variant of a named probe candidate. */
export function candidateArticle(result: Awaited<ReturnType<typeof inspect>>, templateId: string) {
  const candidate = result.candidates.find((story) => story.templateIds.includes(templateId));
  if (!candidate) return undefined;
  const [variant] = candidate.variants;
  /** Render one authored passage against the evidence supplied to the template. */
  const render = (passage: string | undefined) =>
    passage ? renderAuthoredText(passage, candidate.values, variant, candidate.names) : undefined;
  return {
    ...candidate,
    variant: variant.id,
    sources: uniqueSources([...candidate.sources, ...candidate.variantSources[variant.id]]),
    headline: render(variant.headline),
    subheadline: render(variant.subheadline),
    byline: render(variant.byline),
    body: variant.body.map(render),
  };
}

/** Supply a projected event on a date when the actors were already known. */
export function probeEvent(
  type: string,
  values: NewspaperEvent['values'],
  id = 101,
  turn = 8,
  reportTurn?: number,
): NewspaperEvent {
  return {
    type,
    values,
    source: { table: 'GameEvents', id, turn, createdAt: 8000 },
    ...(reportTurn === undefined ? {} : { reportTurn }),
  };
}

/** Record prior issues without articles, for press counts and the last issue turn. */
export function pastIssues(count: number, turn = 1): PublicationState {
  return {
    ...createInitialPublicationState(),
    issues: Array.from({ length: count }, (_, index) => ({
      issueId: `issue/${index + 1}`, turn, items: [],
    })),
  };
}

/** Record one prior issue so press.lastIssueTurn and the check cursor agree. */
export function lastIssueState(turn: number): PublicationState {
  return { ...pastIssues(1, turn), lastCheckTurn: turn };
}

/** Find the audit entry for one rule and subject. */
export function auditSubject(
  result: { decision: { triggerAudit: Awaited<ReturnType<typeof inspect>>['decision']['triggerAudit'] } },
  ruleId: string,
  subject: string,
) {
  return result.decision.triggerAudit
    .find((audit) => audit.rule === ruleId)
    ?.subjects.find((entry) => entry.subject === subject);
}

/** Find one audited expression value for a rule and subject. */
export function auditValue(
  result: Parameters<typeof auditSubject>[0],
  ruleId: string,
  subject: string,
  field: string,
) {
  return auditSubject(result, ruleId, subject)?.expressions.find((entry) => entry.field === field);
}

/** Find the printed issue item for a published record. */
export function issueItem(result: Awaited<ReturnType<typeof checkWithBriefs>>, itemId: string) {
  return result.status === 'published' ? result.issue.items.find((item) => item.id === itemId) : undefined;
}

/** Find the published record for one template. */
export function publishedItem(state: PublicationState, templateId: string) {
  return state.issues.flatMap((issue) => issue.items).find((item) => item.templateIds.includes(templateId));
}

/** Read inline text as plain text, including absent optional fields. */
export function headlineText(text: Inline | undefined) {
  return (text ?? []).map((node) => 'text' in node ? node.text : '').join('');
}

/** Add rules to a catalogue so a test can read facts through public rule evaluation. */
export function withRules(config: EditorialConfig, rules: object[]): EditorialConfig {
  return editorialConfigSchema.parse({ ...config, triggers: [...config.triggers, ...rules] });
}

export { relationship };
