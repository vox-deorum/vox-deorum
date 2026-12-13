/** Probe stories about a front zone and a launched ship, and the probe designs and mastheads. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperTacticalZone } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import {
  auditSubject, candidateArticle, checkWithBriefs, headlineText, inspect, probeDesignId, probeEvent, probeEvidence,
  probeTemplateId, probeTriggerId, publicationCatalogue, publishedItem, relationship, singleProbe, withRules,
} from './support.js';

let frontConfig: EditorialConfig;
let shipConfig: EditorialConfig;

/** Build one private front observation with a stable source identity. */
function tacticalZone(overrides: Partial<NewspaperTacticalZone> = {}): NewspaperTacticalZone {
  return {
    source: { table: 'TacticalZones', id: 901, turn: 10, createdAt: 10000 },
    zoneID: 4,
    city: 'Rotterdam',
    domain: 'Sea',
    posture: 'Withdraw',
    units: { Netherlands: { Frigate: 2, Trireme: 1 } },
    ...overrides,
  };
}

/** Build one training row joined to a recorded creation and dated city observation. */
function shipEvidence({
  unit = 'Frigate', port = 'Rotterdam', withGold = false, withFaith = false,
  omitGold = false, omitFaith = false, playerId = 0, cityId = 100, x = 0, turn = 8,
}: {
  unit?: string; port?: string | null; withGold?: boolean; withFaith?: boolean;
  omitGold?: boolean; omitFaith?: boolean; playerId?: number; cityId?: number; x?: number; turn?: number;
} = {}) {
  const projected = probeEvidence({ ownCities: [{ name: 'Rotterdam', capital: true }] });
  const city = projected.cities.find((row) => row.subjectID === cityId)!;
  const created = probeEvent('UnitCreated', { PlayerID: playerId, UnitID: 42, UnitType: unit }, 200, turn);
  const training: NewspaperEvent = {
    type: 'CityTrained',
    values: {
      PlayerID: playerId, CityID: cityId, UnitID: 42, Unit: unit, CityX: x, CityY: 0,
      ...(omitGold ? {} : { WithGold: withGold }),
      ...(omitFaith ? {} : { WithFaith: withFaith }),
      ...(port === null ? {} : { Port: port }),
    },
    source: { table: 'GameEvents', id: 201, turn, createdAt: turn * 1000 },
    relatedSources: [created.source, city.source],
  };
  projected.events = [training];
  projected.history!.events = [training];
  return { projected, training, created, city };
}

/** Read the printed copy of one rendered candidate as plain text. */
function copy(record: NonNullable<ReturnType<typeof candidateArticle>>) {
  return [record.headline, record.subheadline, record.byline, ...record.body].map(headlineText).join('\n');
}

describe('probe overlay fronts and ships', () => {
  beforeAll(async () => {
    frontConfig = await singleProbe('probe-front-zone');
    shipConfig = await singleProbe('probe-ship-launch');
  });

  describe('front zone probes', () => {
    it('should write a named city front with recorded posture and observed counts', async () => {
      const zone = tacticalZone();
      const record = candidateArticle(await inspect(probeEvidence({ tacticalZones: [zone] }), frontConfig), 'probe-front-zone-account');

      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-front-zone');
      expect(record!.subject).toBe('player/0');
      expect(record!.sources).toContainEqual(zone.source);
      expect(copy(record!)).toContain('Rotterdam');
      expect(copy(record!)).toContain('Withdraw');
      expect(copy(record!)).toContain('Frigate');
    });

    it('should cite only the selected zone row', async () => {
      const selected = tacticalZone({
        city: 'Stuttgart',
        source: { table: 'TacticalZones', id: 902, turn: 10, createdAt: 10000 },
      });
      const other = tacticalZone({
        city: 'Utrecht', posture: 'Advance',
        source: { table: 'TacticalZones', id: 903, turn: 10, createdAt: 10000 },
      });
      const record = candidateArticle(await inspect(probeEvidence({ tacticalZones: [selected, other] }), frontConfig), 'probe-front-zone-account');

      expect(record).toBeDefined();
      expect(record!.sources).toContainEqual(selected.source);
      expect(record!.sources).not.toContainEqual(other.source);
    });

    it.each([
      { label: 'no zone rows', zones: undefined },
      { label: 'an older observation', zones: [tacticalZone({
        source: { table: 'TacticalZones', id: 904, turn: 9, createdAt: 9000 },
      })] },
      { label: 'a zone without a city', zones: [tacticalZone({ city: undefined })] },
      { label: 'a named zone without visible counts', zones: [tacticalZone({ units: {} })] },
    ])('should leave the front unknown with $label', async ({ zones }) => {
      const result = await inspect(probeEvidence({ tacticalZones: zones }), frontConfig);

      expect(candidateArticle(result, 'probe-front-zone-account')).toBeUndefined();
      expect(auditSubject(result, 'probe-front-zone', 'player/0')?.outcome).toBe('false');
    });
  });

  describe('ship launch probes', () => {
    it.each(['Frigate', 'Trireme'])('should write a non-purchased %s with its joined citations', async (unit) => {
      const { projected, training, created, city } = shipEvidence({ unit });
      const record = candidateArticle(await inspect(projected, shipConfig), 'probe-ship-launch-account');

      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-ship-launch');
      expect(record!.subject).toBe('city/100');
      expect(record!.sources).toEqual(expect.arrayContaining([training.source, created.source, city.source]));
      expect(copy(record!)).toContain('Rotterdam');
      expect(copy(record!)).toContain(unit);
    });

    it('should use the recorded port instead of a renamed current city', async () => {
      const { projected } = shipEvidence();
      projected.cities.find((row) => row.subjectID === 100)!.values.Name = 'Rotterdam Reborn';
      const record = candidateArticle(await inspect(projected, shipConfig), 'probe-ship-launch-account');

      expect(record).toBeDefined();
      expect(copy(record!)).toContain('Rotterdam');
      expect(copy(record!)).not.toContain('Reborn');
    });

    it.each([
      { label: 'a non-naval unit', options: { unit: 'Warrior' } },
      { label: 'a gold purchase', options: { withGold: true } },
      { label: 'a faith purchase', options: { withFaith: true } },
      { label: 'a missing gold flag', options: { omitGold: true } },
      { label: 'a missing faith flag', options: { omitFaith: true } },
      { label: 'no recorded port', options: { port: null } },
    ])('should withhold the launch report with $label', async ({ options }) => {
      const result = await inspect(shipEvidence(options).projected, shipConfig);

      expect(candidateArticle(result, 'probe-ship-launch-account')).toBeUndefined();
      expect(auditSubject(result, 'probe-ship-launch', 'city/100')?.outcome).toBe('false');
    });

    it('should keep the port private to the training player', async () => {
      const { projected } = shipEvidence({ playerId: 1, cityId: 11, x: 10 });
      const portRule = {
        id: 'foreign-port', subject: 'city', tier: 'filler',
        when: 'city.id === 11 && city.trained.length === 1', values: { port: 'city.trained[0].port' },
      };
      const result = await inspect(projected, withRules(shipConfig, [portRule]));

      expect(auditSubject(result, 'foreign-port', 'city/11')?.outcome).toBe('hidden');
      expect(candidateArticle(result, 'probe-ship-launch-account')).toBeUndefined();
      expect(auditSubject(result, 'probe-ship-launch', 'city/11')?.outcome).toBe('false');
    });
  });
});

