import { describe, expect, it } from 'vitest';
import { projectNewspaperEvent } from '../../src/newspaper/evidence/projection.js';
import { projectionContext as context, deal, expectNoUnmetIdentity } from './fixtures.js';

describe('deal terms', () => {
  it('always projects the terms of met signers and grades how exactly they are known', () => {
    const cases = [
      [deal(0, 1), context(), { level: 'exact', source: 'party' }],
      [deal(), context(), { level: 'rumor', source: 'met' }],
      [deal(), context(0), { level: 'coarse', source: 'diplomat', points: 0 }],
      [deal(), context(799, 799), { level: 'coarse', source: 'diplomat', points: 799 }],
      [deal(), context(800, 0), { level: 'exact', source: 'diplomat', points: 800 }],
      [deal(), context(0, 800), { level: 'exact', source: 'diplomat', points: 800 }]
    ] as const;
    for (const [recorded, ctx, terms] of cases) {
      const projected = projectNewspaperEvent(recorded, ctx)!;
      expect(projected.access.terms).toEqual(terms);
      expect(projected.values).toMatchObject({ FromGives: ['40 Gold'], ToGives: ['Open Borders'], TurnsRemaining: 30,
        TradedItems: [{ ItemType: 'Gold', Data1: 40 }, { ItemType: 'OpenBorders', Duration: 30 }] });
      expect(projected.values).not.toHaveProperty('Memo');
      expect(projected.values).not.toHaveProperty('Unknown');
    }
  });

  it('withholds deal text that names a third party when no structured clause can vouch for it', () => {
    const recorded = deal();
    recorded.Payload = { ...recorded.Payload, FromGives: ['Declare War on Civ3'], ToGives: [] };
    delete recorded.Payload.TradedItems;
    const emptyClauses = deal();
    emptyClauses.Payload = { ...emptyClauses.Payload, FromGives: ['Declare War on Civ3'], ToGives: [], TradedItems: [] };
    for (const withheld of [recorded, emptyClauses]) {
      const projected = projectNewspaperEvent(withheld, context())!;
      expect(projected.values).not.toHaveProperty('FromGives');
      expect(projected.values).not.toHaveProperty('TradedItems');
      expect(projected.access.terms).toBeUndefined();
      expectNoUnmetIdentity(projected);
    }

    const thirdParty = deal();
    thirdParty.Payload = { ...thirdParty.Payload, FromGives: ['Declare War on Civ3'], ToGives: [],
      TradedItems: [{ FromPlayerID: 1, ItemType: 'ThirdPartyWar', Data1: 3, Data2: 0, Data3: 0, Duration: 0 }] };
    expect(projectNewspaperEvent(thirdParty, context())!.values).not.toHaveProperty('FromGives');
  });
});
