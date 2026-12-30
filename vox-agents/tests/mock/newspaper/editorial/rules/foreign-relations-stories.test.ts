import { describe, expect, it } from 'vitest';
import { check, event, fired, records } from '../../../../helpers/newspaper-rule-stories.js';
import { bound, daily, firing, printedStory, scene, type Tie } from '../../../../helpers/newspaper-scenes.js';

type Event = ReturnType<typeof event>;
const friend: Tie = [1, 2, 'peace', { friendship: true }, { friendship: true }];
const pact: Tie = [1, 2, 'peace', { friendship: true, defensivePact: true }, { friendship: true, defensivePact: true }];

/** Compare two readings of the ties between France, Brazil, India and the Iroquois. */
function between(before: Tie[], after: Tie[], events: Event[] = []) {
  const players = { 0: {}, 1: {}, 2: {}, 3: {} };
  return scene([{ turn: 18, players, ties: before }, { turn: 20, players, ties: after }], events);
}

/** Record a deal, between Brazil and India by default, where both sides give one term of the given type. */
function treaty(ItemType: string, label: string, FromPlayerID = 1, ToPlayerID = 2): Event {
  return event('DealMade', 50, 19, {
    FromPlayerID, ToPlayerID, FromGives: [label], ToGives: [label],
    TradedItems: [FromPlayerID, ToPlayerID].map(giver => ({ FromPlayerID: giver, ItemType })),
  });
}

