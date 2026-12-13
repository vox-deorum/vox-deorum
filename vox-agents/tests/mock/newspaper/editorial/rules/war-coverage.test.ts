import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { IssueItem } from '../../../../../src/newspaper/contracts/issue.js';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';
import { parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { context, evidence, event, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { editionBriefTemplate, withEditionBriefs } from '../../../../helpers/newspaper-briefs.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { playerIdentitiesFrom } from '../../../../helpers/newspaper-editorial.js';

interface Attack { player: number; ally?: number; turn?: number }
interface WarFixture { active?: number[]; ongoing?: number[]; defensiveAlly?: number; pactDefender?: number; vassal?: number; hiddenNames?: number[] }

/** The declaration rules and the roundups that compete for or absorb their stories. */
const warRules = ['war-involving-us', 'incoming-war-wave', 'war-on-three-fronts', 'city-state-declarations',
  'vassals-join-war', 'ally-joins-our-war', 'war-with-unknown-power'];

let stock: EditorialConfig;
beforeAll(async () => {
  const full = await stockEditorialConfig();
  stock = { ...full,
    triggers: full.triggers.filter(rule => warRules.includes(rule.id)),
    templates: full.templates.filter(template => template.triggers.some(id => warRules.includes(id))) };
});

/** Reproduce the visible summaries and native calls for declarations and their joining city-states. */
function declarations(attacks: Attack[], options: WarFixture): NewspaperEvidence {
  const { active, ongoing = [], defensiveAlly, pactDefender, vassal } = options;
  const calls: NewspaperEvidence['events'] = [];
  const history = [snapshot(0, 8, [
    ...attacks.map(({ player }) => relationship(player)),
    ...ongoing.map(player => relationship(player, 'war')),
  ])];
  for (const { player, ally, turn = 10 } of attacks) {
    calls.push(event('DeclareWar', calls.length + 1, turn, player, 0, { IsAggressor: true }));
    if (ally !== undefined) {
      history.push(snapshot(ally, turn - 1, [relationship(0)], { majorAllyPlayerID: player }));
      calls.push(event('DeclareWar', calls.length + 1, turn, ally, 0, { IsAggressor: false }));
    }
    if (player === attacks[0].player && defensiveAlly !== undefined) {
      history.push(snapshot(defensiveAlly, turn - 1, [relationship(player)], { majorAllyPlayerID: 0 }));
      calls.push(event('DeclareWar', calls.length + 1, turn, defensiveAlly, player, { IsAggressor: false }));
    }
    if (player === attacks[0].player && pactDefender !== undefined) {
      history.push(snapshot(pactDefender, turn - 1, [relationship(0, 'peace', { defensivePact: true })]));
      calls.push(event('DeclareWar', calls.length + 1, turn, pactDefender, player, { IsAggressor: false }));
    }
    if (player === attacks[0].player && vassal !== undefined) {
      history.push(snapshot(player, turn - 1, [relationship(vassal, 'peace', { vassal: 'voluntary' })]));
      calls.push(event('DeclareWar', calls.length + 1, turn, vassal, 0, { IsAggressor: false }));
    }
  }
  if (active) history.push(snapshot(0, 10, active.map(player => relationship(player, 'war'))));
  const input = evidence(calls, history, 10, 8);
  const visible = input.players.map(row => ({ ...row, source: { ...row.source, turn: 0, createdAt: 0 } }));
  const summaries = history.map(({ subjectID, source }) => ({ subjectID, source, values: {} }));
  input.players = input.players.map(row => summaries.find(item =>
    item.subjectID === row.subjectID && item.source.turn === 10) ?? row);
  input.history = { fromTurn: -1, baseline: { cities: [], players: [] },
    snapshots: { cities: [], players: [...visible, ...summaries] }, events: calls, gaps: [] };
  return input;
}

/** Run the stock war catalogue through the same editorial check as replay. */
function check(attacks: Attack[], options: WarFixture = {}, catalogue = stock, briefs = 4) {
  const { evidence, config } = withEditionBriefs(declarations(attacks, options), catalogue, briefs);
  const identities = playerIdentitiesFrom(context);
  for (const id of options.hiddenNames ?? []) identities[id] = { ...identities[id], name: undefined };
  const facts = buildNewspaperFacts(evidence, { playerIdentities: identities });
  return runEditorialCheck({
    campaignId: 'fixture', timelineId: 'war-coverage', receiver: { playerId: 0, label: 'France' },
    evidence, facts, config, context, speedMultiplier: 1, state: createInitialPublicationState(),
  });
}

/** Read the text on the page rather than pinning a variant's phrasing. */
function articleText(item: IssueItem): string {
  return [item.headline, item.subheadline ?? [], ...item.body].flat().map(node => node.text).join(' ');
}

/** Read a bound value for a declaration that qualified for coverage. */
function declarationValue(result: Awaited<ReturnType<typeof check>>, subject: string, name: string) {
  const declaration = result.decision.triggerAudit.find(entry => entry.rule === 'war-involving-us')
    ?.subjects.find(entry => entry.subject === subject);
  expect(declaration?.outcome).toBe('fired');
  return declaration?.expressions.find(entry => entry.field === `values.${name}`)?.value;
}

describe('newspaper declaration coverage', () => {
  it('should lead a full breaking front with one story that covers five declarations', async () => {
    const result = await check([{ player: 1, ally: 10 }, { player: 2, ally: 11 }, { player: 3 }, { player: 4 }, { player: 5 }]);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    expect(result.issue.items).toHaveLength(5);
    const front = result.issue.pages[0];
    expect(front.layout).toBe('breaking');
    expect(front.itemIds).toHaveLength(5);
    const article = result.issue.items.find(item => item.id === front.itemIds[0])!;
    for (const name of ['Brazil', 'India', 'Iroquois', 'Byzantium', 'Zulu', 'Geneva', 'Sidon'])
      expect(articleText(article)).toContain(name);
    const covered = result.decision.candidateScores.filter(candidate => candidate.mergedInto);
    expect(covered).toHaveLength(5);
    expect(new Set(covered.map(candidate => candidate.mergedInto)).size).toBe(1);
    const record = result.state.issues[0].items.find(item => item.id === article.id)!;
    expect(record.ruleIds).toContain('incoming-war-wave');
    expect(record.sources.filter(row => row.table === 'GameEvents').map(row => row.id))
      .toEqual(expect.arrayContaining([1, 2, 3, 4, 5, 6, 7]));
  });

  it('should skip the issue when only three declaration stories are ready', async () => {
    const result = await check([{ player: 1 }, { player: 2 }, { player: 3 }], {}, stock, 0);
    expect(result.status).toBe('skipped');
    expect(result.state.issues).toHaveLength(0);
  });

  it('should not count an unnamed attacker toward a declaration roundup', async () => {
    const result = await check([{ player: 1 }, { player: 2 }, { player: 3 }],
      { active: [1, 2, 3], hiddenNames: [3] });
    expect(result.status).toBe('published');
    const items = result.state.issues[0].items.filter(item => item.ruleIds?.includes('war-involving-us'));
    expect(items).toHaveLength(2);
    expect(items.every(item => !item.ruleIds?.some(id => id === 'incoming-war-wave' || id === 'war-on-three-fronts'))).toBe(true);
  });

  it('should publish separate declarations and bind only their own named hostile allies', async () => {
    const result = await check([{ player: 1, ally: 10 }, { player: 2, ally: 11 }],
      { defensiveAlly: 12, hiddenNames: [11] }, stock, 3);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const brazil = 'incident/war/10/1';
    const india = 'incident/war/10/4';
    const stories = result.state.issues[0].items.filter(item => !item.templateIds.includes(editionBriefTemplate.id));
    expect(stories).toHaveLength(2);
    expect(stories.map(story => story.subject)).toEqual(expect.arrayContaining([brazil, india]));
    const brazilAllies = declarationValue(result, brazil, 'hostileAllies');
    expect(brazilAllies).toContain('Geneva');
    expect(brazilAllies).not.toMatch(/Riga|Sidon/);
    expect(declarationValue(result, india, 'hostileAllies')).toBe('');
  });

  it('should bind the defensive pact partner when the declaration wins the slot', async () => {
    const result = await check([{ player: 1 }], { pactDefender: 2 });
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const record = result.state.issues[0].items.find(item => item.ruleIds?.includes('war-involving-us'));
    const subject = 'incident/war/10/1';
    expect(record?.subject).toBe(subject);
    expect(declarationValue(result, subject, 'pactAllies')).toContain('India');
  });

  it('should use the fronts lead for two new wars and an existing enemy', async () => {
    const result = await check([{ player: 1, ally: 10 }, { player: 2, ally: 11 }],
      { active: [1, 2, 4], ongoing: [4] });
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const lead = result.issue.pages[0].itemIds[0];
    const record = result.state.issues[0].items.find(item => item.id === lead)!;
    expect(record.ruleIds).toContain('war-on-three-fronts');
    expect(record.ruleIds).toContain('war-involving-us');
    const article = result.issue.items.find(item => item.id === lead)!;
    expect(articleText(article)).toMatch(/Brazil/);
    expect(articleText(article)).toMatch(/India/);
    expect(articleText(article)).toMatch(/Byzantium/);
    expect(articleText(article)).toContain('Geneva');
    expect(articleText(article)).toContain('Sidon');
    expect(result.issue.pages[0].layout).toBe('breaking');
  });

  it('should fold a vassal account into the attack it joined, keeping the attacker\'s city-state ally', async () => {
    // Fixture copy replaces the stock vassal account and roundup prose, keeping the stock rules and merge match.
    // The vassal account weighs enough to win a story slot of its own before the roundup absorbs it.
    const config = await parseEditorialConfig({ ...stock, templates: stock.templates.map(template => {
      if (template.triggers.includes('vassals-join-war') && !template.merge) return { ...template, weight: { base: 50 },
        variants: [{ id: 'fixture-vassal-account', headline: '{{initiator}} brings a vassal to war', body: ['A vassal follows {{initiator}}.'] }] };
      if (template.triggers.includes('incoming-war-wave') && template.merge) return { ...template,
        merge: { ...template.merge, variants: [{ id: 'fixture-roundup', headline: 'Declarations from {{merge.values.attackers}}',
          body: ['The roundup lists the allies.{{merge.values.allies}}'] }] } };
      return template;
    }) });
    const result = await check([{ player: 1, ally: 10 }, { player: 2 }, { player: 3 }], { vassal: 5 }, config);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const leadId = result.issue.pages[0].itemIds[0];
    const lead = result.state.issues[0].items.find(item => item.id === leadId)!;
    expect(lead.ruleIds).toEqual(expect.arrayContaining(['incoming-war-wave', 'vassals-join-war', 'war-involving-us']));
    // Event 2 is Geneva joining Brazil's attack and event 3 is Zulu joining as Brazil's vassal.
    expect(lead.sources.filter(row => row.table === 'GameEvents').map(row => row.id))
      .toEqual(expect.arrayContaining([1, 2, 3]));
    // The vassal account was its own story until the roundup absorbed it, and the roundup still prints Geneva.
    expect(result.decision.coverage?.candidates).toContainEqual(expect.objectContaining({
      rules: expect.arrayContaining(['vassals-join-war']), outcome: 'merged' }));
    expect(articleText(result.issue.items.find(item => item.id === leadId)!)).toContain('Geneva');
  });

  it('should group independent city-state declarations on the same turn without absorbing major powers', async () => {
    const result = await check([{ player: 1 }, { player: 10 }, { player: 11 }, { player: 12, turn: 9 }]);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const records = result.state.issues[0].items.filter(item => item.ruleIds?.includes('war-involving-us'));
    const roundup = records.find(item => item.ruleIds?.includes('city-state-declarations'));
    expect(records).toHaveLength(3);
    const text = articleText(result.issue.items.find(item => item.id === roundup?.id)!);
    expect(text).toContain('Geneva');
    expect(text).toContain('Sidon');
    expect(text).not.toMatch(/Brazil|Riga/);
  });

  it('should keep declarations on different turns and independent city-state attacks separate', async () => {
    const result = await check([{ player: 1, turn: 9 }, { player: 2 }, { player: 3 }, { player: 10 }], {}, stock, 1);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    expect(result.state.issues[0].items.filter(item => !item.templateIds.includes(editionBriefTemplate.id))).toHaveLength(4);
    expect(result.decision.candidateScores.some(candidate => candidate.mergedInto)).toBe(false);
  });
});
