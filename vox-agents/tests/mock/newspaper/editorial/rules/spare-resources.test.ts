import { expect, it } from 'vitest';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { context, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { playerIdentitiesFrom, runStockCheck } from '../../../../helpers/newspaper-editorial.js';
import { check, evidence, fired, player, records, type StoryResult } from '../../../../helpers/newspaper-rule-stories.js';

const rule = 'spare-resources';
type Stock = Record<string, number | string>;

/** Give France and a met partner simultaneous stock readings. */
function market(ours: Stock, theirs: Stock, happiness = 50, turn = 20, partner = 1) {
  const other = player(partner, turn, { Resources: theirs });
  other.access = { level: 'rumor', source: 'met' };
  return evidence({ to: turn, from: turn - 5,
    players: [player(0, turn, { Resources: ours, HappinessPercentage: happiness }), other],
    diplomacy: { fromTurn: 0, baseline: [], gaps: [], history: [snapshot(0, turn, [relationship(partner)])] },
  });
}

/** Read the lead chosen before template competition. */
function lead(result: StoryResult) {
  return Object.fromEntries(fired(result, rule)[0]?.expressions.map(e => [e.field, e.value]) ?? []);
}

it.each([
  [{ Silk: 2 }, { Silk: 0 }, 'luxury', 'seller', 'market'],
  [{ Silk: 0 }, { Silk: 2 }, 'luxury', 'buyer', 'supplier'],
  [{ Iron: '2 / 5' }, { Iron: '1 / 4' }, 'strategic', 'seller', 'market'],
  [{ Iron: '-1 / 1' }, { Iron: '2 / 5' }, 'strategic', 'buyer', 'supplier'],
] as const)('offers both angles for %j against %j', async (ours, theirs, kind, home, abroad) => {
  const result = await check([rule], market(ours, theirs));
  const choices = result.decision.coverage?.candidates.filter(c => c.rules.includes(rule));
  expect(choices?.map(c => c.template).sort()).toEqual([home, abroad].map(a => 'spare-' + kind + '-' + a).sort());
  const items = records(result, rule);
  expect(items).toHaveLength(1);
  expect(items[0]!.sources.map(s => s.id)).toEqual(expect.arrayContaining([2000, 2001]));
  expect(lead(result).access).toBe('rumor');

  // Exercise the home voice even if the foreign angle wins the open competition.
  const stock = await stockEditorialConfig();
  const template = 'spare-' + kind + '-' + home;
  const homeOnly = await runStockCheck(market(ours, theirs), {
    ...stock, triggers: stock.triggers.filter(t => t.id === rule), templates: stock.templates.filter(t => t.id === template),
  }, { context, playerIdentities: playerIdentitiesFrom(context) });
  expect(records(homeOnly.result, rule)[0]?.variantId).toBe(template + '-rumor');
  const article = homeOnly.stories(rule)[0]!;
  const resource = kind === 'luxury' ? 'Silk' : 'Iron';
  for (const field of [article.headline, article.body.flat()]) {
    const text = field.map(node => node.text).join('');
    expect(text).toContain(resource);
    expect(text).not.toMatch(/\b(?:true|false)\b/i);
  }
});

it('requires spare supply and explicit buyer readings', async () => {
  const stale = market({ Silk: 0 }, { Silk: 2 });
  stale.players[1]!.source.turn = 19;
  for (const input of [
    market({ Silk: 1, Wine: 1, Iron: '1 / 5' }, { Silk: 2, Wine: 0, Iron: '0 / 3' }),
    market({}, { Silk: 2 }), market({ Silk: 0 }, { Silk: 2 }, 50, 20, 10),
    stale, market({ Iron: '0 / 5' }, { Iron: '2 / ?' }), market({ Iron: '0 / 1' }, { Iron: 2 }),
    market({ Silk: 0 }, {}),
  ]) expect(fired(await check([rule], input), rule)).toHaveLength(0);
});

it('keeps only our surplus when a partner already has Silk or peace is unproved', async () => {
  const unknown = market({ Silk: 3 }, { Silk: 0 });
  unknown.diplomacy = undefined;
  const war = market({ Silk: 3 }, { Silk: 0 });
  war.diplomacy!.history = [snapshot(0, 20, [relationship(1, 'war')])];
  const seller = (await stockEditorialConfig()).templates.find(t => t.id === 'spare-luxury-seller')!;
  const home = seller.variants.filter(v => v.when === 'partner === null').map(v => v.id);
  for (const input of [market({ Silk: 3 }, { Silk: 1 }), unknown, war]) {
    const result = await check([rule], input);
    expect(lead(result)).toMatchObject({ 'values.partner': null, access: 'exact' });
    expect(home).toContain(records(result, rule)[0]?.variantId);
  }
});

it('prioritizes deficits and missing luxuries under low happiness', async () => {
  const goods = { Iron: '2 / 3', Silk: 2 };
  const ours = { Iron: '0 / 1', Silk: 0 };
  expect(lead(await check([rule], market(ours, goods, 50)))['values.resource']).toBe('Iron');
  expect(lead(await check([rule], market(ours, goods, 49)))['values.resource']).toBe('Silk');
  expect(lead(await check([rule], market({ ...ours, Iron: '-1 / 1' }, goods)))['values.priority']).toBe(3);
});

it('rotates tied leads only after publication and the repeat interval', async () => {
  const ours = { Silk: 2, Wine: 3 };
  const theirs = { Silk: 0, Wine: 0 };
  const skipped = await check([rule], market(ours, theirs), undefined, 0);
  expect(skipped.status).toBe('skipped');
  const first = await check([rule], market(ours, theirs, 50, 25), skipped.state);
  expect(lead(first)['values.resource']).toBe('Silk');
  expect(fired(await check([rule], market(ours, theirs, 50, 30), first.state), rule)).toHaveLength(0);
  const later = market(ours, theirs, 50, 45);
  later.request.previousCheckTurn = 25;
  const next = await check([rule], later, first.state);
  expect(lead(next)['values.resource']).toBe('Wine');
});