describe('relations between two other civilizations', () => {
  const begins = 'foreign-friendship-begins', ends = 'foreign-friendship-ends', denounces = 'foreign-denunciation';
  const deal = 'foreign-treaty-obtained', signed = 'foreign-defensive-pact';

  it('should print one story when two civilizations sign a friendship deal', async () => {
    const result = await check([begins, deal], between([], [friend], [treaty('DeclarationOfFriendship', 'Declaration of Friendship')]));
    expect(fired(result, deal)).toEqual([]);
    expect(bound(result, begins)).toMatchObject({ first: 'Brazil', second: 'India' });
    printedStory(result, begins);
    expect(fired(await check([deal], between([], [], [treaty('Maps', 'World Map')])), deal)).toHaveLength(1);
  });

  it('should still report a deal that renews a friendship', async () => {
    const result = await check([begins, deal], between([friend], [friend], [treaty('DeclarationOfFriendship', 'Declaration of Friendship')]));
    expect(fired(result, begins)).toEqual([]);
    expect(records(result, deal)).toHaveLength(1);
  });

  it('should print one story for a friendship deal, whichever side had a readable entry before', async () => {
    const signedDeal = [treaty('DeclarationOfFriendship', 'Declaration of Friendship')];
    /** List which of the two stories fired. */
    const told = async (input: ReturnType<typeof between>) => {
      const result = await check([begins, deal], input);
      return [begins, deal].filter(rule => fired(result, rule).length);
    };
    const oneSided = between([], [friend], signedDeal);
    const brazil = oneSided.diplomacy!.history.find(row => row.subjectID === 1 && row.source.turn === 18)!;
    brazil.relationships = brazil.relationships.filter(entry => entry.targetPlayerID !== 2);
    expect(await told(oneSided)).toEqual([begins]);
    // With no earlier reading, the state story has nothing to compare and the deal is still news.
    expect(await told(between([[1, 2, 'unknown', {}, {}]], [friend], signedDeal))).toEqual([deal]);
  });

  it('should leave a friendship that arrives with a pact to the pact story, and our own to its own rule', async () => {
    const result = await check([begins, signed], between([], [pact]));
    expect(fired(result, begins)).toEqual([]);
    expect(records(result, signed)).toHaveLength(1);
    expect(await firing(begins, between([], [[0, 1, 'peace', { friendship: true }]]))).toEqual([]);
  });

  it('should report a friendship that lapses quietly, and leave a break to the denunciation', async () => {
    const lapsed = await check([ends], between([friend], []));
    expect(bound(lapsed, ends)).toMatchObject({ first: 'Brazil', second: 'India' });
    printedStory(lapsed, ends);
    const broken = await check([ends, denounces], between([friend], [[1, 2, 'peace', { denouncedThem: true }]]));
    expect(fired(broken, ends)).toEqual([]);
    expect(bound(broken, denounces)).toMatchObject({ wereFriends: true });
    expect(await firing(ends, between([friend], [[1, 2, 'war']]))).toEqual([]);
    const unread: Tie = [1, 2, 'peace', {}, { denouncedThem: undefined }];
    expect(await firing(ends, between([friend], [unread]))).toEqual([]);
  });

  it.each<{ name: string; before: Tie[]; after: Tie[]; values: object }>([
    { name: 'the lower player ID', before: [], after: [[1, 2, 'peace', { denouncedThem: true }]],
      values: { denouncer: 'Brazil', denounced: 'India', bothNew: false, mutual: false } },
    { name: 'the higher player ID', before: [], after: [[1, 2, 'peace', {}, { denouncedThem: true }]],
      values: { denouncer: 'India', denounced: 'Brazil', bothNew: false, mutual: false } },
    { name: 'an answer to an older denunciation', before: [[1, 2, 'peace', { denouncedThem: true }]],
      after: [[1, 2, 'peace', { denouncedThem: true }, { denouncedThem: true }]],
      values: { denouncer: 'India', denounced: 'Brazil', bothNew: false, mutual: true } },
    { name: 'both at once', before: [], after: [[1, 2, 'peace', { denouncedThem: true }, { denouncedThem: true }]],
      values: { bothNew: true, mutual: true } },
  ])('should name the side that denounced for $name', async ({ before, after, values }) => {
    const result = await check([denounces], between(before, after));
    expect(bound(result, denounces)).toMatchObject(values);
    expect(printedStory(result, denounces).templates).toEqual(
      [bound(result, denounces).bothNew ? 'foreign-mutual-denunciation-account' : 'foreign-denunciation-account']);
  });

  it('should not repeat a standing denunciation, but should print the answer in the next issue', async () => {
    const one: Tie[] = [[1, 2, 'peace', { denouncedThem: true }]];
    expect(await firing(denounces, between(one, one))).toEqual([]);
    const opening = await check([denounces], between([], one));
    expect(records(opening, denounces)).toHaveLength(1);
    const answer = await check([denounces], scene([{ turn: 18 }, { turn: 20, ties: one },
      { turn: 22, ties: [[1, 2, 'peace', { denouncedThem: true }, { denouncedThem: true }]] }]), opening.state);
    expect(bound(answer, denounces)).toMatchObject({ denouncer: 'India', mutual: true });
  });
});

