import { describe, expect, it } from 'vitest';
import { unreadEventFields } from '../../../../src/newspaper/cli/unread-event-fields.js';

describe('newspaper event field coverage', () => {
  it('should use whole fact names from rules and templates and keep a row for each event type', () => {
    const noSubjects = { playerIdFields: [] };
    const configs = {
      CityConstructed: { fields: ['BuildingType', 'IsGoldPurchase', 'IsFaithPurchase'], subjects: noSubjects },
      Sample: { fields: ['PlotX', 'PlotY', 'UnitID', 'UnitType'], subjects: noSubjects },
    };
    const trigger = JSON.stringify({ when: ["event.get('isFaithPurchase') && event.plot.x >= 0"] });
    const template = JSON.stringify({ headline: '{{building}} near {{plotY}}', body: ['{{unitIdCount}}'] });

    const rows = unreadEventFields(configs, [trigger, template].join('\n'));

    expect(rows.map(row => row.eventType)).toEqual(['CityConstructed', 'Sample']);
    expect(rows[0].unreadFields).toContain('IsGoldPurchase');
    expect(rows[0].unreadFields).not.toContain('Building');
    expect(rows[0].unreadFields).not.toContain('IsFaithPurchase');
    expect([...rows[1].unreadFields].sort()).toEqual(['PlotX', 'Unit', 'UnitID']);
    expect(rows[1].unreadFacts).toContain('unitId');
    expect(rows[1].unreadFacts).not.toContain('plot');
  });
});
