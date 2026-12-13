import { describe, expect, it } from 'vitest';
import type {
  NewspaperCongressObservation, NewspaperEvidence, NewspaperSnapshot,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { gameEvent } from '../../../../helpers/newspaper-editorial.js';
import {
  articleText, check, congressObservation, firedSubjects, fixture, playerRow, publishedArticle, rule, subjectValue,
} from '../../../../helpers/newspaper-politics.js';

describe('politics desk: Congress', () => {
  const cutoff = 20;
  const previous = 17;

  /** Build a cutoff player and a Congress observation carrying the supplied agenda. */
  function congressFixture(fields: Partial<NewspaperCongressObservation>): NewspaperEvidence {
    return fixture({
      cutoff, previous,
      players: [playerRow(0, cutoff)],
      congress: { observations: [congressObservation(cutoff, 10, fields)] },
    });
  }

  it('should report an expected session next turn and an open vote', async () => {
    const imminent = await check(congressFixture({
      league: 'World Congress', expectedSessionTurn: cutoff + 1,
    }));
    const session = firedSubjects(rule(imminent, 'congress-session-imminent'));
    expect(session).toHaveLength(1);
    expect(session[0].subject).toBe('world');
    expect(subjectValue(session[0], 'league')).toBe('World Congress');
    expect(subjectValue(session[0], 'count')).toBe(0);

    const voting = await check(congressFixture({ votingNow: true }));
    expect(firedSubjects(rule(voting, 'congress-voting-opens')).map(subject => subject.subject)).toEqual(['world']);
  });

  it('should report named new proposals and rank our own higher', async () => {
    /** Supply the same new proposal with a different sponsor. */
    const withProposal = (proposer?: string) => fixture({
      cutoff, previous,
      players: [playerRow(0, cutoff)],
      congress: {
        baseline: congressObservation(previous, 11, {
          proposals: [{ name: 'Arts Funding', isEnact: true }],
        }),
        observations: [congressObservation(cutoff, 12, {
          proposals: [
            { name: 'Arts Funding', isEnact: true },
            { name: 'Unattributed Motion', isEnact: true },
            { name: 'World Religion', isEnact: true, proposer },
          ],
        })],
      },
    });
    const record = rule(await check(withProposal('France')), 'congress-new-proposals');
    const fired = firedSubjects(record);
    expect(fired).toHaveLength(1);
    expect(fired[0].subject).toBe('world');
    expect(subjectValue(fired[0], 'count')).toBe(1);
    expect(subjectValue(fired[0], 'proposal')).toBe('World Religion');
    expect(subjectValue(fired[0], 'proposer')).toBe('France');
    expect(subjectValue(fired[0], 'ours')).toBe(true);

    const foreign = firedSubjects(rule(await check(withProposal('Brazil')), 'congress-new-proposals'));
    expect(foreign).toHaveLength(1);
    expect(subjectValue(foreign[0], 'ours')).toBe(false);
    expect(fired[0].importance).toBeGreaterThan(foreign[0].importance!);
    expect(firedSubjects(rule(await check(withProposal()), 'congress-new-proposals'))).toEqual([]);
  });

  it('should distinguish a passed resolution from a defeated one and prefer our own proposal', async () => {
    const passed = gameEvent(900, 'ResolutionResult', 19, {
      IsEnact: true, Passed: true, ResolutionType: 'World Religion',
      ProposerPlayerID: 0, ProposerName: 'France', Decision: 1,
    });
    const passing = await check(fixture({
      cutoff, previous,
      players: [playerRow(0, cutoff)],
      beforePlayers: [playerRow(0, previous)],
      events: [passed],
    }));
    const passRecord = rule(passing, 'congress-resolution-passed');
    const passedFired = firedSubjects(passRecord);
    expect(passedFired).toHaveLength(1);
    expect(passedFired[0].subject).toBe('event/900');
    expect(subjectValue(passedFired[0], 'resolution')).toBe('World Religion');
    expect(subjectValue(passedFired[0], 'isEnact')).toBe(true);
    expect(subjectValue(passedFired[0], 'proposer')).toBe('France');
    expect(subjectValue(passedFired[0], 'ours')).toBe(true);

    const defeated = gameEvent(901, 'ResolutionResult', 19, {
      IsEnact: false, Passed: false, ResolutionType: 'Embargo City-States',
      ProposerPlayerID: 1, ProposerName: 'Brazil', Decision: 2,
    });
    const unresolved = gameEvent(902, 'ResolutionResult', 19, { IsEnact: false, Passed: false, ResolutionType: 5 });
    const unnamed = gameEvent(903, 'ResolutionResult', 19, {
      IsEnact: false, Passed: false, ResolutionType: 'Travel Ban',
    });
    const defeating = await check(fixture({
      cutoff, previous,
      players: [playerRow(0, cutoff), playerRow(1, cutoff)],
      beforePlayers: [playerRow(0, previous), playerRow(1, previous)],
      events: [defeated, unresolved, unnamed],
    }));
    const failedFired = firedSubjects(rule(defeating, 'congress-resolution-defeated'));
    expect(failedFired.map(fired => fired.subject)).toEqual(['event/901', 'event/903']);
    expect(passedFired[0].importance).toBeGreaterThan(failedFired[0].importance!);
    expect(subjectValue(failedFired[0], 'resolution')).toBe('Embargo City-States');
    expect(subjectValue(failedFired[0], 'isEnact')).toBe(false);
    expect(subjectValue(failedFired[0], 'proposer')).toBe('Brazil');
    expect(subjectValue(failedFired[0], 'ours')).toBe(false);
    expect(subjectValue(failedFired[1], 'proposer')).toBeNull();
  });

  it('should report a host vote without a proposer when the choice is known', async () => {
    const ballot = gameEvent(910, 'ResolutionResult', 19, {
      IsEnact: true, Passed: true, ResolutionType: 'Choose Host', Decision: 1,
    });
    /** Supply the same ballot with different access to the winning civilization. */
    const withBallot = (players: NewspaperSnapshot[]) => fixture({ cutoff, previous, events: [ballot], players });
    const receiver = playerRow(0, cutoff);
    const known = withBallot([receiver, playerRow(1, 18)]);
    const hidden = withBallot([receiver]);
    const ruleId = 'congress-resolution-passed';
    const [knownVote] = firedSubjects(rule(await check(known), ruleId));
    const [hiddenVote] = firedSubjects(rule(await check(hidden), ruleId));
    expect(subjectValue(knownVote, 'decision')).toBe('Brazil');
    expect(subjectValue(hiddenVote, 'decision')).toBeNull();
    expect(subjectValue(knownVote, 'proposer')).toBeNull();
    expect(articleText(await publishedArticle(known, ruleId))).toContain('Brazil');
    expect(await publishedArticle(hidden, ruleId)).toBeUndefined();
  });

  it.each([
    { passed: true, confirmed: true, publicWinner: 'Brazil' },
    { passed: true, confirmed: true, publicWinner: undefined },
    { passed: true, confirmed: false, publicWinner: undefined },
    { passed: false, confirmed: false, publicWinner: undefined },
  ])('should publish a diplomatic winner only with confirmation (passed=$passed, confirmed=$confirmed, publicWinner=$publicWinner)', async ({
    passed, confirmed, publicWinner,
  }) => {
    const ruleId = passed ? 'congress-resolution-passed' : 'congress-resolution-defeated';
    const resolution = 'International Concord';
    const evidence = fixture({
      cutoff, previous, players: [playerRow(0, cutoff), playerRow(1, cutoff)],
      beforePlayers: publicWinner ? [] : [playerRow(1, 18)],
      events: [gameEvent(919, 'ResolutionResult', 19, {
        IsEnact: true, Passed: passed, ResolutionType: resolution, Decision: 1,
        ...(confirmed ? { DiplomaticVictory: true } : {}),
        ...(publicWinner ? { VictoryWinnerName: publicWinner } : {}),
      })],
    });
    const article = await publishedArticle(evidence, ruleId);
    const rendered = articleText(article);
    if (confirmed) {
      expect(rendered).toContain('Brazil');
    } else {
      expect(rendered).toContain(resolution);
      expect(rendered).not.toContain('Brazil');
    }
  });

  it.each([
    { resolution: 'Open Door', isEnact: true, passed: true, holder: undefined },
    { resolution: 'Open Door', isEnact: true, passed: false, holder: undefined },
    { resolution: 'Sphere of Influence', isEnact: true, passed: true, holder: 'Brazilian' },
    { resolution: 'Sphere of Influence', isEnact: false, passed: true, holder: 'Brazilian' },
    { resolution: 'Sphere of Influence', isEnact: false, passed: true, holder: undefined },
  ])('should publish $resolution on Geneva, enact=$isEnact, passed=$passed, holder=$holder', async ({
    resolution, isEnact, passed, holder,
  }) => {
    const proposer = isEnact ? 'Brazil' : 'France';
    const competing = resolution === 'Open Door' ? resolution : 'Indian Sphere of Influence';
    const label = `${holder ? `${holder} ` : ''}${resolution}: Geneva`;
    const evidence = fixture({
      cutoff, previous, players: [playerRow(0, cutoff), playerRow(1, cutoff), playerRow(10, cutoff)],
      beforePlayers: [playerRow(0, 18), playerRow(1, 18), playerRow(10, 18)],
      events: [gameEvent(920, 'ResolutionResult', 19, {
        IsEnact: isEnact, Passed: passed, ResolutionType: resolution,
        ProposerPlayerID: isEnact ? 1 : 0, ProposerName: proposer, Decision: 10,
      })],
      congress: { observations: [congressObservation(18, 20, {
        expectedSessionTurn: 19,
        proposals: [
          { name: `${competing}: Geneva Heights`, isEnact, proposer },
          ...(isEnact || !holder ? [{ name: label, isEnact, proposer }] : []),
        ],
        activeResolutions: !isEnact && holder ? [{ name: label, enactedTurn: 14 }] : [],
      })] },
    });

    const ruleId = passed ? 'congress-resolution-passed' : 'congress-resolution-defeated';
    const [receipt] = firedSubjects(rule(await check(evidence), ruleId));
    expect(subjectValue(receipt, 'resolution')).toBe(resolution);
    expect(subjectValue(receipt, 'measure')).toBe(label);
    expect(subjectValue(receipt, 'proposer')).toBe(proposer);
    const article = articleText(await publishedArticle(evidence, ruleId));
    expect(article).toContain('Geneva');
    expect(article).not.toContain('Geneva Heights');
    if (holder) expect(article).toContain(holder);
  });

  it.each([
    {
      resolution: 'Ban Luxury', label: 'Ban Luxury: [ICON_RES_WINE] [COLOR_POSITIVE_TEXT]Wine[ENDCOLOR]',
      expected: 'Wine', sameTurn: false,
    },
    {
      resolution: 'World Religion', label: 'World Religion (Church of Dawn: Reformed)',
      expected: 'Church of Dawn: Reformed', sameTurn: true,
    },
  ])('should name the recorded choice for legacy $resolution votes', async ({ resolution, label, expected, sameTurn }) => {
    const agenda = congressObservation(sameTurn ? 19 : 18, 21, {
      ...(sameTurn ? { votingNow: true } : { expectedSessionTurn: 19 }),
      proposals: [
        { name: label, isEnact: true, proposer: 'Brazil' },
        { name: `${resolution}: Rival Choice`, isEnact: true, proposer: 'France' },
        { name: `${resolution}: Repeal Choice`, isEnact: false, proposer: 'Brazil' },
      ],
    });
    const afterVote = congressObservation(19, 22, {
      source: { table: 'VictoryProgress', id: 22, turn: 19, createdAt: 19_001 },
    });
    const evidence = fixture({
      cutoff, previous, players: [playerRow(0, cutoff), playerRow(1, cutoff)], beforePlayers: [playerRow(1, 18)],
      events: [gameEvent(921, 'ResolutionResult', 19, {
        IsEnact: true, Passed: true, ResolutionType: resolution, ProposerPlayerID: 1, ProposerName: 'Brazil', Decision: 1,
      })],
      congress: sameTurn ? { observations: [afterVote], voteAgendas: [agenda] } : { observations: [agenda] },
    });
    const [receipt] = firedSubjects(rule(await check(evidence), 'congress-resolution-passed'));
    expect(subjectValue(receipt, 'measure')).toContain(expected);
    expect(subjectValue(receipt, 'measure')).not.toMatch(/\[(?:ICON|COLOR|ENDCOLOR)/);
    expect(subjectValue(receipt, 'decision')).toBeNull();
    const article = articleText(await publishedArticle(evidence, 'congress-resolution-passed'));
    expect(article).toContain(expected);
    expect(article).not.toContain('Rival Choice');
    expect(article).not.toContain('Repeal Choice');
  });

  it.each(['ambiguous', 'competing vote', 'different session', 'later turn', 'later on the same turn'])(
    'should leave the choice unnamed when the recorded agenda is %s', async (scenario) => {
      const resolution = 'Ban Luxury';
      const observation = congressObservation(scenario === 'later turn' ? 20 : 18, 22, {
        expectedSessionTurn: scenario === 'different session' ? 21 : 19,
        proposals: [
          { name: 'Ban Luxury: Wine', isEnact: true, proposer: 'France' },
          ...(scenario === 'ambiguous' ? [{ name: 'Ban Luxury: Silk', isEnact: true, proposer: 'France' }] : []),
        ],
      });
      if (scenario === 'later on the same turn') {
        observation.source = { ...observation.source, turn: 19, createdAt: 19_001 };
        observation.votingNow = true;
      }
      const evidence = fixture({
        cutoff, previous,
        events: [
          gameEvent(922, 'ResolutionResult', 19, {
            IsEnact: true, Passed: true, ResolutionType: resolution, ProposerPlayerID: 0, ProposerName: 'France', Decision: 1,
          }),
          ...(scenario === 'competing vote' ? [gameEvent(923, 'ResolutionResult', 19, {
            IsEnact: true, Passed: true, ResolutionType: resolution, ProposerPlayerID: 0, ProposerName: 'France', Decision: 2,
          })] : []),
        ],
        congress: { observations: [observation] },
      });
      const receipts = firedSubjects(rule(await check(evidence), 'congress-resolution-passed'));
      expect(receipts.map(receipt => subjectValue(receipt, 'measure')))
        .toEqual(scenario === 'competing vote' ? [resolution, resolution] : [resolution]);
    },
  );

  it.each([
    { isEnact: true, targetKnown: true, proposer: 'France' },
    { isEnact: true, targetKnown: true, proposer: undefined },
    { isEnact: false, targetKnown: true, proposer: undefined },
    { isEnact: true, targetKnown: false, proposer: undefined },
    { isEnact: true, targetKnown: false, proposer: 'France', publicAgenda: true },
  ])('should report sanctions only for a known target with contact=$targetKnown, agenda=$publicAgenda, enact=$isEnact, proposer=$proposer', async ({
    isEnact, targetKnown, proposer, publicAgenda,
  }) => {
    const sanction = gameEvent(911, 'ResolutionResult', 19, {
      IsEnact: isEnact, Passed: true, ResolutionType: 'Sanction', Decision: 1,
      ...(proposer ? { ProposerPlayerID: 0, ProposerName: proposer } : {}),
    });
    const evidence = fixture({
      cutoff, previous,
      players: [playerRow(0, cutoff), playerRow(1, targetKnown ? 18 : cutoff)],
      events: [sanction],
      ...(publicAgenda ? { congress: { observations: [congressObservation(18, 71, {
        expectedSessionTurn: 19, proposals: [{ name: 'Sanction: Brazil', isEnact, proposer }]
      })] } } : {}),
    });
    const article = await publishedArticle(evidence, 'congress-resolution-passed');
    if (targetKnown || publicAgenda) {
      const rendered = articleText(article);
      expect(rendered).toContain('Brazil');
      if (proposer) expect(rendered).toContain(proposer);
    } else {
      expect(article).toBeUndefined();
    }
  });

  it('should report sanctions and world resolutions against our identity', async () => {
    const player = playerRow(0, cutoff, {
      PolicyBranches: { Order: [] }, FoundedReligion: 'Taoism', MajorityReligion: 'Buddhism',
    });
    const withAgenda = (resolutions: NewspaperCongressObservation['activeResolutions']) =>
      fixture({
        cutoff, previous, players: [player],
        congress: { observations: [congressObservation(cutoff, 13, { activeResolutions: resolutions })] },
      });

    const sanctions = rule(await check(withAgenda([{ name: 'Sanction (France)' }])), 'congress-sanctions-on-us');
    const sanctionFired = firedSubjects(sanctions);
    expect(sanctionFired).toHaveLength(1);
    expect(sanctionFired[0]).toMatchObject({ subject: 'world', urgent: true });
    expect(subjectValue(sanctionFired[0], 'resolution')).toBe('Sanction (France)');

    const ideology = rule(await check(withAgenda([{ name: 'World Ideology: Order' }])), 'congress-world-ideology');
    const ideologyFired = firedSubjects(ideology);
    expect(ideologyFired).toHaveLength(1);
    expect(subjectValue(ideologyFired[0], 'resolution')).toBe('World Ideology: Order');
    expect(subjectValue(ideologyFired[0], 'ours')).toBe(true);

    const religion = rule(await check(withAgenda([{ name: 'World Religion: Buddhism' }])), 'congress-world-religion');
    const religionFired = firedSubjects(religion);
    expect(religionFired).toHaveLength(1);
    expect(subjectValue(religionFired[0], 'resolution')).toBe('World Religion: Buddhism');
    expect(subjectValue(religionFired[0], 'ours')).toBe(true);

    const project = rule(await check(withAgenda([{ name: "World's Fair" }])), 'congress-world-project');
    const projectFired = firedSubjects(project);
    expect(projectFired).toHaveLength(1);
    expect(subjectValue(projectFired[0], 'project')).toBe("World's Fair");

    /** Record a pending project with or without a named proposer. */
    const proposal = (proposer?: string) => fixture({
      cutoff, previous, players: [player],
      congress: {
        observations: [congressObservation(cutoff, 14, {
          proposals: [{ name: 'Treasure Fleet', isEnact: true, proposer }],
        })],
      },
    });
    const proposedFired = firedSubjects(rule(await check(proposal('Brazil')), 'congress-world-project'));
    expect(proposedFired).toHaveLength(1);
    expect(subjectValue(proposedFired[0], 'project')).toBe('Treasure Fleet');
    expect(subjectValue(proposedFired[0], 'proposer')).toBe('Brazil');
    expect(firedSubjects(rule(await check(proposal()), 'congress-world-project'))).toEqual([]);

    const unrelated = await check(withAgenda([{ name: 'Open Borders' }]));
    expect(firedSubjects(rule(unrelated, 'congress-world-project'))).toEqual([]);
  });

  it('should match active resolutions by type and complete choice', async () => {
    const evidence = fixture({
      cutoff, previous,
      players: [playerRow(0, cutoff, {
        PolicyBranches: { Order: [] }, FoundedReligion: 'Taoism', MajorityReligion: 'Buddhism',
      })],
      congress: { observations: [congressObservation(cutoff, 24, { activeResolutions: [
        { name: 'Sanction: New France' },
        { name: 'Sanction Relief: France' },
        { name: 'World Ideology: New Order' },
        { name: 'World Religion (Reformed Buddhism)' },
      ] })] },
    });
    const audit = await check(evidence);
    expect(firedSubjects(rule(audit, 'congress-sanctions-on-us'))).toEqual([]);
    const [ideology] = firedSubjects(rule(audit, 'congress-world-ideology'));
    expect(subjectValue(ideology, 'ours')).toBe(false);
    const [religion] = firedSubjects(rule(audit, 'congress-world-religion'));
    expect(subjectValue(religion, 'ours')).toBe(false);
    expect(subjectValue(religion, 'resolution')).toBe('World Religion (Reformed Buddhism)');
  });
});
