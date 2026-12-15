import { describe, it, expect } from 'vitest';
import {
  buildSideCatalog,
  defaultItemFor,
  offerColumnsFor,
  type InventoryCategory,
} from '@/utils/deal/deal-catalog';
import { type DealDurations } from '../../../../../../mcp-server/dist/diplomacy/deals/deal-metadata.js';
import type { NormalizedSideRange, TradeItem, PromiseTerm, PromiseTargetInfo } from '@/utils/types';
import { range } from '../../../../../tests/helpers/ui-deal.js';

const durations: DealDurations = { defaultDuration: 31, peaceDuration: 11, relationshipDuration: 23 };

const build = (over: Partial<Parameters<typeof buildSideCatalog>[0]> = {}): InventoryCategory[] =>
  buildSideCatalog({
    ownerID: 0,
    otherID: 1,
    range: range(),
    currentItems: [],
    currentPromises: [],
    durations,
    promiseTargets: [],
    ...over,
  });

const cat = (cats: InventoryCategory[], kind: string) => cats.find((c) => c.kind === kind)!;
const rowOf = (cats: InventoryCategory[], kind: string, key: string) => cat(cats, kind).rows.find((r) => r.key === key);

/** A range with the given toggle slots removed, as the game reports when a ruleset forbids them. */
const withoutSlots = (base: NormalizedSideRange, ...slots: (keyof NormalizedSideRange)[]) => {
  const next: Partial<NormalizedSideRange> = { ...base };
  for (const slot of slots) delete next[slot];
  return next as NormalizedSideRange;
};

