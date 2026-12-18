/** Buildable projects and their appearance in technology and policy reports. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import type { DB } from '../../../src/database/database.js';
import { bridgeManager, gameDatabase } from '../../../src/server.js';
import createGetProjectTool from '../../../src/tools/databases/get-project.js';
import createGetTechnologyTool from '../../../src/tools/databases/get-technology.js';
import createGetPolicyTool from '../../../src/tools/databases/get-policy.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';

// Keep the rules and localization code real without starting the Bridge Service client.
vi.mock('../../../src/server.js', async () => {
  const { DatabaseManager } = await import('../../../src/database/manager.js');
  return {
    gameDatabase: new DatabaseManager(),
    bridgeManager: { callLuaFunction: vi.fn() },
    knowledgeManager: { runAdmitted: (run: () => unknown) => run() }
  };
});

const schema = `
  CREATE TABLE Projects (Type TEXT, Description TEXT, Help TEXT, Strategy TEXT, Cost INTEGER, TechPrereq TEXT,
    CivilizationType TEXT, VictoryPrereq TEXT, IsRepeatable INTEGER, MaxGlobalInstances INTEGER,
    MaxTeamInstances INTEGER, MaxPlayerInstances INTEGER, PolicyType TEXT, CultureBranchesRequired INTEGER);
  CREATE TABLE Project_Prereqs (ProjectType TEXT, PrereqProjectType TEXT, AmountNeeded INTEGER);
  CREATE TABLE Technologies (Type TEXT, Description TEXT, Era TEXT, Help TEXT, Cost INTEGER);
  CREATE TABLE Eras (Type TEXT);
  CREATE TABLE Civilizations (Type TEXT, ShortDescription TEXT);
  CREATE TABLE Victories (Type TEXT, Description TEXT);
  CREATE TABLE Policies (Type TEXT, Description TEXT, Help TEXT, Level INTEGER, PolicyBranchType TEXT);
  CREATE TABLE PolicyBranchTypes (Type TEXT, Description TEXT, Help TEXT, EraPrereq TEXT, FreePolicy TEXT);
  CREATE TABLE Policy_PrereqPolicies (PolicyType TEXT, PrereqPolicy TEXT);
  CREATE TABLE Technology_PrereqTechs (TechType TEXT, PrereqTech TEXT);
  CREATE TABLE Units (Description TEXT, PrereqTech TEXT);
  CREATE TABLE Buildings (Description TEXT, BuildingClass TEXT, PrereqTech TEXT);
  CREATE TABLE BuildingClasses (Type TEXT, MaxGlobalInstances INTEGER, MaxPlayerInstances INTEGER);
  CREATE TABLE Builds (ImprovementType TEXT, PrereqTech TEXT);
  CREATE TABLE Improvements (Type TEXT, Description TEXT);
  CREATE TABLE Resources (Description TEXT, TechReveal TEXT);
  CREATE TABLE LocalizedText (Language TEXT, Tag TEXT, Text TEXT);
  INSERT INTO PolicyBranchTypes VALUES ('BRANCH_ORDER', 'Order', 'Develop industry.', 'ERA_MODERN', NULL);
  INSERT INTO Policies VALUES
    ('POLICY_CIVIL_ENGINEERS', 'Civil Engineers', 'Civil Engineers\n\n  Faster improvements.  ', 1, 'BRANCH_ORDER'),
    ('POLICY_SOCIALISM', 'Socialism', 'Support industry.', 0, 'BRANCH_ORDER'),
    ('POLICY_NO_HELP', 'No Help', NULL, 0, 'BRANCH_ORDER'),
    ('POLICY_LITERAL_NULL', 'Literal Null', 'NULL', 0, 'BRANCH_ORDER');
  INSERT INTO Policy_PrereqPolicies VALUES ('POLICY_CIVIL_ENGINEERS', 'POLICY_SOCIALISM');
  INSERT INTO Technologies VALUES
    ('TECH_ROCKETRY', 'Rocketry', 'ERA_MODERN', 'Build rockets.', 1800),
    ('TECH_MACHINERY', 'Machinery', 'ERA_MEDIEVAL', 'Build machines.', 400),
    ('TECH_AGRICULTURE', 'Agriculture', 'ERA_ANCIENT', 'Grow food.', 20);
  INSERT INTO Technology_PrereqTechs VALUES ('TECH_ROCKETRY', 'TECH_MACHINERY'), ('TECH_MACHINERY', 'TECH_AGRICULTURE');
  INSERT INTO Eras VALUES ('ERA_MODERN'), ('ERA_MEDIEVAL'), ('ERA_ANCIENT');
  INSERT INTO Civilizations VALUES ('CIVILIZATION_MONGOL', 'Mongolia');
  INSERT INTO Victories VALUES ('VICTORY_SPACE_RACE', 'Science Victory');
  INSERT INTO Victories VALUES ('VICTORY_CULTURAL', 'Cultural Victory');
  INSERT INTO Projects VALUES
    ('PROJECT_APOLLO_PROGRAM', 'Apollo Program', 'Unlocks spaceship parts.', NULL, 1500, 'TECH_ROCKETRY', NULL, 'VICTORY_SPACE_RACE', 0, -1, 1, -1, NULL, 0),
    ('PROJECT_SS_BOOSTER', 'SS Booster', NULL, NULL, 1500, 'TECH_ROCKETRY', NULL, 'VICTORY_SPACE_RACE', 0, -1, 3, -1, NULL, 0),
    ('PROJECT_UTOPIA_PROJECT', 'Citizen Earth Protocol', 'Win a Cultural Victory.', NULL, 6000, NULL, NULL, 'VICTORY_CULTURAL', 0, 1, 1, -1, NULL, 0),
    ('PROJECT_PUBLIC_WORKS', 'Public Works', 'Reduces unhappiness.', NULL, 300, 'TECH_MACHINERY', NULL, NULL, 1, -1, -1, -1, 'POLICY_CIVIL_ENGINEERS', 2),
    ('PROJECT_YASSA', 'Yassa', 'Mongol laws.', NULL, 0, NULL, 'CIVILIZATION_MONGOL', NULL, 0, -1, -1, 1, NULL, NULL),
    ('PROJECT_SS_ENGINE', 'SS Engine', NULL, NULL, -1, 'TECH_ROCKETRY', NULL, 'VICTORY_SPACE_RACE', 0, -1, 1, -1, 'POLICY_CIVIL_ENGINEERS', 0);
  INSERT INTO Project_Prereqs VALUES
    ('PROJECT_SS_BOOSTER', 'PROJECT_APOLLO_PROGRAM', 1), ('PROJECT_SS_BOOSTER', 'PROJECT_PUBLIC_WORKS', 2);
  PRAGMA query_only = ON;
`;

/** Read one expanded project, technology or policy report by name. */
async function report(client: ToolClient, name: string) {
  const result = await client.call({ Search: name });
  expect(result.Count).toBe(1);
  return result.Items[0];
}

