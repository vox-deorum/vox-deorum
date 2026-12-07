import { describe, expect, it } from 'vitest';
import type {
  NewspaperEvent, NewspaperEvidence, NewspaperSnapshot,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { reference, type FactMetadata } from '../../../../../src/newspaper/editorial/facts/model.js';

/** Record a visible player observation at a contact date. */
function player(id: number, turn = 0): NewspaperSnapshot {
  return { subjectID: id, source: { table: 'PlayerSummaries', id: id + 1, turn, createdAt: 10 * turn }, values: {} };
}

/** Record a permitted event after the reporting period, in its own insertion order. */
function event(id: number, turn: number, type: string, values: NewspaperEvent['values']): NewspaperEvent {
  return { source: { table: 'GameEvents', id, turn, createdAt: 10 * turn + 8 }, type, values };
}

/** Build one cutoff fact model with reporting period (5, 10] and history from turn zero. */
function facts(
  events: NewspaperEvent[],
  players: NewspaperSnapshot[],
  identities: FactMetadata['playerIdentities'],
): ReturnType<typeof buildNewspaperFacts> {
  const evidence: NewspaperEvidence = {
    request: { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10, historyFromTurn: 0 },
    players,
    cities: [],
    events: events.filter(row => row.source.turn > 5),
    comparisons: { players: [], cities: [] },
    history: {
      fromTurn: 0,
      baseline: { players: [], cities: [] },
      snapshots: { players, cities: [] },
      gaps: [],
      events,
    },
  };
  return buildNewspaperFacts(evidence, { playerIdentities: identities });
}

describe('newspaper event facts', () => {
  it('should expose the acting player, permitted names and completion flags', () => {
    const rows = facts([
      event(100, 8, 'GreatWorkCreated', { PlayerID: 1, GreatWork: 'The Tempest' }),
      event(101, 8, 'UnitPromoted', { PlayerID: 0, Unit: 'Archer', Promotion: 'Drill I', UnitLevel: 2 }),
      event(102, 8, 'UnitConverted', { OldOwnerID: 1, NewOwnerID: 1, NewUnit: 'Pikeman', IsUpgrade: 1 }),
      event(103, 8, 'PlayerSecularizes', { PlayerID: 1, StateReligion: 'Taoism', IsSecularizing: false }),
      event(104, 8, 'CityEndsWLTKD', { OwnerID: 1, City: { Name: 'Port' } }),
      event(105, 8, 'CityEventActivated', { PlayerID: 0, EventName: 'Flood', City: { Name: 'Home' } }),
      event(106, 8, 'CityEventChoiceActivated', { PlayerID: 1, ChoiceName: 'Rebuild' }),
      event(107, 8, 'CityConstructed', { OwnerID: 1, Building: 'Petra', WorldWonder: true }),
      event(108, 8, 'CityConstructed', { OwnerID: 1, Building: 'Heroic Epic', NationalWonder: true }),
      event(109, 8, 'CityConstructed', { OwnerID: 1, Building: 'Granary' }),
      event(110, 8, 'UnitUpgraded', { PlayerID: 0, OldUnit: 'Spearman', NewUnit: 'Pikeman', IsGoodyHut: false }),
    ], [player(0), player(1)], {}).events.map(row => row.fields);
    expect(rows[0]).toMatchObject({ player: { value: reference('player', 1) }, greatWork: { value: 'The Tempest' } });
    expect(rows[1]).toMatchObject({ player: { value: reference('player', 0) }, promotion: { value: 'Drill I' },
      unit: { value: 'Archer' }, unitLevel: { value: 2 } });
    expect(rows[2]).toMatchObject({ player: { value: reference('player', 1) }, oldOwner: { value: reference('player', 1) },
      newUnit: { value: 'Pikeman' }, isUpgrade: { value: true } });
    expect(rows[2]).not.toHaveProperty('oldUnit');
    expect(rows[3]).toMatchObject({ stateReligion: { value: 'Taoism' }, isSecularizing: { value: false } });
    expect(rows[4]).toMatchObject({ player: { value: reference('player', 1) }, cityName: { value: 'Port' } });
    expect(rows[5]).toMatchObject({ eventName: { value: 'Flood' }, cityName: { value: 'Home' } });
    expect(rows[6]).toMatchObject({ choiceName: { value: 'Rebuild' } });
    expect(rows[7]?.worldWonder?.value).toBe(true);
    expect(rows[8]?.nationalWonder?.value).toBe(true);
    expect(rows[9]).not.toHaveProperty('worldWonder');
    expect(rows[9]).not.toHaveProperty('nationalWonder');
    expect(rows[10]).toMatchObject({ oldUnit: { value: 'Spearman' }, newUnit: { value: 'Pikeman' }, isGoodyHut: { value: false } });
  });

  it('should expose possible failure as a boolean for scripted choices', () => {
    const rows = facts([
      event(100, 8, 'CityEventChoiceActivated', { PlayerID: 0, ChoiceName: 'Clear debris', MayFail: true }),
      event(101, 8, 'EventChoiceActivated', { PlayerID: 0, ChoiceName: 'Reform', MayFail: 1 }),
      event(102, 8, 'EventChoiceActivated', { PlayerID: 0, ChoiceName: 'Festival' }),
    ], [player(0)], {}).events.map(row => row.fields);

    expect(rows[0]?.mayFail?.value).toBe(true);
    expect(rows[1]?.mayFail?.value).toBe(true);
    expect(rows[2]).not.toHaveProperty('mayFail');
  });

  it('should link the acting role for city-state interactions and keep an unmet actor anonymous', () => {
    const rows = facts([
      event(100, 8, 'PlayerProtected', { MajorPlayerID: { anonymous: true }, MinorPlayerID: 22 }),
      event(101, 8, 'PlayerRevoked', { MajorPlayerID: 1, MinorPlayerID: 22, PledgeNowBroken: 0 }),
      event(102, 8, 'PlayerBoughtOut', { BuyingPlayerID: 1, MinorPlayerID: 22 }),
      event(103, 8, 'MinorGift', { MinorPlayerID: 22, MajorPlayerID: 1, GiftType: 'CULTURE', GiftValue: 10 }),
      event(104, 8, 'PlayerGifted', { GivingPlayerID: 1, ReceivingPlayerID: 22, GoldAmount: 250 }),
    ], [player(1), player(22)], {}).events.map(row => row.fields);
    expect(rows[0]?.player?.value).toMatchObject({ anonymous: { value: true } });
    expect(rows[0]?.minorPlayer?.value).toEqual(reference('player', 22));
    expect(rows[1]).toMatchObject({ player: { value: reference('player', 1) }, pledgeNowBroken: { value: false } });
    expect(rows[2]?.player?.value).toEqual(reference('player', 1));
    expect(rows[3]).toMatchObject({ player: { value: reference('player', 22) }, majorPlayer: { value: reference('player', 1) },
      giftType: { value: 'CULTURE' }, giftValue: { value: 10 } });
    expect(rows[4]).toMatchObject({ player: { value: reference('player', 1) }, receivingPlayer: { value: reference('player', 22) },
      goldAmount: { value: 250 } });
  });

  it('should expose named deal items alongside their numeric clause data', () => {
    const trade = event(100, 8, 'DealMade', {
      FromPlayerID: 0, ToPlayerID: 1,
      TradedItems: [
        { FromPlayerID: 0, ItemType: 'Resources', Data1: 7, Data1Name: 'Iron', Data2: 2 },
        { FromPlayerID: 1, ItemType: 'Techs', Data1: 14, Data1Name: 'Writing' },
        { FromPlayerID: 1, ItemType: 'Gold', Data1: 40 },
      ],
    });

    const deal = facts([trade], [player(0), player(1)], {}).events[0].fields.deal;
    expect(deal).toMatchObject({ sources: [trade.source], value: { clauses: { value: [
      { type: { value: 'Resources' }, data1: { value: 7 }, data2: { value: 2 }, itemName: { value: 'Iron' } },
      { type: { value: 'Techs' }, data1: { value: 14 }, itemName: { value: 'Writing' } },
      { type: { value: 'Gold' }, data1: { value: 40 } },
    ] } } });
  });

  describe('projected names', () => {
    it('should expose readable event labels even when no city link or route distance exists', () => {
      const capture = event(100, 8, 'CityCaptureComplete', { City: { City: 'Paris' }, CapturedGreatWorks: 2 });
      const route = event(101, 8, 'PlayerTradeRouteCompleted', {
        OriginCity: { Name: 'Coimbra' }, DestinationCity: { Name: 'Lhasa' }, OriginCityX: 1, OriginCityY: 3,
      });
      const razing = event(102, 8, 'CityRazed', { City: { Name: 'Marseille' } });
      const rows = facts([capture, route, razing], [], {}).events.map(row => row.fields);
      expect(rows[0]).toMatchObject({ cityName: { value: 'Paris' }, capturedGreatWorks: { value: 2 } });
      expect(rows[0]).not.toHaveProperty('city');
      expect(rows[1]).toMatchObject({ originCityName: { value: 'Coimbra' }, destinationCityName: { value: 'Lhasa' } });
      expect(rows[1]).not.toHaveProperty('routeDistance');
      expect(rows[2]).toMatchObject({ cityName: { value: 'Marseille' } });

      route.values.DestinationCityX = 6;
      route.values.DestinationCityY = 3;
      const dated = facts([route], [], {}).events[0].fields;
      expect(dated.routeDistance?.value).toBe(5);
      expect(dated).not.toHaveProperty('destinationCity');
    });

    it('should name a known public ballot choice without a proposer and leave other decision IDs unnamed', () => {
      /** Build a passed vote with an explicit numeric decision. */
      const election = (id: number, ResolutionType: string, Decision: number) => event(id, 8, 'ResolutionResult', {
        ResolutionType, Decision, ProposerPlayerID: -1, IsEnact: true, Passed: true,
      });
      const victory = election(100, 'International Concord', 1);
      victory.values.DiplomaticVictory = true;
      const rows = facts([
        victory, election(101, 'Choose Host', 2), election(102, 'World Religion', 1),
        election(103, 'Choose Host', 1), election(104, 'Global Hegemony', 1),
      ], [player(0), player(1), player(2, 9)], { 1: { name: 'Portugal' }, 2: { name: 'France' } }).events.map(row => row.fields);
      expect(rows[0].decisionName?.value).toBe('Portugal');
      expect(rows[0]).not.toHaveProperty('proposerPlayer');
      expect(rows[1]).not.toHaveProperty('decisionName');
      expect(rows[2]).not.toHaveProperty('decisionName');
      expect(rows[3].decisionName?.value).toBe('Portugal');
      expect(rows[4]).not.toHaveProperty('decisionName');
    });

    it('should expose technology, policy, branch, and religion names under camel-case keys', () => {
      const tech = event(100, 8, 'TeamTechResearched', { TeamID: 4, Tech: 'Writing', ChangeAmount: 1 });
      const policy = event(101, 8, 'PlayerAdoptPolicy', { PlayerID: 0, Policy: 'Liberty' });
      const branch = event(102, 8, 'PlayerAdoptPolicyBranch', { PlayerID: 0, Branch: 'Liberty' });
      const switched = event(103, 8, 'IdeologySwitched', { PlayerID: 0, OldBranch: 'Freedom', NewBranch: 'Order' });
      const religion = event(104, 8, 'CityConvertsReligion', { OwnerID: 0, CityX: 1, CityY: 2, Religion: 'Taoism' });
      const model = facts([tech, policy, branch, switched, religion], [player(0)], { 0: { teamId: 4 } });
      const rows = model.events.map(row => row.fields);

      expect(rows[0]).toMatchObject({ teamId: { value: 4 }, tech: { value: 'Writing' }, changeAmount: { value: 1 } });
      expect(rows[1]).toMatchObject({ policy: { value: 'Liberty' }, player: { value: { kind: 'player', id: 0 } } });
      expect(rows[2]).toMatchObject({ branch: { value: 'Liberty' } });
      expect(rows[3]).toMatchObject({ oldBranch: { value: 'Freedom' }, newBranch: { value: 'Order' } });
      expect(rows[4]).toMatchObject({ religion: { value: 'Taoism' } });
      for (const row of rows) {
        for (const raw of ['techId', 'policyId', 'branchType', 'oldBranchType', 'newBranchType', 'religionId']) {
          expect(row).not.toHaveProperty(raw);
        }
      }
    });
  });

  describe('team ownership', () => {
    it('should link the single member known at the event date and leave a later contact out', () => {
      const team = event(100, 8, 'TeamSetEra', { TeamID: 4, NewEra: 2 });
      const model = facts([team], [player(0), player(1), player(5, 9)], {
        0: { teamId: 4 }, 1: { teamId: 5 }, 5: { teamId: 4 },
      });
      const fields = model.events[0].fields;

      expect(fields.players).toEqual({
        value: [reference('player', 0)], sources: [team.source, player(0).source],
      });
      expect(fields.player).toEqual({ value: reference('player', 0), sources: [team.source, player(0).source] });
    });

    it('should list every known member of a team without choosing an acting player', () => {
      const team = event(100, 8, 'TeamSetEra', { TeamID: 5, NewEra: 2 });
      const model = facts([team], [player(0), player(1), player(4)], {
        0: { teamId: 4 }, 1: { teamId: 5 }, 4: { teamId: 5 },
      });
      const fields = model.events[0].fields;

      expect(fields.players).toEqual({
        value: [reference('player', 1), reference('player', 4)],
        sources: [team.source, player(1).source, player(4).source],
      });
      expect(fields).not.toHaveProperty('player');
    });

    it('should leave an unknown team without linked players', () => {
      const team = event(100, 8, 'TeamSetEra', { TeamID: 9, NewEra: 2 });
      const model = facts([team], [player(0), player(1)], { 0: { teamId: 4 }, 1: { teamId: 5 } });
      const fields = model.events[0].fields;

      expect(fields).toMatchObject({ teamId: { value: 9 } });
      expect(fields).not.toHaveProperty('players');
      expect(fields).not.toHaveProperty('player');
    });

    it('should keep the acting player for diplomatic events with separately named team roles', () => {
      const war = event(100, 8, 'DeclareWar', { OriginatingPlayerID: 0, TargetTeamID: 5, IsAggressor: true });
      const model = facts([war], [player(0), player(1)], { 0: { teamId: 4 }, 1: { teamId: 5 } });
      const fields = model.events[0].fields;

      expect(fields.player).toMatchObject({ value: { kind: 'player', id: 0 } });
      expect(fields).not.toHaveProperty('players');
    });
  });

  describe('great people', () => {
    it('should keep a recorded great person name and mark a birth', () => {
      const birth = event(100, 8, 'UnitCreated', { PlayerID: 1, Person: 'Ptolemy' });
      const fields = facts([birth], [player(0), player(1)], {
        0: { teamId: 4 }, 1: { teamId: 5 },
      }).events[0].fields;

      expect(fields.person).toEqual({ value: 'Ptolemy', sources: [birth.source] });
      expect(fields.kind).toEqual({ value: 'born', sources: [birth.source] });
      expect(fields.player).toMatchObject({ value: reference('player', 1) });
    });

    it('should leave an ordinary unit creation without a person or kind', () => {
      const creation = event(100, 8, 'UnitCreated', { PlayerID: 1, Unit: 'Warrior' });
      const fields = facts([creation], [player(0), player(1)], {
        0: { teamId: 4 }, 1: { teamId: 5 },
      }).events[0].fields;

      expect(fields).not.toHaveProperty('person');
      expect(fields).not.toHaveProperty('kind');
    });

    it('should drop a blank recorded name instead of reporting a named event', () => {
      const creation = event(100, 8, 'UnitCreated', { PlayerID: 1, Person: '   ' });
      const fields = facts([creation], [player(0), player(1)], {
        0: { teamId: 4 }, 1: { teamId: 5 },
      }).events[0].fields;

      expect(fields).not.toHaveProperty('person');
      expect(fields).not.toHaveProperty('kind');
    });

    it('should mark a named expenditure', () => {
      const spent = event(100, 8, 'GreatPersonExpended', { PlayerID: 1, Person: 'Ptolemy' });
      const fields = facts([spent], [player(0), player(1)], {
        0: { teamId: 4 }, 1: { teamId: 5 },
      }).events[0].fields;

      expect(fields.person).toEqual({ value: 'Ptolemy', sources: [spent.source] });
      expect(fields.kind).toEqual({ value: 'expended', sources: [spent.source] });
    });

    it('should mark a great person killed in combat as a named death', () => {
      const death = event(100, 8, 'UnitKilledInCombat', { KilledPlayerID: 1, KillerPlayerID: 2, Person: 'Ptolemy' });
      const fields = facts([death], [player(0), player(1), player(2)], {
        0: { teamId: 4 }, 1: { teamId: 5 }, 2: { teamId: 6 },
      }).events[0].fields;

      expect(fields.person).toEqual({ value: 'Ptolemy', sources: [death.source] });
      expect(fields.kind).toEqual({ value: 'died', sources: [death.source] });
      expect(fields.player).toEqual({
        value: reference('player', 2), sources: [death.source, player(2).source],
      });
      expect(fields.killedPlayer).toMatchObject({ value: reference('player', 1) });
    });
  });
});
