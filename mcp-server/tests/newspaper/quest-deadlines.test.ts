import { describe, expect, it } from 'vitest';
import { projectReceiverQuests } from '../../src/newspaper/evidence/quest-deadlines.js';

/** Wrap the receiver's listing with one other seat so attribution can be verified. */
function seats(receiver: string[], other: string[] = ['* Build a Wonder']): Record<string, string[]> {
  return { Player0: receiver, Player1: other, Player2: [] };
}

describe('receiver quest deadline projection', () => {
  it('should add receiver countdowns to the observation turn, sorted and deduplicated', () => {
    const deadlines = projectReceiverQuests(seats([
      'They want you to build Pyramids. (Turns remaining: 3) Potential Quest Reward: * 44 Influence',
      '* Connect a resource 1 turn remaining',
      '* Trade route 3 turns remaining',
    ]), 0, 20)?.deadlines;
    expect(deadlines).toEqual([21, 23]);
  });

  it.each([
    ['a listing', {
      Player0: ['* Connect a resource 3 turns remaining'],
      Player1: ['* Build a Wonder 5 turns remaining'],
      Player2: ['* Denounce a City-State'],
    }, [23]],
    ['a raw tooltip separated by newline markers', {
      Player0: 'Global Quests:[NEWLINE]* Build a Wonder[NEWLINE]Personal Quests:[NEWLINE]* Connect a resource 2 turns remaining',
      Player1: ['* Denounce a City-State'],
    }, [22]],
  ])('should read only the receiver seat from %s and never another major countdown', (_label, quests, deadlines) => {
    expect(projectReceiverQuests(quests, 0, 20)?.deadlines).toEqual(deadlines);
  });

  it.each([
    ['an identical listing', {
      Player0: ['* Build a Wonder 3 turns remaining'], Player1: ['* Build a Wonder 3 turns remaining'],
      Player2: ['* Build a Wonder 3 turns remaining'],
    }],
    ['listings that differ only in tags, headings and line grouping', {
      Player0: '[COLOR_POSITIVE_TEXT]Personal Quests:[ENDCOLOR][NEWLINE]They want you to build Pyramids. (Turns remaining: 3)[NEWLINE]Potential Quest Reward:[NEWLINE][ICON_BULLET] 44 Influence',
      Player1: ['They want you to build Pyramids. (Turns remaining: 3) Potential Quest Reward: *44 Influence'],
    }],
  ])('should reject a broadcast tooltip recorded as %s under every seat', (_label, quests) => {
    expect(projectReceiverQuests(quests, 0, 20)).toBeUndefined();
  });

  it('should allow shared quest text when the full listings prove separate seat observations', () => {
    const noQuests = ['There are currently no quests this city-state has given to you.'];
    expect(projectReceiverQuests({
      Player0: ['* Build a Wonder 3 turns remaining', '* Denounce a City-State'],
      Player1: ['* Denounce a City-State', '* Connect a resource'],
      Player2: noQuests, Player3: noQuests,
    }, 0, 20)?.deadlines).toEqual([23]);
  });

  it.each([
    ['only the receiver seat', { Player0: ['* Build a Wonder 3 turns remaining'] }],
    ['an unreadable second seat', { Player0: ['* Build a Wonder 3 turns remaining'], Player1: 3 }],
    ['an unnumbered second seat', { Player0: ['* Build a Wonder 3 turns remaining'], CityState2: ['* Connect a resource'] }],
    ['no receiver seat', { Player1: ['* Build a Wonder 3 turns remaining'], Player2: ['* Connect a resource'] }],
  ])('should require two valid numbered seat listings including the receiver, not %s', (_label, quests) => {
    expect(projectReceiverQuests(quests, 0, 20)?.deadlines).toBeUndefined();
  });

  it('should return an empty list only for an explicitly empty receiver listing', () => {
    expect(projectReceiverQuests(seats([]), 0, 20)?.deadlines).toEqual([]);
    expect(projectReceiverQuests(seats(['There are currently no quests this city-state has given to you. They may refrain if you have bullied them recently.']), 0, 20)?.deadlines).toEqual([]);
    expect(projectReceiverQuests({
      Player0: '  ', Player1: ['* Build a Wonder'],
    }, 0, 20)?.deadlines).toEqual([]);
  });

  it('should ignore unsupported countdown wording and unusable values', () => {
    const deadlines = projectReceiverQuests(seats([
      '* Build a Wonder 3 turns left',
      '* Establish an embassy: Estimated in 3 turns',
      '* Connect a resource 3 turn remaining',
      '* Denounce a City-State 1 turns remaining',
      '* Trade route 0 turns remaining',
      '* Construct a building 10000 turns remaining',
      '* Research a technology soon',
    ]), 0, 20)?.deadlines;
    expect(deadlines).toBeUndefined();
  });

  it('should keep the same absolute deadline as the recorded countdown ticks down', () => {
    const earlier = projectReceiverQuests(seats(['* Connect a resource 3 turns remaining']), 0, 20)?.deadlines;
    const later = projectReceiverQuests(seats(['* Connect a resource 2 turns remaining']), 0, 21)?.deadlines;
    expect(earlier).toEqual([23]);
    expect(later).toEqual([23]);
  });

  it('should reject unreadable input and invalid observation turns', () => {
    expect(projectReceiverQuests(null, 0, 20)?.deadlines).toBeUndefined();
    expect(projectReceiverQuests([], 0, 20)?.deadlines).toBeUndefined();
    expect(projectReceiverQuests(undefined, 0, 20)?.deadlines).toBeUndefined();
    expect(projectReceiverQuests(seats(['* Connect a resource 3 turns remaining']), 0, -1)?.deadlines).toBeUndefined();
  });
});

