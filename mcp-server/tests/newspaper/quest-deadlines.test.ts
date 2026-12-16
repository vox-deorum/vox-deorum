import { describe, expect, it } from 'vitest';
import { projectReceiverQuests } from '../../src/newspaper/evidence/quest-deadlines.js';
import type { CityStateQuest } from '../../src/knowledge/schema/timed.js';

/** Build a quest entry as get-player-summary.lua stores it, timed when endTurn is given. */
function quest(type: string, endTurn: number | undefined, fields: Partial<CityStateQuest> = {}): CityStateQuest {
  const base: CityStateQuest = { Type: `MINOR_CIV_QUEST_${type}`, Text: type, ...fields };
  return endTurn === undefined ? base : { ...base, EndTurn: endTurn };
}

const pyramids = quest('CONSTRUCT_WONDER', 105, {
  Target: { Kind: 'Building', Name: 'Pyramids' }, Rewards: ['44 Influence', '220 Gold'],
});
const porcelain = quest('CONNECT_RESOURCE', 110, { Target: { Kind: 'Resource', Name: 'Porcelain' } });

describe('receiver quest projection from records', () => {
  it('reads the receiver’s engine end turns, sorted and deduplicated, with terms and rewards', () => {
    const shared = quest('TRADE_ROUTE', 105);
    expect(projectReceiverQuests({ Player0: [porcelain, pyramids, shared] }, 0)).toEqual({
      deadlines: [105, 110],
      terms: [
        { deadline: 110, type: 'Connect a resource', condition: 'Connect Porcelain to your trade network.' },
        { deadline: 105, type: 'Build a wonder', condition: 'Build Pyramids.', reward: '44 Influence, 220 Gold' },
        { deadline: 105, type: 'Establish a trade route', condition: 'Start a land or sea trade route to the city-state.' },
      ],
    });
  });

  it('gives the same deadline as the countdown ticks down between checkpoints', () => {
    const earlier = { ...pyramids, Text: 'Build Pyramids. (Turns remaining: 6)' };
    const later = { ...pyramids, Text: 'Build Pyramids. (Turns remaining: 5)' };
    expect(projectReceiverQuests({ Player0: [earlier] }, 0)?.deadlines).toEqual([105]);
    expect(projectReceiverQuests({ Player0: [later] }, 0)?.deadlines).toEqual([105]);
  });

  it('describes recognized kinds only, while every timed quest still counts toward deadlines', () => {
    const projected = projectReceiverQuests({ Player0: [
      quest('INFLUENCE', 101), quest('HORDE', 102),
      quest('GREAT_PERSON', 103, { Target: { Kind: 'Unit', Name: 'Great Merchant' } }),
      quest('CONSTRUCT_NATIONAL_WONDER', 104, { Target: { Kind: 'Building', Name: 'Grand Temple' } }),
      quest('KILL_CITY_STATE', 106, { Target: { Kind: 'Player', Name: 'Secret Rival' } }),
      quest('FIND_CITY', 107, { Target: { Kind: 'City', Name: 'Hidden City' } }),
      quest('ROUTE', undefined),
      // An entry recorded in the fuller earlier format still reads.
      { Type: 'NOTICE_MARRIED', Scope: 'Event', Description: 'Married', Text: 'Married' } as CityStateQuest,
    ] }, 0);
    expect(projected?.deadlines).toEqual([101, 102, 103, 104, 106, 107]);
    expect(projected?.terms.map(term => [term.deadline, term.type, term.condition])).toEqual([
      [101, 'Diplomatic mission bonus', 'Use diplomatic missions while they are more effective.'],
      [102, 'Protect the city-state', 'Keep barbarians away from the city when the quest ends.'],
      [103, 'Generate a Great Person', 'Generate a Great Merchant.'],
      [104, 'Build a national wonder', 'Build the Grand Temple.'],
    ]);
    expect(JSON.stringify(projected)).not.toMatch(/Secret Rival|Hidden City|Married/);
  });

  it('reads only the receiver seat', () => {
    const quests = { Player0: [pyramids], Player1: [porcelain], Player2: [] };
    expect(projectReceiverQuests(quests, 0)?.deadlines).toEqual([105]);
    expect(projectReceiverQuests(quests, 1)?.deadlines).toEqual([110]);
    expect(projectReceiverQuests(quests, 2)).toEqual({ deadlines: [], terms: [] });
  });

  it('reads a wonder quest without a target as a deadline with no term', () => {
    expect(projectReceiverQuests({ Player0: [{ ...pyramids, Target: undefined }] }, 0))
      .toEqual({ deadlines: [105], terms: [] });
  });

  it('gives empty facts for a confirmed empty or untimed list', () => {
    expect(projectReceiverQuests({ Player0: [] }, 0)).toEqual({ deadlines: [], terms: [] });
    expect(projectReceiverQuests({ Player0: [quest('ROUTE', undefined)] }, 0))
      .toEqual({ deadlines: [], terms: [] });
  });

  it.each([
    ['a missing seat', { Player1: [pyramids] }],
    ['an unconverted empty object', { Player0: {} }],
    ['a malformed entry', { Player0: [pyramids, { Type: 'X' }] }],
    ['a non-integer end turn', { Player0: [{ ...pyramids, EndTurn: 105.5 }] }],
    ['a wonder quest naming a player', { Player0: [porcelain, { ...pyramids, Target: { Kind: 'Player', Name: 'Egypt' } }] }],
    ['an unknown target kind', { Player0: [porcelain, { ...pyramids, Target: { Kind: 'Civ', Name: 'Egypt' } }] }],
    ['a target on an untargeted quest', { Player0: [porcelain, quest('TRADE_ROUTE', 105, { Target: { Kind: 'City', Name: 'Thebes' } })] }],
    ['an older text listing', { Player0: ['They want you to build Pyramids. (Turns remaining: 3)'], Player1: [] }],
    ['an older raw tooltip', { Player0: 'Global Quests:[NEWLINE]* Connect a resource 2 turns remaining' }],
    ['no quests value', null],
  ])('treats %s as unknown', (_label, quests) => {
    expect(projectReceiverQuests(quests, 0)).toBeUndefined();
  });
});