describe('vassals of other civilizations', () => {
  const accepts = 'foreign-voluntary-vassalage', free = 'foreign-vassal-breaks-free', deal = 'foreign-treaty-obtained';
  /** Make Brazil a vassal of the given master. */
  const under = (master: number, kind: 'voluntary' | 'capitulated' = 'voluntary'): Tie => [1, master, 'peace', { master: kind }, { vassal: kind }];

  it('should print one story for voluntary vassalage signed in a deal', async () => {
    const result = await check([accepts, deal], between([], [under(2)], [treaty('Vassalage', 'Vassalage')]));
    expect(fired(result, deal)).toEqual([]);
    expect(bound(result, accepts)).toEqual({ vassal: 'Brazil', vassalId: 1, master: 'India', masterId: 2 });
    printedStory(result, accepts);
  });

  it('should leave a surrender, a standing vassal and our own vassal to other rules', async () => {
    expect(await firing(accepts, between([], [under(2, 'capitulated')]))).toEqual([]);
    expect(await firing(accepts, between([under(2)], [under(2)]))).toEqual([]);
    expect(await firing(accepts, between([], [under(0)]))).toEqual([]);
  });

  it('should report a vassal that leaves its master and name any new one', async () => {
    const result = await check([free], between([under(2)], []));
    expect(bound(result, free)).toMatchObject({ vassal: 'Brazil', formerMaster: 'India', newMaster: null });
    expect(printedStory(result, free).templates).toEqual(['foreign-vassal-breaks-free-account']);

    const moved = await check([accepts, free], between([under(2)], [under(3)]));
    expect(bound(moved, free)).toMatchObject({ formerMaster: 'India', newMaster: 'Iroquois' });
    expect(printedStory(moved, free).templates).toEqual(['foreign-vassal-changes-master-account']);
    expect(fired(moved, accepts)).toEqual([]);
  });

  it('should print one story when a vassal signs with a master we had not met', async () => {
    const unmet: Tie = [1, 3, 'unknown', {}, {}];
    const result = await check([accepts, free, deal], between([under(2), unmet], [under(3)], [treaty('Vassalage', 'Vassalage', 1, 3)]));
    expect(fired(result, deal)).toEqual([]);
    expect(bound(result, free)).toMatchObject({ formerMaster: 'India', newMaster: 'Iroquois' });
    // When we negotiated the release, the deal is the only account of the new master.
    const release = { ...treaty('VassalageRevoke', 'Release Vassals', 0, 2), source: { ...treaty('Maps', '').source, id: 49 } };
    const ours = await check([accepts, free, deal], between([under(2), unmet], [under(3)], [release, treaty('Vassalage', 'Vassalage', 1, 3)]));
    expect(fired(ours, free)).toEqual([]);
    expect(fired(ours, deal)).toHaveLength(1);
    // The same holds without a readable former master.
    const unread: Tie = [1, 2, 'unknown', {}, {}];
    const alone = await check([accepts, free, deal], between([unread, unmet], [unread, under(3)], [treaty('Vassalage', 'Vassalage', 1, 3)]));
    expect(fired(alone, free)).toEqual([]);
    expect(fired(alone, deal)).toHaveLength(1);
  });

  it('should report a second change of master in the next issue', async () => {
    const players = { 0: {}, 1: {}, 2: {}, 3: {}, 4: {} };
    const days = [{ turn: 18, players, ties: [under(2)] }, { turn: 20, players, ties: [under(3)] }];
    const opening = await check([free], scene(days));
    expect(records(opening, free)).toHaveLength(1);
    const next = await check([free], scene([...days, { turn: 22, players, ties: [under(4)] }]), opening.state);
    expect(bound(next, free)).toMatchObject({ formerMaster: 'Iroquois', newMaster: 'Byzantium' });
  });

  it('should not take an unreadable tie for freedom or for a new bond', async () => {
    const unread: Tie = [1, 2, 'unknown', {}, {}];
    expect(await firing(free, between([under(2)], [unread]))).toEqual([]);
    expect(await firing(accepts, between([unread], [under(2)]))).toEqual([]);
    const result = await check([free, deal], between([under(2)], [unread], [treaty('VassalageRevoke', 'Release Vassals', 3, 2)]));
    expect(fired(result, free)).toEqual([]);
    expect(fired(result, deal)).toHaveLength(1);
  });

  it('should print one story when a release was negotiated', async () => {
    const release = (requester: number) => [treaty('VassalageRevoke', 'Release Vassals', requester, 2)];
    expect(await firing(free, between([under(2)], [], release(0)))).toEqual([]);
    const theirs = await check([free, deal], between([under(2)], [], release(3)));
    expect(fired(theirs, deal)).toEqual([]);
    expect(records(theirs, free)).toHaveLength(1);
  });

  it('should not report freedom from a master that is gone, or a change that involves us', async () => {
    expect(await firing(free, scene([{ turn: 18, ties: [under(2)] }, { turn: 20, players: { 0: {}, 1: {} } }]))).toEqual([]);
    expect(await firing(free, between([under(0)], []))).toEqual([]);
    expect(await firing(free, between([under(2)], [under(0)]))).toEqual([]);
  });
});

