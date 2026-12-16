import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { ReceiverQuestTerm } from '../../../../../../mcp-server/dist/newspaper/evidence/quest-deadlines.js';
import { getEditorialExpressions } from '../../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { evaluateTriggerRules } from '../../../../../src/newspaper/editorial/rules/evaluate.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { expectStory, runStockCheck } from '../../../../helpers/newspaper-editorial.js';

const approaching = 'city-state-quest-deadline-approaching';
const observed = 'city-state-timed-quest-observed';
const disappeared = 'city-state-quest-countdown-disappeared';
const cityState = 10;

let config: EditorialConfig;
let compiled: Awaited<ReturnType<typeof getEditorialExpressions>>;

const playerIdentities = {
  0: { name: 'France', major: true, teamId: 100 },
  [cityState]: { name: 'Geneva', major: false, teamId: 110 },
};

type CheckResult = Awaited<ReturnType<typeof evaluateTriggerRules>>;

interface RunInput {
  turn?: number;
  previous?: number;
  deadlines?: number[];
  priorDeadlines?: number[];
  terms?: ReceiverQuestTerm[];
  priorTerms?: ReceiverQuestTerm[];
  /** Keep a prior reading with no quest facts, as an older recording row gives. */
  priorUnknown?: boolean;
  observedTurn?: number;
  cityStateNamed?: boolean;
  repeatState?: CheckResult['repeatState'];
}

/** Build one readable national summary row, optionally carrying absolute quest deadlines. */
function snapshot(player: number, turn: number, deadlines?: number[], terms?: ReceiverQuestTerm[]): NewspaperSnapshot {
  return {
    subjectID: player,
    source: { table: 'PlayerSummaries', id: turn * 100 + player, turn, createdAt: turn * 1000 + player },
    values: deadlines === undefined ? {} : { QuestDeadlines: deadlines, ...(terms ? { QuestTerms: terms } : {}) },
  };
}

/** Build the receiver's current and prior city-state readings. */
function questEvidence(input: RunInput): NewspaperEvidence {
  const turn = input.turn ?? 20;
  const previous = input.previous ?? 18;
  const current = snapshot(cityState, input.observedTurn ?? turn, input.deadlines, input.terms);
  const prior = input.priorDeadlines === undefined && !input.priorUnknown
    ? undefined : snapshot(cityState, previous, input.priorDeadlines, input.priorTerms);
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: previous, cutoffTurn: turn, historyFromTurn: -1 },
    players: [snapshot(0, turn), current],
    cities: [],
    comparisons: { players: [], cities: [] },
    events: [],
    history: {
      fromTurn: -1,
      baseline: { players: [], cities: [] },
      snapshots: { players: prior ? [prior] : [], cities: [] },
      events: [],
      gaps: [],
    },
  };
}

/** Evaluate the stock quest rules against a controlled receiver snapshot and history. */
async function run(input: RunInput = {}) {
  const facts = buildNewspaperFacts(questEvidence(input), { playerIdentities: input.cityStateNamed === false
    ? { ...playerIdentities, [cityState]: { ...playerIdentities[cityState], name: undefined } }
    : playerIdentities });
  return evaluateTriggerRules({
    rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1, repeatState: input.repeatState,
  });
}

/** List the subject keys that actually qualified for one rule. */
function fired(result: CheckResult, rule: string): string[] {
  return result.audit.find(entry => entry.rule === rule)?.subjects
    .filter(subject => subject.outcome === 'fired').map(subject => subject.subject) ?? [];
}

/** Read the development produced by one rule, if any. */
function development(result: CheckResult, rule: string) {
  return result.developments.find(entry => entry.definitionId === rule);
}

/** Publish the quest stories through the editor and return the printed text of one rule's story. */
async function printed(input: RunInput, rule: string): Promise<string> {
  const check = await runStockCheck(questEvidence(input), config, { playerIdentities });
  const { item } = expectStory(check, rule, ['Geneva']);
  return [item.headline, item.subheadline ?? [], ...item.body].flat().map(node => node.text).join('');
}

