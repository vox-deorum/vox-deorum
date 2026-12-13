import { describe, expect, it } from 'vitest';
import { newspaperAnonymousSubject } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { batchStories, check, city, event, evidence, fired, records, story } from '../../../../helpers/newspaper-rule-stories.js';

const pledgesAndGifts = 'city-state-protection-buyouts-and-gifts';

describe('city-state stories', () => {
  it('should report missions and an embassy without repeating the same Great Person expenditure', async () => {
    const ids = ['city-state-diplomatic-mission', 'city-state-embassy-established', 'great-person-expended'];
    const events = [
      event('DiplomaticMissionCompleted', 21, 19, {
        PlayerID: 0, MinorPlayerID: 10, UnitID: 1, Unit: 'Envoy', IsGreatDiplomat: false, Influence: 43,
      }),
      event('DiplomaticMissionCompleted', 22, 19, {
        PlayerID: 0, MinorPlayerID: 10, UnitID: 2, Unit: 'Great Diplomat',
        Person: 'Jane Addams', IsGreatDiplomat: true, Influence: 77,
      }),
      event('GreatPersonExpended', 23, 19, { PlayerID: 0, UnitID: 2, Person: 'Jane Addams' }),
      event('CityStateEmbassyEstablished', 24, 20, { PlayerID: 0, MinorPlayerID: 11, UnitID: 3, Person: 'John Jay' }),
      event('GreatPersonExpended', 25, 20, { PlayerID: 0, UnitID: 3, Person: 'John Jay' }),
      event('GreatPersonExpended', 26, 20, { PlayerID: 0, UnitID: 4, Person: 'Mary Shelley' }),
    ];
    const result = await check(ids, evidence({ events }));
    expect(fired(result, ids[0])).toMatchObject([
      { subject: 'event/21', expressions: expect.arrayContaining([
        expect.objectContaining({ field: 'values.influence', value: 43 }),
        expect.objectContaining({ field: 'values.great', value: false }),
      ]) },
      { subject: 'event/22', expressions: expect.arrayContaining([
        expect.objectContaining({ field: 'values.influence', value: 77 }),
        expect.objectContaining({ field: 'values.person', value: 'Jane Addams' }),
      ]) },
    ]);
    expect(fired(result, ids[1])).toMatchObject([{ subject: 'event/24' }]);
    expect(fired(result, ids[2])).toMatchObject([{ subject: 'event/26' }]);
  });

  it('should report a city-state meeting once and keep welcome gifts without a matching meeting', async () => {
    const meeting = event('TeamMeet', 75, 19, { CurrentTeamID: 111, OtherTeamID: 100 });
    const welcome = event('MinorGift', 76, 19, { MajorPlayerID: 0, MinorPlayerID: 11 });
    const ids = ['first-contact', pledgesAndGifts];
    const result = await check(ids, evidence({ events: [welcome, meeting] }));
    expect(story(result, 'first-contact')).toBeDefined();
    // The welcome gift belongs to the meeting, so it does not also make a gift story.
    expect(story(result, pledgesAndGifts)).toBeUndefined();

    const unmatched = await check(ids, evidence({ events: [meeting, welcome,
      event('MinorGift', 77, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
      event('MinorGift', 78, 19, { MajorPlayerID: 1, MinorPlayerID: 11 }),
      event('MinorGift', 79, 20, { MajorPlayerID: 0, MinorPlayerID: 11 }),
    ] }));
    expect(fired(unmatched, pledgesAndGifts, true)).toMatchObject([
      { key: 'MinorGift/0/19', matches: [{ subject: 'event/77' }] },
      { key: 'MinorGift/1/19', matches: [{ subject: 'event/78' }] },
      { key: 'MinorGift/0/20', matches: [{ subject: 'event/79' }] },
    ]);
  });

  it('should rate a gift to a nearby city-state above a gift to a distant one', async () => {
    /** Rate Brazil's gift to Geneva when Geneva's city lies the given number of tiles from Paris. */
    const gift = async (x: number) => {
      const result = await check([pledgesAndGifts], evidence({
        cities: [city(1, 0, 20, 0, 'Paris'), city(2, 10, 20, x, 'Geneva')],
        events: [event('PlayerGifted', 86, 20, { GivingPlayerID: 1, ReceivingPlayerID: 10, GoldAmount: 250 })],
      }));
      return fired(result, pledgesAndGifts, true)[0].importance!;
    };
    expect(await gift(4)).toBeGreaterThan(await gift(30));
  });

  it('should combine the loss of an ally with its new patron and our withdrawal of protection', async () => {
    const ids = ['city-state-ally-lost', 'foreign-major-wins-city-state', pledgesAndGifts];
    const result = await check(ids, evidence({ events: [
      event('SetAlly', 81, 19, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: -1 }),
      event('SetAlly', 82, 19, { MinorPlayerID: 10, OldAllyPlayerID: -1, NewAllyPlayerID: 1 }),
      event('PlayerRevoked', 83, 20, { MinorPlayerID: 10, MajorPlayerID: 0 }),
    ] }));
    expect(result.state.issues[0].items).toContainEqual(expect.objectContaining({ ruleIds: expect.arrayContaining(ids) }));
  });

  it('should separate a withdrawn pledge from a standing one and keep the other protector', async () => {
    const result = await check([pledgesAndGifts], evidence({ events: [
      event('PlayerProtected', 81, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
      event('PlayerProtected', 82, 19, { MajorPlayerID: 1, MinorPlayerID: 10 }),
      event('PlayerRevoked', 83, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
      event('PlayerRevoked', 84, 19, { MajorPlayerID: 0, MinorPlayerID: 11 }),
    ] }));
    // Our pledge to Geneva and its withdrawal on the same turn cancel into one reversal; Sidon's withdrawal stands alone.
    const found = batchStories(result, pledgesAndGifts);
    expect(found.map(batch => batch.events)).toHaveLength(3);
    expect(found.map(batch => batch.events)).toEqual(expect.arrayContaining([['event/82'], ['event/83'], ['event/84']]));
    // Each batch, the reversal included, reaches the editor as a printable story.
    expect(found.filter(batch => !batch.story)).toEqual([]);
    const reversal = found.find(batch => batch.events[0] === 'event/83')!.story!;
    const withdrawal = found.find(batch => batch.events[0] === 'event/84')!.story!;
    expect(reversal.template).not.toBe(withdrawal.template);
  });

  it('should batch like actions for each known major and keep an unmet city-state anonymous', async () => {
    const events = [
      event('PlayerProtected', 81, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
      event('PlayerProtected', 82, 19, { MajorPlayerID: 0, MinorPlayerID: 11 }),
      event('PlayerRevoked', 83, 19, { MajorPlayerID: 1, MinorPlayerID: 10, PledgeNowBroken: true }),
      event('PlayerBoughtOut', 84, 20, { BuyingPlayerID: 1, MinorPlayerID: 11 }),
      event('MinorGift', 85, 19, { MajorPlayerID: 0, MinorPlayerID: 11 }),
      event('PlayerGifted', 86, 20, { GivingPlayerID: 0, ReceivingPlayerID: 10, GoldAmount: 250 }),
      event('PlayerGifted', 87, 20, { GivingPlayerID: 0, ReceivingPlayerID: newspaperAnonymousSubject }),
      event('PlayerProtected', 88, 19, { MajorPlayerID: newspaperAnonymousSubject, MinorPlayerID: 10 }),
      event('PlayerProtected', 89, 19, { MajorPlayerID: 0, MinorPlayerID: 1 }),
      event('MinorGift', 90, 19, { MajorPlayerID: newspaperAnonymousSubject, MinorPlayerID: 10 }),
      event('PlayerGifted', 91, 20, { GivingPlayerID: 1, ReceivingPlayerID: newspaperAnonymousSubject }),
      event('PlayerGifted', 92, 20, { GivingPlayerID: 0, ReceivingPlayerID: newspaperAnonymousSubject }),
      event('PlayerGifted', 93, 20, { GivingPlayerID: 2, ReceivingPlayerID: newspaperAnonymousSubject }),
      event('PlayerGifted', 94, 20, { GivingPlayerID: 2, ReceivingPlayerID: newspaperAnonymousSubject }),
    ];
    const result = await check([pledgesAndGifts], evidence({ events }));
    const found = batchStories(result, pledgesAndGifts);
    // An unnamed major's actions and a pledge to a major civilization stay out of every batch.
    expect(found.map(batch => batch.events)).toHaveLength(7);
    expect(found.map(batch => batch.events)).toEqual(expect.arrayContaining([
      ['event/81', 'event/82'], ['event/83'], ['event/85'], ['event/84'],
      ['event/86', 'event/87', 'event/92'], ['event/91'], ['event/93', 'event/94'],
    ]));
    // The pledge, revocation, buyout, welcome gift and gift batches each reach the editor as a printable story.
    expect(found.filter(batch => !batch.story)).toEqual([]);

    /** Read the recipients a gift batch reports. */
    const recipients = (first: string) =>
      String(found.find(batch => batch.events[0] === first)!.values['group.values.cityStates']);
    const otherNames = /Geneva|Sidon|Riga|Kabul|Unmet/;
    // Our gifts name Geneva and count the two unnamed recipients without naming them.
    const ours = recipients('event/86');
    expect(ours).toContain('Geneva');
    expect(ours.replace('Geneva', '')).not.toMatch(otherNames);
    expect(ours).toMatch(/\b2\b/);
    // One unnamed recipient and two unnamed recipients are reported, never named.
    const single = recipients('event/91');
    expect(single).toBeTruthy();
    expect(single).not.toMatch(otherNames);
    expect(single).not.toMatch(/\b2\b/);
    const pair = recipients('event/93');
    expect(pair).not.toMatch(otherNames);
    expect(pair).toMatch(/\b2\b/);
  });
});

describe('Congress sittings', () => {
  it('should combine Congress decisions from the same sitting without absorbing an earlier vote', async () => {
    const ids = ['congress-resolution-passed', 'congress-resolution-defeated'];
    const sponsor = { ProposerPlayerID: 0, ProposerName: 'France' };
    const result = await check(ids, evidence({ events: [
      event('ResolutionResult', 81, 19, { ...sponsor, IsEnact: true, Passed: true, ResolutionType: 'World Fair' }),
      event('ResolutionResult', 82, 20, { ...sponsor, IsEnact: true, Passed: true, ResolutionType: 'Open Door' }),
      event('ResolutionResult', 83, 20, { ...sponsor, IsEnact: false, Passed: false, ResolutionType: 'Passport System' }),
    ] }));
    const reports = result.state.issues[0].items.filter(item => item.ruleIds?.some(rule => ids.includes(rule)));
    expect(reports).toHaveLength(2);
    const eventIds = reports.map(report => report.sources.filter(source => source.table === 'GameEvents').map(source => source.id).sort());
    expect(eventIds).toEqual(expect.arrayContaining([[81], [82, 83]]));
    expect(records(result, 'congress-resolution-defeated')).toHaveLength(1);
  });
});