describe('get-project and project unlocks', () => {
  let project: ToolClient;
  let technology: ToolClient;
  let policy: ToolClient;

  beforeAll(async () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(schema);
    const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
    // The seed supplies the rules and already localized text.
    Object.assign(gameDatabase, { localizationDb: db });
    vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(db);
    vi.mocked(bridgeManager.callLuaFunction).mockResolvedValue({ success: true, result: {} });
    project = await connectToolClient(createGetProjectTool());
    technology = await connectToolClient(createGetTechnologyTool());
    policy = await connectToolClient(createGetPolicyTool());
  });

  afterAll(async () => {
    await Promise.all([project?.close(), technology?.close(), policy?.close()]);
    await gameDatabase.close();
    vi.restoreAllMocks();
  });

  describe('project reports', () => {
    it('should list all buildable projects, including those without help or a technology', async () => {
      const result = await project.call({});

      expect(result.Count).toBe(5);
      expect(result.Items).toHaveLength(5);
      expect(result.Items).toEqual(expect.arrayContaining([
        expect.objectContaining({ Type: 'PROJECT_APOLLO_PROGRAM' }),
        expect.objectContaining({ Type: 'PROJECT_SS_BOOSTER', Help: '', PrereqTech: 'Rocketry', Era: 'Modern' }),
        expect.objectContaining({ Type: 'PROJECT_UTOPIA_PROJECT', PrereqTech: null, Era: null }),
        expect.objectContaining({ Type: 'PROJECT_PUBLIC_WORKS' }),
        expect.objectContaining({ Type: 'PROJECT_YASSA', Cost: 0 }),
      ]));
    });

    it('should describe victory projects with and without a prerequisite technology', async () => {
      const booster = await report(project, 'SS Booster');
      expect(booster).toMatchObject({
        Victory: 'Science Victory', PrereqTech: 'Rocketry', Era: 'Modern', Cost: 1500, MaxTeamInstances: 3,
        PrereqPolicy: null, PolicyBranchesRequired: null,
      });
      expect([...booster.PrereqProjects].sort()).toEqual(['Apollo Program', 'Public Works x2']);
      expect(await report(project, 'Citizen Earth Protocol')).toMatchObject({
        Victory: 'Cultural Victory', PrereqTech: null, Era: null, Cost: 6000, MaxGlobalInstances: 1,
      });
    });

    it('should report repeatable policy-gated projects and nonrepeatable civilization projects', async () => {
      expect(await report(project, 'Public Works')).toMatchObject({
        IsRepeatable: true, PrereqPolicy: 'Civil Engineers', PolicyBranchesRequired: 2,
        Victory: null, PrereqProjects: [], UniqueOf: null,
      });
      expect(await report(project, 'Yassa')).toMatchObject({
        IsRepeatable: false, UniqueOf: 'Mongolia', MaxPlayerInstances: 1,
        PrereqPolicy: null, PolicyBranchesRequired: null,
      });
    });
  });

  describe('project unlocks', () => {
    it('should list only buildable project unlocks in technology reports', async () => {
      const rocketry = await report(technology, 'Rocketry');
      expect(rocketry.TechsPrereq).toEqual(['Machinery']);
      expect([...rocketry.ProjectsUnlocked].sort()).toEqual(['Apollo Program', 'SS Booster']);
      expect(await report(technology, 'Agriculture')).toMatchObject({
        TechsUnlocked: ['Machinery'], ProjectsUnlocked: [],
      });
    });

    it('should list only buildable project unlocks in policy reports', async () => {
      expect(await report(policy, 'Civil Engineers')).toMatchObject({
        Help: 'Faster improvements.', Branch: 'Order', PrereqPolicies: ['Socialism'],
        ProjectsUnlocked: ['Public Works'],
      });
      expect(await report(policy, 'Socialism')).toMatchObject({ ProjectsUnlocked: [] });
    });
  });

  describe('policy list', () => {
    it('should skip policies with no help but keep help that reads NULL', async () => {
      const types = (await policy.call({})).Items.map((item: { Type: string }) => item.Type);
      expect(types).toContain('POLICY_LITERAL_NULL');
      expect(types).not.toContain('POLICY_NO_HELP');
    });
  });
});
