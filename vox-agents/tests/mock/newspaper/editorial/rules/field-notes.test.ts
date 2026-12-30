import { beforeAll, describe, expect, it } from 'vitest';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { editorialEvidence, runStockCheck } from '../../../../helpers/newspaper-editorial.js';
import { stockRules, storyEvent as event } from '../../../../helpers/newspaper-event-stories.js';

const land = 'land-grab', ruins = 'ancient-ruins-explored', calendar = 'maya-long-count', research = 'our-team-gains-technology';
let config: EditorialConfig;

/** Give the stock stories three other briefs so one more report can make an issue. */
async function check(...events: ReturnType<typeof event>[]) {
  const run = await runStockCheck(editorialEvidence({ events }), config, {
    briefs: 3,
    playerIdentities: {
      0: { name: 'Maya', major: true, teamId: 100 },
      1: { name: 'Brazil', major: true, teamId: 101 },
      2: { name: 'Greece', major: true, teamId: 102 },
    },
  });
  expect(run.choiceErrors).toEqual([]);
  return run;
}

describe('field notes', () => {
  beforeAll(async () => { config = await stockRules([land, ruins, calendar, research]); });

  it('groups a multi-plot land grab by turn and direction and links both owners', async () => {
    const transfer = { FromPlayerID: 1, ToPlayerID: 0, PlotX: 9, PlotY: 2 };
    const run = await check(
      event('StealPlot', transfer),
      event('StealPlot', { ...transfer, PlotX: 10 }, 10, 101),
      event('StealPlot', { ...transfer, FromPlayerID: 0, ToPlayerID: 1 }, 10, 102),
      event('StealPlot', transfer, 9, 99),
    );
    const stories = run.stories(land);
    expect(stories).toHaveLength(3);
    const batch = stories.find(item => JSON.stringify(item).includes('2 plots'));
    // The names can link from the headline or the body, depending on the variant drawn.
    expect([...batch!.headline, ...batch!.body.flat()]).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Brazil', target: { type: 'civilization', civilizationId: '1' } }),
      expect.objectContaining({ text: 'Maya', target: { type: 'civilization', civilizationId: '0' } }),
    ]));
  });

  it('skips land transfers without two distinct known owners', async () => {
    const run = await check(event('StealPlot', { FromPlayerID: 1, ToPlayerID: 1 }),
      event('StealPlot', { FromPlayerID: 0, ToPlayerID: 5 }, 10, 101));
    expect(run.fired(land)).toEqual([]);
  });

  it('can fill the fourth brief with our find without printing the reward key', async () => {
    const GoodyKey = 'GOODY_PRODUCTION';
    const run = await check(event('GoodyHutReceivedBonus', { PlayerID: 0, GoodyKey }),
      event('GoodyHutReceivedBonus', { PlayerID: 1, GoodyKey }, 10, 101));
    expect(run.fired(ruins)).toEqual(['event/100']);
    expect(run.result.status).toBe('published');
    const article = JSON.stringify(run.stories(ruins)[0]);
    expect(article).toContain('supplies');
    expect(article).not.toContain(GoodyKey);
  });

  it('prints a general brief for a custom reward', async () => {
    const run = await check(event('GoodyHutReceivedBonus', { PlayerID: 0, GoodyKey: 'GOODY_CUSTOM' }));
    expect(run.stories(ruins)).toHaveLength(1);
  });

  it('reports a ruins technology once while keeping independent finds and research that turn', async () => {
    const run = await check(
      event('GoodyHutTechResearched', { PlayerID: 0, Tech: 'Writing' }),
      event('TeamTechResearched', { TeamID: 100, Tech: 'Writing', ChangeAmount: 1 }, 10, 101),
      event('GoodyHutReceivedBonus', { PlayerID: 0, GoodyKey: 'GOODY_TECH' }, 10, 102),
      event('GoodyHutReceivedBonus', { PlayerID: 0, GoodyKey: 'GOODY_SCIENCE' }, 10, 103),
      event('TeamTechResearched', { TeamID: 100, Tech: 'Archery', ChangeAmount: 1 }, 10, 104),
    );
    expect(run.fired(ruins)).toEqual(['event/100', 'event/103']);
    expect(run.fired(research)).toEqual(['event/104']);
    expect(JSON.stringify(run.stories(ruins))).toContain('Writing');
  });

  it('marks only our own advance to a new baktun', async () => {
    const cycle = { PlayerID: 0, OldBaktun: 7, CurrentBaktun: 8 };
    const run = await check(event('PlayerEndOfMayaLongCount', cycle),
      event('PlayerEndOfMayaLongCount', { ...cycle, PlayerID: 1 }, 10, 101),
      event('PlayerEndOfMayaLongCount', { ...cycle, CurrentBaktun: 7 }, 10, 102));
    expect(run.fired(calendar)).toEqual(['event/100']);
    expect(run.stories(calendar)[0].tags).toEqual(expect.arrayContaining(['culture', 'domestic']));
  });
});
