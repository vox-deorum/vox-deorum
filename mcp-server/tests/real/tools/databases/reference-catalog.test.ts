/**
 * Reference catalog reports from the live game's own game data snapshot. Each case picks installed type keys
 * from the game's rules and compares names and relationships with the game's own localized text.
 */
import { describe, it, expect } from 'vitest';
import { lua } from '../../../../../scripts/tests/real-tier-mcp.js';
import { mcpClient } from '../../../setup.js';

/** Look up one type key and return its single expanded report. */
async function report(name: string, type: string) {
  const result = await mcpClient.callTool({ name, arguments: { Search: type } });
  expect(result.isError).not.toBe(true);
  const content = result.structuredContent as Record<string, unknown>;
  expect(content.Error).toBeUndefined();
  expect(content).toMatchObject({ Count: 1, Items: [{ Type: type }] });
  return (content.Items as Record<string, any>[])[0];
}

/** Read the first row of a game table as the live game sees it, with its text keys localized. */
function liveRow(script: string): Promise<Record<string, any>> {
  return lua(mcpClient, `
    local function text(key) if key == nil then return nil end return Locale.ConvertTextKey(key) end
    local function first(rows) for row in rows do return row end end
    ${script}
  `);
}

describe('reference catalog from the live game data', () => {
  it('should report a building with its cost, technology and required building', async () => {
    const live = await liveRow(`
      local need = first(GameInfo.Building_ClassesNeededInCity())
      local building = GameInfo.Buildings[need.BuildingType]
      local tech = building.PrereqTech and GameInfo.Technologies[building.PrereqTech]
      return { Type = building.Type, Name = text(building.Description), Cost = building.Cost,
        PrereqTech = tech and text(tech.Description), Needed = text(GameInfo.BuildingClasses[need.BuildingClassType].Description) }
    `);
    const building = await report('get-building', live.Type);
    expect(building).toMatchObject({ Name: live.Name, Cost: live.Cost, PrereqTech: live.PrereqTech ?? null });
    expect(building.PrereqBuildings).toContain(live.Needed);
    expect(building.Help).toEqual(expect.any(String));
  });

  it('should report the first player\'s civilization with its leader and abilities', async () => {
    const live = await liveRow(`
      local player = Players[0]
      local civilization = GameInfo.Civilizations[player:GetCivilizationType()]
      return { Type = civilization.Type, Name = text(civilization.ShortDescription),
        Leader = text(GameInfo.Leaders[player:GetLeaderType()].Description) }
    `);
    const civilization = await report('get-civilization', live.Type);
    expect(civilization).toMatchObject({ Name: live.Name, Leader: live.Leader });
    expect(civilization.Abilities.length).toBeGreaterThan(0);
  });

  it('should report a policy with its branch and prerequisite', async () => {
    const live = await liveRow(`
      local prereq = first(GameInfo.Policy_PrereqPolicies())
      local policy = GameInfo.Policies[prereq.PolicyType]
      local branch = policy.PolicyBranchType and GameInfo.PolicyBranchTypes[policy.PolicyBranchType]
      return { Type = policy.Type, Name = text(policy.Description), Branch = branch and text(branch.Description),
        Prereq = text(GameInfo.Policies[prereq.PrereqPolicy].Description) }
    `);
    const policy = await report('get-policy', live.Type);
    expect(policy).toMatchObject({ Name: live.Name, Branch: live.Branch ?? null });
    expect(policy.PrereqPolicies).toContain(live.Prereq);
  });

  it('should link a technology and its prerequisite in both directions', async () => {
    const live = await liveRow(`
      local prereq = first(GameInfo.Technology_PrereqTechs())
      local tech = GameInfo.Technologies[prereq.TechType]
      local before = GameInfo.Technologies[prereq.PrereqTech]
      return { Type = tech.Type, Name = text(tech.Description), Cost = tech.Cost,
        PrereqType = before.Type, Prereq = text(before.Description) }
    `);
    const technology = await report('get-technology', live.Type);
    expect(technology).toMatchObject({ Name: live.Name, Cost: live.Cost });
    expect(technology.TechsPrereq).toContain(live.Prereq);
    const prerequisite = await report('get-technology', live.PrereqType);
    expect(prerequisite).toMatchObject({ Name: live.Prereq });
    expect(prerequisite.TechsUnlocked).toContain(live.Name);
  });
});
