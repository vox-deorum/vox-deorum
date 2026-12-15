/** Reference catalog reports over the selected real MCP transport and controlled SQLite rules. */
import { describe, it, expect } from 'vitest';
import { mcpClient } from '../../../setup.js';

/** Read a successful catalog response from the shared MCP client. */
async function query(name: string, args: Record<string, unknown> = {}) {
  const result = await mcpClient.callTool({ name, arguments: args });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toBeDefined();
  expect(result.structuredContent?.Error).toBeUndefined();
  return result.structuredContent!;
}

describe('reference catalog through MCP', () => {
  describe('get-building', () => {
    it('should list building summaries with costs and readable names', async () => {
      const report = await query('get-building');
      expect(report.Count).toBe(4);
      expect(report.Items).toEqual(expect.arrayContaining([
        expect.objectContaining({ Type: 'BUILDING_LIBRARY', Name: 'Library', Cost: 80, PrereqTech: 'Writing' }),
        expect.objectContaining({ Type: 'BUILDING_BARRACKS', Name: 'Barracks', Cost: 75 })
      ]));
      for (const item of report.Items as object[]) {
        expect(item).not.toHaveProperty('PrereqBuildings');
      }
    });

    it('should expand an exact building lookup with specifications and requirements', async () => {
      const report = await query('get-building', { Search: 'BUILDING_UNIVERSITY' });
      expect(report).toMatchObject({ Count: 1, Items: [{
        Type: 'BUILDING_UNIVERSITY', Name: 'University', Cost: 160, Maintenance: 3,
        PrereqTech: 'Writing', PrereqBuildings: ['Library']
      }] });
    });
  });

  describe('get-civilization', () => {
    it('should find Greece despite a misspelled name', async () => {
      const report = await query('get-civilization', { Search: 'grece' });
      expect(report.Items).toContainEqual(expect.objectContaining({ Type: 'CIVILIZATION_GREECE', Name: 'Greece' }));
    });

    it('should describe a leader trait and link a unique unit to its replacement and technology', async () => {
      const rome = await query('get-civilization', { Search: 'CIVILIZATION_ROME' });
      expect(rome.Items).toMatchObject([{
        Type: 'CIVILIZATION_ROME', Name: 'Rome', Leader: 'Augustus', PreferredVictory: 'Domination',
        Abilities: [{ Type: 'Ability', Name: 'Glory of Rome', Help: 'Construct buildings faster' }]
      }]);
      const japan = await query('get-civilization', { Search: 'CIVILIZATION_JAPAN' });
      expect(japan.Items).toMatchObject([{
        Type: 'CIVILIZATION_JAPAN', Name: 'Japan', Leader: 'Oda',
        Abilities: expect.arrayContaining([
          expect.objectContaining({ Type: 'Unit', Name: 'Samurai', Replacing: 'Swordsman', PrereqTech: 'Bronze Working' })
        ])
      }]);
    });
  });

  describe('get-policy', () => {
    it('should find Oligarchy by its Tradition branch', async () => {
      // An exact name lookup would resolve to the Tradition opener.
      const report = await query('get-policy', { Search: 'traditin' });
      expect(report.Items).toContainEqual(expect.objectContaining({
        Type: 'POLICY_OLIGARCHY', Name: 'Oligarchy', Branch: 'Tradition'
      }));
    });

    it('should return Oligarchy with its prerequisite, branch and help', async () => {
      const report = await query('get-policy', { Search: 'POLICY_OLIGARCHY' });
      expect(report.Items).toMatchObject([{
        Type: 'POLICY_OLIGARCHY', Name: 'Oligarchy', Branch: 'Tradition', Era: 'Ancient', Level: 0,
        PrereqPolicies: ['Tradition'], Help: 'Defend the capital', ProjectsUnlocked: []
      }]);
    });
  });

  describe('get-technology', () => {
    it('should find Agriculture and Bronze Working by their Ancient era', async () => {
      const report = await query('get-technology', { Search: 'Ancient' });
      expect(report.Items).toEqual(expect.arrayContaining([
        expect.objectContaining({ Type: 'TECH_AGRICULTURE', Name: 'Agriculture', Era: 'Ancient' }),
        expect.objectContaining({ Type: 'TECH_BRONZE_WORKING', Name: 'Bronze Working', Era: 'Ancient' })
      ]));
    });

    it('should return prerequisites and unlocks for Agriculture and Bronze Working', async () => {
      const agriculture = await query('get-technology', { Search: 'TECH_AGRICULTURE' });
      expect(agriculture.Items).toMatchObject([{
        Type: 'TECH_AGRICULTURE', Name: 'Agriculture', TechsPrereq: [], ImprovementsUnlocked: ['Farm'],
        TechsUnlocked: ['Writing'], UnitsUnlocked: [], BuildingsUnlocked: [],
        NationalWondersUnlocked: [], WorldWondersUnlocked: []
      }]);
      const bronzeWorking = await query('get-technology', { Search: 'TECH_BRONZE_WORKING' });
      expect(bronzeWorking.Items).toMatchObject([{
        Type: 'TECH_BRONZE_WORKING', Name: 'Bronze Working', TechsPrereq: ['Mining'],
        UnitsUnlocked: expect.arrayContaining(['Swordsman', 'Samurai']),
        BuildingsUnlocked: ['Barracks'], ResourcesRevealed: ['Iron'], ProjectsUnlocked: []
      }]);
    });
  });
});
