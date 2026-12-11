/**
 * Tests for MutableKnowledge field-level change detection.
 */
import { describe, it, expect } from 'vitest';
import { detectChanges } from '../../../../src/knowledge/helpers/changes.js';

describe('detectChanges', () => {
  it('reports every caller field, but no metadata or ignored field, on a first version', () => {
    const changes = detectChanges(null, { Name: 'Rome', Gold: 100, Science: 4, ID: 1, Turn: 5 }, ['Gold']);
    expect(changes.sort()).toEqual(['Name', 'Science']);
  });

  it('reports only fields whose value changed in a mixed update', () => {
    const oldData = {
      ID: 1, Turn: 5, Key: 1, Version: 1, IsLatest: 1, CreatedAt: 'a', Changes: '[]',
      Gold: 100, Name: 'Rome', Science: 4, Culture: 3, Faith: 0,
    };
    // Culture is explicitly ignored; Faith disappears from the new row and is not compared.
    const newData = {
      ID: 2, Turn: 6, Key: 2, Version: 2, IsLatest: 0, CreatedAt: 'b', Changes: '["Gold"]',
      Gold: 150, Name: 'Rome', Science: 4, Culture: 7,
    };
    expect(detectChanges<Partial<typeof oldData>>(oldData, newData, ['Culture'])).toEqual(['Gold']);
  });

  it('compares null, undefined and falsy values by meaning', () => {
    const oldData = { Leader: null, Religion: 'Shinto', Gold: 0, Name: '', Notes: null, Faith: 0 };
    const newData = { Leader: 'Caesar', Religion: null, Gold: null, Name: null, Notes: undefined, Faith: 0 };
    expect(detectChanges<typeof oldData | typeof newData>(oldData, newData).sort())
      .toEqual(['Gold', 'Leader', 'Name', 'Religion']);
  });

  it('deep-compares nested objects and arrays instead of their references', () => {
    const oldData = { Cities: { Rome: { pop: 5 } }, Capital: { name: 'Rome' }, Techs: [1, 2], Units: ['Warrior'] };
    const newData = { Cities: { Rome: { pop: 6 } }, Capital: { name: 'Rome' }, Techs: [1, 2, 3], Units: ['Warrior'] };
    expect(detectChanges(oldData, newData).sort()).toEqual(['Cities', 'Techs']);
  });
});