let probeOnlyConfig: EditorialConfig;
let capitalConfig: EditorialConfig;
let vassalConfig: EditorialConfig;

describe('probe overlay designs', () => {
  beforeAll(async () => {
    const treasury = await singleProbe(probeTriggerId);
    treasury.triggers[0].repeat = 1;
    probeOnlyConfig = publicationCatalogue(treasury, probeDesignId);
    capitalConfig = publicationCatalogue(treasury, 'probe-capital-masthead');
    vassalConfig = publicationCatalogue(treasury, 'probe-vassal-strapline');
  });

  describe("People's Daily design", () => {
    it('should choose the probe design when the receiver follows Order', async () => {
      const result = await checkWithBriefs(probeEvidence({
        gold: 100, branch: 'Order', ownCities: [{ name: 'Paris', capital: true }],
      }), probeOnlyConfig);
      expect(result.status).toBe('published');
      if (result.status !== 'published') return;
      expect(result.issue.publication.designId).toBe(probeDesignId);
      expect(result.issue.publication.title).toContain('Paris');
      expect(result.issue.publication.motto).toBeTruthy();
    });

    it('should not publish with this design when the receiver follows Freedom', async () => {
      const result = await checkWithBriefs(probeEvidence({
        gold: 100, branch: 'Freedom', ownCities: [{ name: 'Paris', capital: true }],
      }), probeOnlyConfig);
      expect(result.status).toBe('skipped');
      expect(result.decision.designId).toBeNull();
      expect(result.decision.designSelection?.reason).toBe('no-eligible');
    });
  });

  describe('masthead probes', () => {
    it('should follow a moved capital and cite the title term separately from articles', async () => {
      const firstEvidence = probeEvidence({
        gold: 100, ownCities: [{ name: 'Paris', capital: true }, { name: 'Orleans', capital: false }],
      });
      const first = await checkWithBriefs(firstEvidence, capitalConfig);
      expect(first.status).toBe('published');
      if (first.status !== 'published') return;
      expect(first.issue.publication.title).toContain('Paris');
      const capitalSource = firstEvidence.cities.find((city) => city.values.Name === 'Paris')!.source;
      expect(first.decision.evidence).toContainEqual(capitalSource);
      expect(publishedItem(first.state, probeTemplateId)!.sources).not.toContainEqual(capitalSource);

      const second = await checkWithBriefs(probeEvidence({
        gold: 100, turn: 15, previous: 10,
        ownCities: [{ name: 'Paris', capital: false }, { name: 'Orleans', capital: true }],
      }), capitalConfig, first.state);
      expect(second.status).toBe('published');
      if (second.status !== 'published') return;
      expect(second.issue.publication.title).toContain('Orleans');
      expect(second.issue.publication.title).not.toContain('Paris');
    });

    it('should drop a selected design when its motto loses our master', async () => {
      const first = await checkWithBriefs(probeEvidence({
        gold: 100, relationships: [relationship(2, 'peace', { master: 'voluntary' })],
      }), vassalConfig);
      expect(first.status).toBe('published');
      if (first.status !== 'published') return;
      expect(first.issue.publication.designId).toBe('probe-vassal-strapline');
      expect(first.issue.publication.motto).toContain('The Huns');

      const second = await checkWithBriefs(probeEvidence({
        gold: 100, turn: 15, previous: 10, relationships: [relationship(2)],
      }), vassalConfig, first.state);
      expect(second.status).toBe('skipped');
      expect(second.decision.designId).toBeNull();
      expect(second.decision.designSelection?.reason).toBe('no-eligible');
    });
  });
});