describe('deal-catalog', () => {
  it('groups resources by kind and hints the gold, income and resource caps', () => {
    const cats = build({
      range: range({
        gold: { available: true, max: 650, reasons: [] },
        netGoldPerTurn: 23,
        resources: [
          { resourceID: 1, name: 'Wine', category: 'luxury', quantityAvailable: 2, legal: true, reasons: [] },
          { resourceID: 2, name: 'Iron', category: 'strategic', quantityAvailable: 5, legal: true, reasons: [] },
        ],
      }),
    });
    expect(cat(cats, 'luxury').rows.map((r) => [r.label, r.secondary])).toEqual([['Wine', '≤ 2']]);
    expect(cat(cats, 'strategic').rows.map((r) => [r.label, r.secondary])).toEqual([['Iron', '≤ 5']]);
    expect(rowOf(cats, 'gold', 'GOLD')!.secondary).toBe('up to 650');
    expect(rowOf(cats, 'gold', 'GOLD_PER_TURN')!.secondary).toBe('up to 23/turn');

    // Without a known positive income there is no per-turn cap to hint.
    for (const netGoldPerTurn of [undefined, 0]) {
      expect(rowOf(build({ range: range({ netGoldPerTurn }) }), 'gold', 'GOLD_PER_TURN')!.secondary).toBeUndefined();
    }
  });

  it('shows impossible candidates with their reasons but hides choices the ruleset removed', () => {
    const cats = build({
      range: withoutSlots(
        range({
          openBorders: { legal: false, reasons: ['No embassy'] },
          resources: [{ resourceID: 7, name: 'Oil', category: 'strategic', quantityAvailable: 0, legal: false, reasons: ['None available'] }],
        }),
        'researchAgreement', 'vassalage', 'vassalageRevoke',
      ),
    });
    expect(cat(cats, 'strategic').rows[0]).toMatchObject({ label: 'Oil', legal: false, reasons: ['None available'] });
    expect(rowOf(cats, 'toggles', 'OPEN_BORDERS')).toMatchObject({ legal: false, reasons: ['No embassy'] });

    const keys = cat(cats, 'toggles').rows.map((r) => r.key);
    expect(keys).toContain('PEACE_TREATY');
    for (const gated of ['RESEARCH_AGREEMENT', 'VASSALAGE', 'VASSALAGE_REVOKE']) expect(keys).not.toContain(gated);
  });

  it('requires both sides to allow a mutual pact but judges a one-sided term by its giver alone', () => {
    const shared = 'Not tradeable under current game state';
    const cats = build({
      range: range({ defensivePact: { legal: false, reasons: [shared] } }),
      otherRange: withoutSlots(
        range({
          defensivePact: { legal: false, reasons: [shared] },
          declarationOfFriendship: { legal: false, reasons: ['Already friends'] },
          openBorders: { legal: false, reasons: ['No embassy'] },
        }),
        'peaceTreaty',
      ),
    });

    expect(rowOf(cats, 'toggles', 'DECLARATION_OF_FRIENDSHIP')).toMatchObject({ legal: false, reasons: ['Already friends'] });
    expect(rowOf(cats, 'toggles', 'DEFENSIVE_PACT')).toMatchObject({ legal: false, reasons: [shared] });
    expect(rowOf(cats, 'toggles', 'OPEN_BORDERS')).toMatchObject({ legal: true, reasons: [] });
    const peace = rowOf(cats, 'toggles', 'PEACE_TREATY')!;
    expect(peace.legal).toBe(false);
    expect(peace.reasons).toHaveLength(1);

    // With the counterpart's range unknown, a mutual pact keeps its own-side legality.
    expect(rowOf(build(), 'toggles', 'DECLARATION_OF_FRIENDSHIP')).toMatchObject({ legal: true, reasons: [] });
  });

  it('marks only the terms already on the table as selected, down to the exact resource', () => {
    const cats = build({
      range: range({
        resources: [
          { resourceID: 2, name: 'Iron', category: 'strategic', quantityAvailable: 5, legal: true, reasons: [] },
          { resourceID: 3, name: 'Coal', category: 'strategic', quantityAvailable: 4, legal: true, reasons: [] },
        ],
      }),
      currentItems: [
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'OPEN_BORDERS' },
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'RESOURCES', resourceID: 2, quantity: 1 },
      ],
    });
    expect(rowOf(cats, 'toggles', 'OPEN_BORDERS')!.selected).toBe(true);
    expect(rowOf(cats, 'toggles', 'DEFENSIVE_PACT')!.selected).toBe(false);
    expect(cat(cats, 'strategic').rows.map((r) => [r.label, r.selected])).toEqual([['Iron', true], ['Coal', false]]);
  });

  it('offers honored promises directly and cooperative war through its eligible targets', () => {
    const promiseTargets: PromiseTargetInfo[] = [
      { playerID: 3, teamID: 3, name: 'Washington', kind: 'major', coopWarEligible: true },
      { playerID: 4, teamID: 4, name: 'Napoleon', kind: 'major', coopWarEligible: false },
    ];
    const currentPromises: PromiseTerm[] = [
      { promiserID: 0, recipientID: 1, promiseType: 'MILITARY' },
      { promiserID: 0, recipientID: 1, promiseType: 'COOP_WAR', targetPlayerID: 3 },
    ];
    const cats = build({ currentPromises, promiseTargets });

    // The promises the AI honors are offered; the rest are not.
    const honored = ['PROMISE:MILITARY', 'PROMISE:EXPANSION', 'PROMISE:BORDER', 'PROMISE:NO_DIGGING'];
    expect(cat(cats, 'promises').rows.map((r) => r.key)).toEqual(expect.arrayContaining([...honored, 'PROMISE:COOP_WAR']));
    expect(rowOf(cats, 'promises', 'PROMISE:NO_DIGGING')).toMatchObject({
      selected: false,
      addPayload: { kind: 'promise', promise: { promiserID: 0, recipientID: 1, promiseType: 'NO_DIGGING' } },
    });
    expect(rowOf(cats, 'promises', 'PROMISE:MILITARY')).toMatchObject({
      selected: true,
      addPayload: { kind: 'promise', promise: { promiserID: 0, recipientID: 1, promiseType: 'MILITARY' } },
    });
    expect(rowOf(cats, 'promises', 'PROMISE:SPY')).toBeUndefined();

    const coop = rowOf(cats, 'promises', 'PROMISE:COOP_WAR')!;
    expect(coop.addPayload).toBeUndefined();
    expect(coop.targets!.map((t) => t.label)).toEqual(['Washington']);
    expect(coop.targets![0]).toMatchObject({
      legal: true,
      selected: true,
      addPayload: { kind: 'promise', promise: { promiserID: 0, recipientID: 1, promiseType: 'COOP_WAR', targetPlayerID: 3 } },
    });

    // Promises stay available while the tradable range is unknown; range-derived choices do not.
    const unknownRange = build({ range: undefined });
    expect(cat(unknownRange, 'promises').rows.map((r) => r.key)).toEqual(expect.arrayContaining(honored));
    for (const key of honored) expect(rowOf(unknownRange, 'promises', key)!.addPayload).toBeDefined();
    expect(cat(unknownRange, 'gold').rows).toHaveLength(0);
  });

  it('keeps a pledged but now ineligible war target removable and offers targets of unknown eligibility', () => {
    const promiseTargets: PromiseTargetInfo[] = [
      { playerID: 4, teamID: 4, name: 'Napoleon', kind: 'major', coopWarEligible: false },
      { playerID: 5, teamID: 5, name: 'Ramesses', kind: 'major' },
    ];
    const currentPromises: PromiseTerm[] = [{ promiserID: 0, recipientID: 1, promiseType: 'COOP_WAR', targetPlayerID: 4 }];
    const targets = rowOf(build({ currentPromises, promiseTargets }), 'promises', 'PROMISE:COOP_WAR')!.targets!;

    expect(targets.find((t) => t.label === 'Napoleon')).toMatchObject({ selected: true, legal: false });
    expect(targets.find((t) => t.label === 'Ramesses')).toMatchObject({ selected: false, legal: true });
  });

  it('lists third-party targets that can be added or are already on the table', () => {
    const cats = build({
      range: range({
        thirdPartyPeace: [{ teamID: 4, name: 'Greece', legal: true, reasons: [] }],
        thirdPartyWar: [
          { teamID: 5, name: 'Egypt', legal: false, reasons: ['Already at war'] },
          { teamID: 6, name: 'Sumer', legal: false, reasons: ['Already at war'] },
          { teamID: 7, name: 'Babylon', legal: true, reasons: [] },
        ],
      }),
      currentItems: [
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'THIRD_PARTY_WAR', thirdPartyTeamID: 5 },
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'THIRD_PARTY_WAR', thirdPartyTeamID: 7 },
      ],
    });

    const peace = rowOf(cats, 'thirdParty', 'TP_PEACE')!;
    expect(peace.addPayload).toBeUndefined();
    expect(peace.targets![0]!.addPayload).toMatchObject({ kind: 'item', item: { itemType: 'THIRD_PARTY_PEACE', thirdPartyTeamID: 4 } });

    const war = rowOf(cats, 'thirdParty', 'TP_WAR')!;
    expect(war.targets!.map((t) => [t.label, t.selected, t.legal])).toEqual([
      ['Egypt', true, false],
      ['Babylon', true, true],
    ]);
    expect(war.targets![0]!.reasons).toEqual(['Already at war']);

    // With every war target ineligible and none on the table, the War choice disappears.
    const noWar = build({
      range: range({ thirdPartyWar: [{ teamID: 5, name: 'Egypt', legal: false, reasons: ['Already at war'] }] }),
    });
    expect(rowOf(noWar, 'thirdParty', 'TP_WAR')).toBeUndefined();
  });

  it('offers World Congress votes as full terms and allows one commitment per side', () => {
    expect(cat(build({ range: range({ voteCommitments: [] }) }), 'congress').rows).toHaveLength(0);

    const votes = [
      { resolutionID: 5, voteChoice: 1, numVotes: 12, repeal: false, name: 'Embargo: Yes', legal: true, reasons: [] },
      { resolutionID: 8, voteChoice: 0, numVotes: 12, repeal: true, name: 'Repeal: Scholars', legal: false, reasons: ['Not enough votes'] },
      { resolutionID: 9, voteChoice: 1, numVotes: 7, repeal: false, name: 'World Fair: Yes', legal: true, reasons: [] },
    ];
    const open = cat(build({ range: range({ voteCommitments: votes }) }), 'congress').rows;
    expect(open.map((r) => r.key)).toEqual(['VOTE_COMMITMENT']);
    expect(open[0]!.addPayload).toBeUndefined();
    expect(open[0]!.targets!.map((t) => [t.label, t.legal, t.selected])).toEqual([
      ['Embargo: Yes', true, false],
      ['Repeal: Scholars', false, false],
      ['World Fair: Yes', true, false],
    ]);
    expect(open[0]!.targets![1]!.reasons).toEqual(['Not enough votes']);
    expect(open[0]!.targets![0]!.addPayload).toMatchObject({
      kind: 'item',
      item: { itemType: 'VOTE_COMMITMENT', resolutionID: 5, voteChoice: 1, numVotes: 12, repeal: false },
    });

    const committed = cat(build({
      range: range({ voteCommitments: votes }),
      currentItems: [{ fromPlayerID: 0, toPlayerID: 1, itemType: 'VOTE_COMMITMENT', resolutionID: 5, voteChoice: 1, numVotes: 12, repeal: false }],
    }), 'congress').rows[0]!.targets!;
    expect(committed[0]).toMatchObject({ selected: true, legal: true });
    const fair = committed[2]!;
    expect(fair).toMatchObject({ selected: false, legal: false });
    expect(fair.reasons).toHaveLength(1);
  });

  it('seeds new terms with quantity one, the gold the side has, and each agreement’s fixed duration', () => {
    expect(defaultItemFor('RESOURCES', 0, 1, { resourceID: 3, durations })).toEqual({
      fromPlayerID: 0, toPlayerID: 1, itemType: 'RESOURCES', resourceID: 3, quantity: 1, duration: 31,
    });
    expect(defaultItemFor('GOLD_PER_TURN', 0, 1, { durations })).toMatchObject({ amount: 1, duration: 31 });
    expect(defaultItemFor('GOLD_PER_TURN', 0, 1)).not.toHaveProperty('duration');

    const cats = build({
      range: range({
        gold: { available: true, max: 40, reasons: [] },
        thirdPartyPeace: [{ teamID: 4, name: 'Greece', legal: true, reasons: [] }],
      }),
    });
    expect(rowOf(cats, 'gold', 'GOLD')!.addPayload).toMatchObject({ item: { itemType: 'GOLD', amount: 40 } });

    const duration = (kind: string, key: string) =>
      (rowOf(cats, kind, key)?.addPayload as { item: TradeItem } | undefined)?.item.duration;
    expect(duration('toggles', 'OPEN_BORDERS')).toBe(31);
    expect(duration('toggles', 'PEACE_TREATY')).toBe(11);
    expect(duration('toggles', 'DECLARATION_OF_FRIENDSHIP')).toBe(23);
    expect(duration('toggles', 'ALLOW_EMBASSY')).toBeUndefined();
    const thirdPartyPeace = rowOf(cats, 'thirdParty', 'TP_PEACE')!.targets![0]!.addPayload as { item: TradeItem };
    expect(thirdPartyPeace.item.duration).toBe(11);
  });

  it('maps offer rows back to their working-deal index per giver', () => {
    const items: TradeItem[] = [
      { fromPlayerID: 0, toPlayerID: 1, itemType: 'GOLD' },
      { fromPlayerID: 1, toPlayerID: 0, itemType: 'MAPS' },
    ];
    const promises: PromiseTerm[] = [
      { promiserID: 1, recipientID: 0, promiseType: 'MILITARY' },
      { promiserID: 0, recipientID: 1, promiseType: 'EXPANSION' },
    ];
    const columns = offerColumnsFor(items, promises, [
      { sideID: 0, label: 'You' },
      { sideID: 1, label: 'Them' },
    ]);
    expect(columns[0]!.items.map((entry) => entry.index)).toEqual([0]);
    expect(columns[0]!.promises.map((entry) => entry.index)).toEqual([1]);
    expect(columns[1]!.items.map((entry) => entry.index)).toEqual([1]);
    expect(columns[1]!.promises.map((entry) => entry.index)).toEqual([0]);
  });
});