describe('receiver quest terms projection', () => {
  it('should read the objective and reward from a marked-up tooltip', () => {
    const raw = '[COLOR_POSITIVE_TEXT]Personal Quests:[ENDCOLOR][NEWLINE]' +
      'They want you to connect [ICON_RES_PORCELAIN] Porcelain to your trade network.[NEWLINE]' +
      '(Turns remaining: 51)[NEWLINE]Potential Quest Reward:[NEWLINE]' +
      '[ICON_BULLET] 27 [ICON_INFLUENCE] Influence[NEWLINE][ICON_BULLET] 114 [ICON_GOLD] Gold';
    expect(projectReceiverQuests({ Player0: raw, Player1: [] }, 0, 20)).toEqual({
      deadlines: [71],
      terms: [{ deadline: 71, type: 'Connect a resource', condition: expect.stringContaining('Porcelain'), reward: '27 Influence, 114 Gold' }],
    });
  });

  it('should keep two objectives that share a deadline without moving a later reward to an earlier quest', () => {
    const quests = seats([
      'Protect them from a barbarian horde! If there are barbarians next to the city when the quest ends, the city will be sacked! (Turns remaining: 21) ' +
      'They want you to build Temple of Artemis. (Turns remaining: 51) Potential Quest Reward: * 36 Influence * 63 Faith ' +
      'They want you to connect Porcelain to your trade network. (Turns remaining: 51) Potential Quest Reward: * 27 Influence * 114 Gold',
    ]);
    const projected = projectReceiverQuests(quests, 0, 20);
    expect(projected?.deadlines).toEqual([41, 71]);
    expect(projected?.terms.map(({ deadline, type, reward }) => ({ deadline, type, reward }))).toEqual([
      { deadline: 41, type: 'Protect the city-state', reward: undefined },
      { deadline: 71, type: 'Build a wonder', reward: '36 Influence, 63 Faith' },
      { deadline: 71, type: 'Connect a resource', reward: '27 Influence, 114 Gold' },
    ]);
  });

  it('should keep deadlines while leaving out private targets and ambiguous reward text', () => {
    const quests = seats([
      'They want you to build Secret Project. (Turns remaining: 3) Potential Quest Reward: * 44 Influence',
      'They want you to build Pyramids. (Turns remaining: 5) Potential Quest Reward: * 42 Influence from the secret treaty',
      'They want you to connect Cotton to your trade network. (Turns remaining: 7) Another quest Potential Quest Reward: * 20 Gold',
    ]);
    const projected = projectReceiverQuests(quests, 0, 20);
    expect(projected?.deadlines).toEqual([23, 25, 27]);
    expect(projected?.terms.map(({ deadline, type, reward }) => ({ deadline, type, reward }))).toEqual([
      { deadline: 25, type: 'Build a wonder', reward: undefined },
      { deadline: 27, type: 'Connect a resource', reward: undefined },
    ]);
    expect(JSON.stringify(projected)).not.toMatch(/Secret Project|secret treaty|Another quest/);
  });

  it('should recognize trade routes, diplomatic missions, Great People, and national wonders without copying other targets', () => {
    const quests = seats([
      'They want you to start a land or sea trade route to their city. (Turns remaining: 1)',
      'Diplomatic Missions are temporarily more effective. (Turns remaining: 2)',
      'They want you to generate a Great Merchant. (Turns remaining: 3)',
      'They want you to build the Grand Temple. (Turns remaining: 4)',
      "They want you to build the Scrivener's Office. (Turns remaining: 5)",
      'They want you to generate a Great Double Agent. (Turns remaining: 6)',
    ]);
    const projected = projectReceiverQuests(quests, 0, 20);
    expect(projected?.deadlines).toEqual([21, 22, 23, 24, 25, 26]);
    expect(projected?.terms.map(({ deadline, type }) => [deadline, type])).toEqual([
      [21, 'Establish a trade route'],
      [22, 'Diplomatic mission bonus'],
      [23, 'Generate a Great Person'],
      [24, 'Build a national wonder'],
      [25, 'Build a national wonder'],
    ]);
    expect(JSON.stringify(projected)).not.toContain('Double Agent');
  });

  it('should preserve localized reward amounts and scopes for each quest', () => {
    const quests = seats([
      'They want you to generate a Great Engineer. (Turns remaining: 3) Potential Quest Reward: ' +
      '* 42 Production in Capital * 12 Great Person Points in all Cities * 14 Food in Capital ' +
      'They want you to build the Grand Temple. (Turns remaining: 9) Potential Quest Reward: ' +
      '* 7 Happiness in Capital * 18 Tourism with all known Civilizations * 1 Juggernaut Unit(150 Bonus XP) ' +
      '* 8 Great People Points in Capital * 10 Experience for all Military Units',
    ]);
    expect(projectReceiverQuests(quests, 0, 20)?.terms.map(term => [term.deadline, term.reward])).toEqual([
      [23, '42 Production in Capital, 12 Great Person Points in all Cities, 14 Food in Capital'],
      [29, '7 Happiness in Capital, 18 Tourism with all known Civilizations, 1 Juggernaut Unit (150 Bonus XP), ' +
        '8 Great People Points in Capital, 10 Experience for all Military Units'],
    ]);
  });
});