const resourceQuest: ReceiverQuestTerm = {
  deadline: 22, type: 'Connect a resource', condition: 'Connect Porcelain to your trade network.',
  reward: '27 Influence, 114 Gold',
};

describe('stock city-state quest deadlines', () => {
  beforeAll(async () => {
    const stock = await stockEditorialConfig();
    const ids = [approaching, observed, disappeared];
    config = { ...stock,
      triggers: stock.triggers.filter(rule => ids.includes(rule.id)),
      templates: stock.templates.filter(template => template.triggers.some(id => ids.includes(id))) };
    compiled = await getEditorialExpressions(config);
  });

  it('should still print the nearest approaching deadline when the terms are unavailable', async () => {
    const input = { deadlines: [22, 24], priorDeadlines: [22, 24] };
    const result = await run(input);
    expect(fired(result, approaching)).toEqual(['player/10']);
    expect(development(result, approaching)).toMatchObject({
      subject: 'player/10', values: { turnsLeft: 2, cityState: 'Geneva' },
    });
    expect(fired(result, observed)).toEqual([]);
    expect(result.audit.find(entry => entry.rule === approaching)?.subjects)
      .toContainEqual(expect.objectContaining({ subject: 'player/0', outcome: 'false' }));
    await printed(input, approaching);
  });

  it('should select the nearest quest terms and print the objective and reward together', async () => {
    const story = await printed({
      deadlines: [22, 23], terms: [
        { deadline: 22, type: 'Build a wonder', condition: 'Build Pyramids.' },
        resourceQuest,
        { deadline: 23, type: 'Build a wonder', condition: 'Build Stonehenge.', reward: '300 Faith' },
      ],
    }, approaching);
    expect(story).toContain(resourceQuest.condition);
    expect(story).toContain('27 Influence');
    expect(story).toContain('114 Gold');
    expect(story).not.toMatch(/Pyramids|Stonehenge|300 Faith/);
  });

  it('should print an objective without implying a reward when a new quest has none recorded', async () => {
    const { reward, ...objective } = resourceQuest;
    const story = await printed({ deadlines: [30], terms: [{ ...objective, deadline: 30 }], priorDeadlines: [] }, observed);
    expect(story).toContain(resourceQuest.condition);
    expect(story).not.toMatch(/\d+\s*(Influence|Gold|Faith|Culture|Science|Food|Production)/i);
  });

  it('should use the prior terms when a deadline goes missing', async () => {
    const story = await printed({
      deadlines: [30], terms: [{ deadline: 30, type: 'Build a wonder', condition: 'Build Pyramids.', reward: '70 Faith' }],
      priorDeadlines: [25], priorTerms: [{ ...resourceQuest, deadline: 25 }],
    }, disappeared);
    expect(story).toContain(resourceQuest.condition);
    expect(story).toContain('114 Gold');
    expect(story).not.toMatch(/Pyramids|70 Faith/);
  });

  it('should not report a shifted deadline as a new or missing listing for the same objective', async () => {
    const result = await run({
      deadlines: [26], terms: [{ ...resourceQuest, deadline: 26 }],
      priorDeadlines: [25], priorTerms: [{ ...resourceQuest, deadline: 25 }],
    });
    expect(fired(result, observed)).toEqual([]);
    expect(fired(result, disappeared)).toEqual([]);
  });

  it('should report a replaced quest even when the new one shares its deadline', async () => {
    const wonderQuest: ReceiverQuestTerm = { deadline: 30, type: 'Build a wonder', condition: 'Build Pyramids.' };
    const result = await run({
      turn: 20, deadlines: [30], terms: [wonderQuest],
      priorDeadlines: [30], priorTerms: [{ ...resourceQuest, deadline: 30 }],
    });
    expect(fired(result, disappeared)).toEqual(['player/10']);
    expect(development(result, disappeared)?.values).toMatchObject({
      previousDeadline: 30, questCondition: resourceQuest.condition,
    });
    expect(fired(result, observed)).toEqual(['player/10']);
    expect(development(result, observed)?.values).toMatchObject({
      questDeadline: 30, questCondition: wonderQuest.condition,
    });
  });

  it('should report no new or vanished quest when the prior row is an older one without quest facts', async () => {
    const result = await run({ deadlines: [30], terms: [{ ...resourceQuest, deadline: 30 }], priorUnknown: true });
    expect(fired(result, observed)).toEqual([]);
    expect(fired(result, disappeared)).toEqual([]);
  });

  it('should reject a deadline report from a stale observation', async () => {
    const result = await run({ deadlines: [22], observedTurn: 18 });
    expect(fired(result, approaching)).toEqual([]);
    expect(fired(result, observed)).toEqual([]);
  });

  it('should skip quest stories when the city-state has no visible name', async () => {
    const observations = { deadlines: [22, 30], priorDeadlines: [25] };
    const named = await run(observations);
    const unnamed = await run({ ...observations, cityStateNamed: false });

    for (const rule of [approaching, observed, disappeared]) {
      expect(fired(named, rule)).toEqual(['player/10']);
      expect(fired(unnamed, rule)).toEqual([]);
    }
  });

  it('should not treat a deadline beyond the reminder range as approaching', async () => {
    const result = await run({ deadlines: [25], priorDeadlines: [25] });
    expect(fired(result, approaching)).toEqual([]);
  });

  it('should report a newly observed distant deadline when the prior snapshot proves it is new', async () => {
    const result = await run({ deadlines: [30], priorDeadlines: [] });
    expect(fired(result, approaching)).toEqual([]);
    expect(fired(result, observed)).toEqual(['player/10']);
    expect(development(result, observed)).toMatchObject({
      subject: 'player/10', values: { turnsLeft: 10, cityState: 'Geneva' },
    });
  });

  it.each([
    ['no prior city-state snapshot', undefined],
    ['a prior snapshot that already listed it', [30]],
  ])('should not call a deadline new with %s', async (_name, priorDeadlines) => {
    const result = await run({ deadlines: [30], priorDeadlines });
    expect(fired(result, observed)).toEqual([]);
    expect(result.audit.find(entry => entry.rule === observed)?.subjects)
      .toContainEqual(expect.objectContaining({ subject: 'player/10', outcome: 'false' }));
  });

  it('should report an estimated future deadline that a fresh tooltip no longer lists', async () => {
    const result = await run({ deadlines: [], priorDeadlines: [25] });
    expect(fired(result, disappeared)).toEqual(['player/10']);
    const entry = development(result, disappeared);
    expect(entry?.values).toMatchObject({ cityState: 'Geneva', previousDeadline: 25 });
    expect(entry?.sources.map(source => source.turn)).toEqual(expect.arrayContaining([18, 20]));
  });

  it.each([
    { priorDeadlines: [19, 20], deadlines: [] },
    { priorDeadlines: [25] },
    { priorDeadlines: [25], deadlines: [], previous: 19, observedTurn: 19 },
    { priorDeadlines: [25], deadlines: [], observedTurn: 18 },
    { priorDeadlines: [25], deadlines: [25] },
  ])('should not infer a missing future countdown from $priorDeadlines and $deadlines without two fresh comparable readings', async input => {
    expect(fired(await run(input), disappeared)).toEqual([]);
  });

  it('should avoid repeating an approaching deadline on the next consecutive check', async () => {
    const first = await run({ deadlines: [22] });
    expect(fired(first, approaching)).toEqual(['player/10']);
    const second = await run({ turn: 21, previous: 20, deadlines: [22], repeatState: first.repeatState });
    expect(fired(second, approaching)).toEqual([]);
    expect(second.audit.find(entry => entry.rule === approaching)?.subjects)
      .toContainEqual(expect.objectContaining({ subject: 'player/10', outcome: 'repeat' }));
  });
});
