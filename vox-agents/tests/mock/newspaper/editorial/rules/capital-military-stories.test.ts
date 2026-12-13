import { describe, expect, it } from 'vitest';
import { check, city, event, evidence, fired, records, story } from '../../../../helpers/newspaper-rule-stories.js';

describe('capital and military stories', () => {
  it('should print the named handover with the capture and skip a liberation known only by ID', async () => {
    const ids = ['city-liberated', 'we-capture-capital', 'city-capture-involving-us'];
    const place = { CityName: 'Geneva', CityX: 2, CityY: 0 };
    const parties = { LiberatingPlayerID: 0, LiberatedPlayerID: 10 };
    const result = await check(ids, evidence({ events: [
      event('CityCaptureComplete', 27, 19, { ...place, OldOwnerID: 10, NewOwnerID: 0, IsCapital: true, IsConquest: true }),
      event('CityCaptureComplete', 28, 19, { ...place, OldOwnerID: 0, NewOwnerID: 10, IsConquest: false }),
      event('PlayerLiberated', 29, 19, { ...parties, ...place, CityID: 300 }),
      event('PlayerLiberated', 30, 20, { ...parties, CityID: 301 }),
    ] }));
    expect(fired(result, 'city-liberated').map(entry => entry.subject)).toEqual(['event/29']);
    const reports = result.state.issues[0].items.filter(item => item.ruleIds?.some(rule => ids.includes(rule)));
    expect(reports).toHaveLength(1);
    expect(reports[0].ruleIds).toEqual(expect.arrayContaining(ids));
  });

  it('should combine a city gain and loss without counting a single capture twice', async () => {
    const rule = 'city-capture-involving-us';
    const place = { CityID: 100, CityX: 2, CityY: 0, IsCapital: false };
    const gain = event('CityCaptureComplete', 27, 19, { ...place, IsConquest: false, OldOwnerID: 1, NewOwnerID: 0 });
    const loss = event('CityCaptureComplete', 28, 20, { ...place, IsConquest: true, OldOwnerID: 0, NewOwnerID: 1 });
    const single = await check([rule], evidence({ cities: [city(100, 0, 20, 2, 'Tours')], events: [gain] }));
    const repeated = await check([rule], evidence({ cities: [city(100, 1, 21, 2, 'Tours')], events: [gain, loss], to: 21 }));
    for (const [result, sources] of [[single, [gain.source]], [repeated, [gain.source, loss.source]]] as const) {
      const reports = records(result, rule);
      expect(reports).toHaveLength(1);
      expect(reports[0].triggerIds).toHaveLength(sources.length);
      expect(reports[0].sources.filter(source => source.table === 'GameEvents')).toEqual(expect.arrayContaining(sources));
      const article = result.issue?.items.find(item => item.id === reports[0].id);
      expect(article?.headline).toContainEqual(expect.objectContaining({ target: { type: 'city', cityId: '100' } }));
    }
  });

  it('should report our capital falling and our government moving as separate stories', async () => {
    const fall = 'our-capital-falls';
    const move = 'capital-moved';
    const ownCapitalLoss = event('CityCaptureComplete', 30, 19, {
      OldOwnerID: 0, NewOwnerID: 1, IsCapital: true, IsConquest: true, CityName: 'Orléans',
    });
    const relocation = event('CapitalChanged', 31, 19, {
      PlayerID: 0, NewCapitalCityID: 100, OldCapitalCityID: -1, NewCapitalCityX: 2, NewCapitalCityY: 0,
    });
    const capitalConquest = event('CityCaptureComplete', 32, 19, {
      OldOwnerID: 1, NewOwnerID: 0, IsCapital: true, IsConquest: true, City: { Name: 'Rome' },
    });
    const cityLoss = event('CityCaptureComplete', 33, 19, {
      OldOwnerID: 0, NewOwnerID: 2, IsCapital: false, IsConquest: true, City: { Name: 'Lyon' },
    });
    const ids = [fall, move, 'we-capture-capital', 'city-capture-involving-us'];
    const paired = await check(ids, evidence({
      cities: [city(100, 0, 19, 2, 'Tours')], events: [ownCapitalLoss, relocation, capitalConquest, cityLoss],
    }));
    expect(fired(paired, fall)).toMatchObject([{
      subject: 'event/30', urgent: true,
      sources: expect.arrayContaining([ownCapitalLoss.source]),
      expressions: expect.arrayContaining([expect.objectContaining({ field: 'values.place', value: 'Orléans' })]),
    }]);
    expect(fired(paired, move)).toMatchObject([{
      subject: 'event/31', urgent: false,
      sources: expect.arrayContaining([relocation.source]),
      expressions: expect.arrayContaining([expect.objectContaining({ field: 'values.newCapital', value: 'Tours' })]),
    }]);
    expect(fired(paired, fall)[0].sources).not.toContainEqual(relocation.source);
    expect(fired(paired, move)[0].sources).not.toContainEqual(ownCapitalLoss.source);
    expect(paired.status).toBe('published');
    if (paired.status === 'published') {
      const [fallRecord] = records(paired, fall);
      const [moveRecord] = records(paired, move);
      expect(fallRecord.id).not.toBe(moveRecord.id);
      const destination = expect.objectContaining({ target: { type: 'city', cityId: '100' } });
      expect(paired.issue.items.find(item => item.id === moveRecord.id)?.body.flat()).toContainEqual(destination);
      expect(paired.issue.items.find(item => item.id === fallRecord.id)?.body.flat()).not.toContainEqual(destination);
    }
    expect(fired(paired, 'we-capture-capital')).toMatchObject([{ subject: 'event/32' }]);
    expect(fired(paired, 'city-capture-involving-us')).toMatchObject([{ subject: 'event/33' }]);
  });

  it('should report capital moves independently of any capture and skip first capital assignments', async () => {
    const id = 'capital-moved';
    const capital = city(100, 0, 19, 2, 'Orléans');
    const firstCity = city(200, 2, 19, 4, 'Delhi');
    const events = [
      event('CapitalChanged', 51, 19, { PlayerID: 0, NewCapitalCityID: 100, OldCapitalCityID: 3, NewCapitalCityX: 2, NewCapitalCityY: 0 }),
      event('CapitalChanged', 52, 19, { PlayerID: 2, NewCapitalCityID: 200, OldCapitalCityID: -1, NewCapitalCityX: 4, NewCapitalCityY: 0 }),
      event('PlayerCityFounded', 53, 19, { PlayerID: 2, PlotX: 4, PlotY: 0 }),
    ];
    const result = await check([id, 'our-capital-falls'], evidence({ cities: [capital, firstCity], events }));
    expect(fired(result, 'our-capital-falls')).toEqual([]);
    expect(fired(result, id)).toMatchObject([
      { subject: 'event/51', urgent: false,
        expressions: expect.arrayContaining([
          expect.objectContaining({ field: 'values.newCapital', value: 'Orléans' }),
        ]) },
    ]);
    expect(story(result, id, 'event/51')).toBeDefined();
  });

  it('should batch veteran promotions and real upgrades by turn and report only camps near home', async () => {
    const promotion = 'veteran-unit-promotion', upgrades = 'army-unit-upgrades', camp = 'barbarian-camp-founded-nearby';
    const events = [
      event('UnitPromoted', 61, 19, { PlayerID: 0, UnitLevel: 5 }),
      event('UnitPromoted', 62, 19, { PlayerID: 0, UnitLevel: 7 }),
      event('UnitPromoted', 63, 19, { PlayerID: 0, UnitLevel: 4 }),
      event('UnitPromoted', 64, 19, { PlayerID: 1, UnitLevel: 8 }),
      event('UnitUpgraded', 65, 19, { PlayerID: 0, NewUnit: 'Musketman' }),
      event('UnitConverted', 66, 19, { OldOwnerID: 0, NewOwnerID: 0, IsUpgrade: true, NewUnit: 'Frigate' }),
      event('UnitUpgraded', 67, 20, { PlayerID: 0, NewUnit: 'Frigate' }),
      event('UnitConverted', 68, 19, { OldOwnerID: 0, NewOwnerID: 0, IsUpgrade: false }),
      event('UnitUpgraded', 69, 19, { PlayerID: 1, NewUnit: 'Musketman' }),
      event('BarbariansCampFounded', 70, 19, { PlotX: 9, PlotY: 0 }),
      event('BarbariansCampFounded', 71, 19, { PlotX: 10, PlotY: 0 }),
      event('BarbariansCampFounded', 72, 19, {}),
    ];
    const ids = [promotion, upgrades, camp];
    const paris = city(101, 0, 18, 2, 'Paris');
    const result = await check(ids, evidence({ cities: [city(100, 0, 18, 0, 'Lyon'), paris], events }));
    expect(fired(result, promotion, true)).toMatchObject([{ key: 19, matches: [{ subject: 'event/61' }, { subject: 'event/62' }] }]);
    expect(fired(result, upgrades, true)).toMatchObject([
      { key: '0/19', matches: [{ subject: 'event/65' }, { subject: 'event/66' }] },
      { key: '0/20', matches: [{ subject: 'event/67' }] },
    ]);
    expect(fired(result, camp)).toMatchObject([{
      subject: 'event/70', sources: expect.arrayContaining([paris.source]),
    }]);
    expect(ids.filter(id => story(result, id))).toEqual(ids);
    const campId = records(result, camp)[0]?.id;
    const campReport = result.issue?.items.find(item => item.id === campId);
    expect(campReport?.headline).toContainEqual(expect.objectContaining({
      target: { type: 'city', cityId: '101' },
    }));
  });
});
