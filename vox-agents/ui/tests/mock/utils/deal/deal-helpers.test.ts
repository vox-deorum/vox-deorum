import { describe, it, expect } from 'vitest';
import {
  formatValue,
  formatBalance,
  formatItemLabel,
  formatPromiseLabel,
  computeSideBalance,
  addItemWithMirror,
  removeItemWithMirror,
  goldCap,
  gptCap,
  resourceCap,
} from '@/utils/deal/deal-helpers';
import type { TradeItem, PromiseTerm, InspectedTradeItem, NormalizedSideRange, PromiseTargetInfo } from '@/utils/types';
import { range } from '../../../../../tests/helpers/ui-deal.js';

const item = (over: Partial<TradeItem>): TradeItem => ({
  fromPlayerID: 0,
  toPlayerID: 1,
  itemType: 'GOLD',
  ...over,
});

/** The game's "no usable estimate" value, at the 32-bit integer limit. */
const noEstimate = 2147483647;

describe('deal-helpers', () => {
  it('balances what a side gives and receives, flagging values with no usable estimate', () => {
    const items = [
      item({ fromPlayerID: 0, toPlayerID: 1 }),
      item({ fromPlayerID: 1, toPlayerID: 0 }),
      item({ fromPlayerID: 0, toPlayerID: 1, itemType: 'CITIES' }),
      item({ fromPlayerID: 1, toPlayerID: 0, itemType: 'CITIES' }),
    ];
    const inspected: InspectedTradeItem[] = [
      { fromPlayerID: 0, toPlayerID: 1, itemType: 'GOLD', legality: true, reasons: [], valueIfIGive: 30, valueIfIReceive: 25 },
      { fromPlayerID: 1, toPlayerID: 0, itemType: 'GOLD', legality: true, reasons: [], valueIfIGive: 40, valueIfIReceive: 50 },
      { fromPlayerID: 0, toPlayerID: 1, itemType: 'CITIES', legality: true, reasons: [], valueIfIGive: noEstimate, valueIfIReceive: 0 },
      { fromPlayerID: 1, toPlayerID: 0, itemType: 'CITIES', legality: true, reasons: [], valueIfIGive: 0, valueIfIReceive: -noEstimate },
    ];

    const balance = computeSideBalance(items, inspected, 0);
    expect(balance).toMatchObject({ net: 20, hasSentinel: true });
    expect(formatBalance(balance)).toMatch(/^\+20\b/);
    expect(formatBalance(balance)).not.toBe('+20');
    expect(formatBalance(computeSideBalance(items.slice(0, 2), inspected.slice(0, 2), 0))).toBe('+20');

    expect(formatValue(42.6)).toBe('43');
    for (const value of [noEstimate, -noEstimate]) expect(formatValue(value)).not.toMatch(/\d/);
  });

  it('distinguishes an empty treasury from an unknown income or resource cap', () => {
    expect(goldCap(range({ gold: { available: true, max: 0, reasons: [] } }))).toBe(0);
    for (const netGoldPerTurn of [0, -3, undefined]) expect(gptCap(range({ netGoldPerTurn }))).toBeUndefined();
    const iron = range({ resources: [{ resourceID: 3, name: 'Iron', category: 'strategic', quantityAvailable: 5, legal: true, reasons: [] }] });
    expect(resourceCap(iron, 99)).toBeUndefined();
  });

  it('labels terms with game names, quantities, fixed durations and votes', () => {
    const live = range({
      cities: [{ cityID: 7, name: 'Berlin', x: 1, y: 2, legal: true, reasons: [] }],
      resources: [{ resourceID: 3, name: 'Iron', category: 'strategic', quantityAvailable: 5, legal: true, reasons: [] }],
      thirdPartyPeace: [{ teamID: 4, name: 'Greece', legal: true, reasons: [] }],
      voteCommitments: [{ resolutionID: 5, voteChoice: 1, numVotes: 12, repeal: false, name: 'Embargo: Yes', legal: true, reasons: [] }],
    });
    const cases: Array<[string, TradeItem, NormalizedSideRange | undefined, boolean, string]> = [
      ['live name', item({ itemType: 'CITIES', cityID: 7 }), live, false, 'City: Berlin'],
      ['stamped name', item({ itemType: 'TECHS', techID: 2, name: 'Steel' }), undefined, false, 'Tech: Steel'],
      ['unknown name', item({ itemType: 'THIRD_PARTY_WAR', thirdPartyTeamID: 6 }), undefined, false, 'War with team 6'],
      ['quantity', item({ itemType: 'RESOURCES', resourceID: 3, quantity: 2 }), live, false, 'Iron ×2'],
      ['unknown resource', item({ itemType: 'RESOURCES', resourceID: 8, quantity: 1 }), undefined, false, 'Resource #8 ×1'],
      ['amount', item({ itemType: 'GOLD', amount: 100 }), undefined, false, 'Gold: 100'],
      ['duration', item({ itemType: 'PEACE_TREATY', duration: 10 }), undefined, false, 'Peace Treaty (10t)'],
      ['named duration', item({ itemType: 'THIRD_PARTY_PEACE', thirdPartyTeamID: 4, duration: 10 }), live, false, 'Peace with Greece (10t)'],
      ['per turn', item({ itemType: 'GOLD_PER_TURN', amount: 5, duration: 30 }), undefined, false, 'Gold/turn: 5 (30t)'],
      ['editor per turn', item({ itemType: 'GOLD_PER_TURN', amount: 5, duration: 30 }), undefined, true, 'Gold:'],
      ['editor resource', item({ itemType: 'RESOURCES', resourceID: 3, quantity: 2 }), live, true, 'Iron:'],
      ['editor fixed term', item({ itemType: 'OPEN_BORDERS', duration: 30 }), undefined, true, 'Open Borders (30t)'],
      ['vote', item({ itemType: 'VOTE_COMMITMENT', resolutionID: 5, voteChoice: 1, numVotes: 12, repeal: false }), live, false, 'Vote: Embargo: Yes (12 votes)'],
      ['unknown vote', item({ itemType: 'VOTE_COMMITMENT', resolutionID: 9, voteChoice: 0, numVotes: 1, repeal: false }), live, false, 'Vote: resolution 9 (1 vote)'],
    ];
    for (const [name, term, giverRange, amountInEditor, expected] of cases) {
      expect(formatItemLabel(term, giverRange, { amountInEditor }), name).toBe(expected);
    }
  });

  it('adds and removes a mutual agreement on both sides but a one-sided term alone', () => {
    const friendship = item({ itemType: 'DECLARATION_OF_FRIENDSHIP', fromPlayerID: 0, toPlayerID: 1, duration: 25 });
    const returned = { itemType: 'DECLARATION_OF_FRIENDSHIP', fromPlayerID: 1, toPlayerID: 0, duration: 25 };
    const openBorders = item({ itemType: 'OPEN_BORDERS', fromPlayerID: 0, toPlayerID: 1, duration: 30 });

    const paired = addItemWithMirror([], friendship);
    expect(paired).toEqual([friendship, returned]);
    expect(addItemWithMirror(paired, friendship)).toHaveLength(3);
    expect(removeItemWithMirror(paired, 0)).toEqual([]);

    expect(addItemWithMirror([], openBorders)).toEqual([openBorders]);
    expect(removeItemWithMirror([openBorders, ...paired], 0)).toEqual(paired);
  });

  it('labels a promise target by civilization name, or by player number when unknown', () => {
    const coop: PromiseTerm = { promiserID: 0, recipientID: 1, promiseType: 'COOP_WAR', targetPlayerID: 3 };
    const targets: PromiseTargetInfo[] = [{ playerID: 3, teamID: 3, name: 'Washington', kind: 'major' }];
    expect(formatPromiseLabel(coop)).toContain('target: player 3');
    expect(formatPromiseLabel(coop, targets)).toContain('target: Washington');
  });
});
