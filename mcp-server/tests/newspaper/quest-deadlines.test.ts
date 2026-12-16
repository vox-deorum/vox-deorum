import { describe, expect, it } from 'vitest';
import { projectReceiverQuests } from '../../src/newspaper/evidence/quest-deadlines.js';
import type { CityStateQuest } from '../../src/knowledge/schema/timed.js';

/** Build a timed quest record as get-player-summary.lua stores it. */
function quest(type: string, endTurn: number | undefined, fields: Partial<CityStateQuest> = {}): CityStateQuest {
  const base: CityStateQuest = { Type: `MINOR_CIV_QUEST_${type}`, Scope: 'Personal', Description: type, Text: type, ...fields };
  return endTurn === undefined ? base : { ...base, TurnsRemaining: endTurn - 99, EndTurn: endTurn };
}

const pyramids = quest('CONSTRUCT_WONDER', 105, {
  Target: { Kind: 'Building', ID: 7, Name: 'Pyramids' }, Rewards: ['44 Influence', '220 Gold'],
});
const porcelain = quest('CONNECT_RESOURCE', 110, { Target: { Kind: 'Resource', ID: 4, Name: 'Porcelain' } });

describe('receiver quest projection from records', () => {
  it('reads the receiver’s engine end turns, sorted and deduplicated, with terms and rewards', () => {
    const shared = quest('TRADE_ROUTE', 105);
    expect(projectReceiverQuests({ Version: 1, Player0: [porcelain, pyramids, shared] }, 0)).toEqual({
      deadlines: [105, 110],
      terms: [
        { deadline: 110, type: 'Connect a resource', condition: 'Connect Porcelain to your trade network.' },
        { deadline: 105, type: 'Build a wonder', condition: 'Build Pyramids.', reward: '44 Influence, 220 Gold' },
        { deadline: 105, type: 'Establish a trade route', condition: 'Start a land or sea trade route to the city-state.' },
      ],
    });
  });

  it('gives the same deadline as the countdown ticks down between checkpoints', () => {
    const earlier = { ...pyramids, TurnsRemaining: 6 };
    const later = { ...pyramids, TurnsRemaining: 5 };
    expect(projectReceiverQuests({ Version: 1, Player0: [earlier] }, 0)?.deadlines).toEqual([105]);
    expect(projectReceiverQuests({ Version: 1, Player0: [later] }, 0)?.deadlines).toEqual([105]);
  });

  it('describes recognized kinds only, while every timed quest still counts toward deadlines', () => {
    const projected = projectReceiverQuests({ Version: 1, Player0: [
      quest('INFLUENCE', 101), quest('HORDE', 102),
      quest('GREAT_PERSON', 103, { Target: { Kind: 'Unit', ID: 1, Name: 'Great Merchant' } }),
      quest('CONSTRUCT_NATIONAL_WONDER', 104, { Target: { Kind: 'Building', ID: 2, Name: 'Grand Temple' } }),
      quest('KILL_CITY_STATE', 106, { Target: { Kind: 'Player', ID: 30, Name: 'Secret Rival' } }),
      quest('FIND_CITY', 107, { Target: { Kind: 'City', Name: 'Hidden City' } }),
      quest('ROUTE', undefined),
      { Type: 'NOTICE_MARRIED', Scope: 'Event', Description: 'Married', Text: 'Married' },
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
    const quests = { Version: 1, Player0: [pyramids], Player1: [porcelain], Player2: [] };
    expect(projectReceiverQuests(quests, 0)?.deadlines).toEqual([105]);
    expect(projectReceiverQuests(quests, 1)?.deadlines).toEqual([110]);
    expect(projectReceiverQuests(quests, 2)).toEqual({ deadlines: [], terms: [] });
  });

  it('gives empty facts for a confirmed empty or untimed list', () => {
    expect(projectReceiverQuests({ Version: 1, Player0: [] }, 0)).toEqual({ deadlines: [], terms: [] });
    expect(projectReceiverQuests({ Version: 1, Player0: [quest('ROUTE', undefined)] }, 0))
      .toEqual({ deadlines: [], terms: [] });
  });

  it.each([
    ['a missing seat', { Version: 1, Player1: [pyramids] }],
    ['an unconverted empty object', { Version: 1, Player0: {} }],
    ['a malformed record', { Version: 1, Player0: [pyramids, { Type: 'X' }] }],
    ['a countdown without an end turn', { Version: 1, Player0: [{ ...pyramids, EndTurn: undefined }] }],
    ['a wonder quest naming a player', { Version: 1, Player0: [porcelain, { ...pyramids, Target: { Kind: 'Player', ID: 1, Name: 'Egypt' } }] }],
    ['a wonder quest without a target', { Version: 1, Player0: [porcelain, { ...pyramids, Target: undefined }] }],
    ['an unknown target kind', { Version: 1, Player0: [porcelain, { ...pyramids, Target: { Kind: 'Civ', Name: 'Egypt' } }] }],
    ['a target on an untargeted quest', { Version: 1, Player0: [porcelain, quest('TRADE_ROUTE', 105, { Target: { Kind: 'City', Name: 'Thebes' } })] }],
    ['nonnumeric progress', { Version: 1, Player0: [porcelain, quest('CONTEST_CULTURE', 120, { Progress: { Score: '120' } as any })] }],
    ['an unknown progress field', { Version: 1, Player0: [porcelain, quest('CONTEST_CULTURE', 120, { Progress: { Rank: 1 } as any })] }],
    ['an older text listing', { Player0: ['They want you to build Pyramids. (Turns remaining: 3)'], Player1: [] }],
    ['an older empty listing', { Player0: [], Player1: ['* Build a Wonder'] }],
    ['an older raw tooltip', { Player0: 'Global Quests:[NEWLINE]* Connect a resource 2 turns remaining' }],
    ['another version', { Version: 2, Player0: [pyramids] }],
    ['no quests value', null],
  ])('treats %s as unknown', (_label, quests) => {
    expect(projectReceiverQuests(quests, 0)).toBeUndefined();
  });
});