describe('wars between other civilizations', () => {
  const lasting = 'foreign-war-duration-milestone', turns = 'foreign-war-turns', coalition = 'foreign-coalition-war';
  /** Set Brazil's war score against India. */
  const war = (warScore?: number): Tie => [1, 2, 'war', warScore === undefined ? {} : { warScore }];

  it.each([
    { length: 21, tier: 'routine', milestone: 20 }, { length: 41, tier: 'notable', milestone: 40 }, { length: 81, tier: 'notable', milestone: 80 },
  ])('should mark a war of $length turns as $tier news', async ({ length, tier, milestone }) => {
    const input = scene([{ turn: 9 }, ...daily(10, 10 + length, { ties: [war(-30)] })], [], 10 + length - 3);
    const result = await check([lasting], input);
    expect(bound(result, lasting)).toMatchObject({ warTurns: length, milestone, leader: 'India', even: false });
    expect(fired(result, lasting)[0]).toMatchObject({ tier });
    printedStory(result, lasting);
  });

  it('should mark both milestones when consecutive issues pass them', async () => {
    const days = [{ turn: 9 }, ...daily(10, 52, { ties: [war()] })];
    const first = await check([lasting], scene(days.slice(0, 23), [], 12));
    expect(records(first, lasting)).toHaveLength(1);
    expect(bound(await check([lasting], scene(days, [], 31), first.state), lasting)).toMatchObject({ milestone: 40 });
  });

  it('should drop a war that ended with the elimination of one side', async () => {
    const cities = (india: number) => ({ 0: { Cities: 1 }, 1: { Cities: 3 }, 2: { Cities: india } });
    const input = scene([{ turn: 9, players: cities(1) }, ...daily(10, 20, { players: cities(1), ties: [war(-30)] }),
      { turn: 21, players: cities(0), ties: [war(-30)] }, ...daily(22, 31, { players: { 0: { Cities: 1 }, 1: { Cities: 3 } } })], [], 28);
    expect(await firing(lasting, input)).toEqual([]);
  });

  it.each([{ rule: lasting, foe: 1 }, { rule: 'war-duration-milestone', foe: 0 }])(
    'should drop $rule for a side that fell after its summary on the same turn', async ({ rule, foe }) => {
      const players = { 0: { Cities: 2 }, 1: { Cities: 2 }, 2: { Cities: 1 } };
      const input = scene([{ turn: 9, players }, ...daily(10, 30, { players, ties: [[foe, 2, 'war', { warScore: 5 }]] })], [], 28);
      expect(await firing(rule, input)).toHaveLength(1);
      // The survivors are summarized again after the capture and no longer list India.
      const capture = event('CityCaptureComplete', 70, 30, { OldOwnerID: 2, NewOwnerID: foe, CityID: 9, X: 3, Y: 0 });
      const fall = { ...capture, source: { ...capture.source, createdAt: 3080 } };
      for (const row of input.diplomacy!.history)
        if (row.source.turn === 30 && row.subjectID !== 2) row.relationships = row.relationships.filter(entry => entry.targetPlayerID !== 2);
      const fallen = { ...input, events: [fall], history: { ...input.history!, events: [fall] } };
      expect(await firing(rule, fallen)).toEqual([]);
    });

  it('should stay silent between milestones and leave our own wars to our own rule', async () => {
    expect(await firing(lasting, scene([{ turn: 9 }, ...daily(10, 40, { ties: [war()] })], [], 37))).toEqual([]);
    const ours = scene([{ turn: 9 }, ...daily(10, 51, { ties: [[0, 1, 'war', { warScore: 5 }]] })], [], 48);
    expect(await firing(lasting, ours)).toEqual([]);
    expect(await firing('war-duration-milestone', ours)).toEqual(['pair/0/1']);
  });

  it.each([
    { before: 10, after: 30, tier: 'routine', values: { leader: 'Brazil', trailing: 'India', score: 30, previousScore: 10, level: 25, reversal: false } },
    { before: -10, after: -30, tier: 'routine', values: { leader: 'India', trailing: 'Brazil', score: 30, previousScore: 10, level: 25, reversal: false } },
    { before: 0, after: -30, tier: 'routine', values: { leader: 'India', score: 30, previousScore: 0, reversal: false } },
    { before: 10, after: -55, tier: 'notable', values: { leader: 'India', trailing: 'Brazil', score: 55, previousScore: -10, level: 50, reversal: true } },
    { before: 30, after: 50, tier: 'notable', values: { leader: 'Brazil', level: 50 } },
  ])('should report the war score moving from $before to $after as $tier news', async ({ before, after, tier, values }) => {
    const result = await check([turns], scene([{ turn: 17, ties: [war(before)] }, { turn: 18, ties: [war(before)] },
      { turn: 19, ties: [war(before)] }, { turn: 20, ties: [war(after)] }], [], 18));
    expect(bound(result, turns)).toMatchObject(values);
    expect(fired(result, turns)[0]).toMatchObject({ tier });
    printedStory(result, turns);
  });

  it.each([[30, 45], [60, 30], [10, 20]])('should stay silent when the war score moves from %i to %i', async (before, after) => {
    expect(await firing(turns, scene([{ turn: 18, ties: [war(before)] }, { turn: 19, ties: [war(before)] },
      { turn: 20, ties: [war(after)] }], [], 18))).toEqual([]);
  });

  it('should report both score levels when consecutive issues pass them', async () => {
    const days = [{ turn: 18, ties: [war(10)] }, { turn: 19, ties: [war(10)] }, { turn: 20, ties: [war(30)] }];
    const first = await check([turns], scene(days, [], 18));
    expect(records(first, turns)).toHaveLength(1);
    const second = await check([turns], scene([...days, { turn: 21, ties: [war(30)] }, { turn: 22, ties: [war(60)] }], [], 20), first.state);
    expect(bound(second, turns)).toMatchObject({ level: 50 });
  });

  it('should count a coalition without the vassals that follow a member', async () => {
    const players = { 0: {}, 1: {}, 2: {}, 3: {}, 4: {}, 5: {} };
    const enemies: Tie[] = [[1, 2, 'war'], [1, 3, 'war'], [1, 4, 'war']];
    /** Check Brazil's wars on the cutoff turn. */
    const at = (ties: Tie[]) => scene([{ turn: 18, players }, { turn: 20, players, ties }]);
    const result = await check([coalition], at(enemies));
    expect(bound(result, coalition)).toMatchObject({ target: 'Brazil', opponentCount: 3, opponents: 'India, Iroquois, and Byzantium', withUs: false });
    printedStory(result, coalition);
    expect(await firing(coalition, at([...enemies, [4, 3, 'peace', { master: 'capitulated' }, { vassal: 'capitulated' }]]))).toEqual([]);
    expect(await firing(coalition, at(enemies.slice(1)))).toEqual([]);

    // An eliminated opponent keeps a last summary that still lists the war.
    const held = (id: number, cities: number) => ({ ...Object.fromEntries([0, 1, 2, 3].map(other => [other, { Cities: 2 }])), [id]: { Cities: cities } });
    const gone = scene([{ turn: 16, players: held(4, 1), ties: enemies }, { turn: 17, players: held(4, 0), ties: enemies },
      { turn: 20, players: held(3, 2), ties: enemies }]);
    expect(await firing(coalition, gone)).toEqual([]);

    // The same holds for the civilization they were fighting.
    const all = { 0: { Cities: 2 }, 1: { Cities: 1 }, 2: { Cities: 2 }, 3: { Cities: 2 }, 4: { Cities: 2 } };
    const { 1: _, ...others } = all;
    const fallen = scene([{ turn: 16, players: all, ties: enemies }, { turn: 17, players: { ...all, 1: { Cities: 0 } }, ties: enemies },
      { turn: 20, players: others }]);
    expect(await firing(coalition, fallen)).toEqual([]);
  });
});
