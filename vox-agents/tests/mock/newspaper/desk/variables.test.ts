import { describe, expect, it } from 'vitest';
import type { DeskText, DeskVariable } from '../../../../src/types/api.js';
import { readDeskCatalogue } from '../../../../src/newspaper/desk/catalogue.js';
import type {
  DeskCatalogue,
  DeskTriggerDefinition,
  DeskTemplate,
  DeskVariant,
} from '../../../../src/newspaper/desk/catalogue.js';
import {
  templateVariables,
  variantWarnings,
} from '../../../../src/newspaper/desk/variables.js';
import { deskCatalogue, deskTemplate, deskVariant } from '../../../helpers/newspaper-desk.js';

/** Read the variable names in table order. */
function names(variables: readonly DeskVariable[]): string[] {
  return variables.map((variable) => variable.name);
}

/** Find one variable by its exact placeholder name. */
function variable(variables: readonly DeskVariable[], name: string): DeskVariable | undefined {
  return variables.find((entry) => entry.name === name);
}

/** Build one trigger definition around its values and group. */
function trigger(
  id: string,
  subject: DeskTriggerDefinition['subject'],
  values?: DeskTriggerDefinition['values'],
  group?: DeskTriggerDefinition['group'],
): DeskTriggerDefinition {
  return { id, subject, when: 'true', values, group };
}

/** Build one variant with a short editable text. */
function variant(id: string, text?: DeskText, extra: Partial<DeskVariant> = {}): DeskVariant {
  return deskVariant(id, { ...(text && { text }), ...extra });
}

/** Build one template around its trigger IDs and variants. */
function template(id: string, triggerIds: string[], variants: DeskVariant[], extra: Partial<DeskTemplate> = {}): DeskTemplate {
  return deskTemplate(id, variants, { triggers: triggerIds, ...extra });
}

/** Build the catalogue seam used by the variable table. */
function catalogue(triggers: DeskTriggerDefinition[], extra: Partial<DeskCatalogue> = {}): DeskCatalogue {
  return deskCatalogue([], triggers, extra);
}

const paragraph = 'A short report.';

describe('newspaper desk variables', () => {
  it('should list one bare variable per trigger value and describe how each prints', () => {
    const era = trigger('era', 'player', {
      civilization: 'player.name',
      era: 'player.era',
      distance: "player.knows('distance') ? player.distance : null",
      observedTurn: '42',
    });
    const variables = templateVariables(
      template('news', ['era'], [variant('draft')]),
      catalogue([era]),
    );
    const listed = names(variables);
    expect(listed).toEqual(expect.arrayContaining(['civilization', 'era', 'distance', 'observedTurn']));
    expect(listed).not.toContain('triggerValues.era.civilization');
    expect(listed).not.toContain('triggerValues.era.observedTurn');
    expect(variable(variables, 'distance')).toMatchObject({ group: 'trigger', mayBeEmpty: true, prints: 'N tiles' });
    expect(variable(variables, 'observedTurn')).toMatchObject({ prints: 'turn N' });
    expect(variable(variables, 'turn')).toMatchObject({ group: 'reader', aliases: [], mayBeEmpty: false, prints: 'turn N' });
    expect(variable(variables, 'civilization')).toMatchObject({
      source: 'player.name', aliases: ['triggerValues.era.civilization'], mayBeEmpty: false, prints: 'as is',
    });
    expect(listed).not.toContain('key');
    expect(listed).not.toContain('count');
    expect(listed).not.toContain('period.from');
    expect(listed).not.toContain('period.to');
  });

  it('should distinguish the spare resource name from the luxury flag', async () => {
    const stock = await readDeskCatalogue();
    const seller = stock.templates.find(({ id }) => id === 'spare-luxury-seller')!;
    const variables = templateVariables(seller, stock);
    const flag = variable(variables, 'luxury')?.prints;
    expect(flag).toContain('true');
    expect(flag).toContain('false');
    expect(flag).toContain('{{resource}}');
    expect(variable(variables, 'resource')?.prints).toBe('as is');
  });

  it('should list qualified names for repeated trigger values and give both the bare alias', () => {
    const first = trigger('first', 'player', { civilization: 'player.name' });
    const second = trigger('second', 'player', { civilization: 'player.name' });
    const variables = templateVariables(
      template('news', ['first', 'second'], [variant('draft')]),
      catalogue([first, second]),
    );
    expect(names(variables)).not.toContain('civilization');
    for (const id of ['first', 'second'])
      expect(variable(variables, `triggerValues.${id}.civilization`)?.aliases).toEqual(['civilization']);
  });

  it('should offer only shared bare trigger values for a template with alternative triggers', () => {
    const give = trigger('give', 'pair', { partner: 'pair.other.name', extraTerms: 'deal.extra', weGive: 'deal.give', observedTurn: '42' });
    const receive = trigger('receive', 'pair', { partner: 'pair.other.name', extraTerms: 'deal.extra' });
    const variables = templateVariables(
      template('borders', ['give', 'receive'], [variant('draft')], { triggerMatch: 'any' }),
      catalogue([give, receive]),
    );
    const offered = variables.flatMap(({ name, aliases }) => [name, ...aliases]);
    expect(variable(variables, 'partner')).toMatchObject({ group: 'trigger', aliases: [] });
    expect(variable(variables, 'extraTerms')).toMatchObject({ group: 'trigger', aliases: [] });
    expect(offered).not.toContain('weGive');
    expect(offered).not.toContain('observedTurn');
    expect(offered.some(name => name.startsWith('triggerValues.'))).toBe(false);
  });

  // The bundled pact report only runs on the completed deal trigger.
  it('should accept a saved deal placeholder without suggesting it for both triggers', async () => {
    const stock = await readDeskCatalogue();
    const pact = stock.templates.find(({ id }) => id === 'defensive-pact-deal-account')!;
    const bundled = pact.variants.find(({ id }) => id === 'defensive-pact-deal-bundled-report')!;
    const variables = templateVariables(pact, stock, bundled);
    expect(names(variables)).not.toContain('dealTerms');
    expect(variantWarnings({ ...bundled.text, headline: 'Pact signed with {{partner}}' }, bundled, variables)).toEqual([]);
    expect(variantWarnings({ ...bundled.text, body: [...bundled.text.body, '{{weGive}}'] }, bundled, variables))
      .toEqual([expect.objectContaining({ code: 'unknown-variable' })]);
  });

  it('should reserve a bare name for the listed row when grouped and ungrouped values repeat it', () => {
    const first = trigger('first', 'world', { detail: 'world.detail' });
    const second = trigger('second', 'world', { detail: 'world.extra' }, { by: 'kind' });
    const sibling = variant('sibling', { headline: 'Earlier {{detail}}', body: [paragraph] });
    const draft = variant('draft');
    const variables = templateVariables(
      template('news', ['first', 'second'], [draft, sibling]), catalogue([first, second]), draft,
    );
    expect(variable(variables, 'detail')).toMatchObject({ group: 'sibling' });
    expect(variable(variables, 'triggerValues.first.detail')).toMatchObject({ aliases: [], mayBeEmpty: false });
    expect(variable(variables, 'triggerValues.second.detail')).toMatchObject({ aliases: [], mayBeEmpty: true });
  });

  it('should offer group key and count and list member values as potentially empty', () => {
    const grouped = trigger('grouped', 'player', { unit: 'unit.type', amount: 'amount' }, { by: 'kind' });
    const variables = templateVariables(
      template('news', ['grouped'], [variant('draft')]),
      catalogue([grouped]),
    );
    const listed = names(variables);
    for (const name of ['key', 'count'])
      expect(variable(variables, name)).toMatchObject({
        aliases: [`group.${name}`, `triggerValues.grouped.${name}`], mayBeEmpty: false,
      });
    for (const name of ['unit', 'amount'])
      expect(variable(variables, name)).toMatchObject({
        aliases: [`triggerValues.grouped.${name}`], mayBeEmpty: true,
      });
    for (const absent of ['group.key', 'group.count', 'triggerValues.grouped.key', 'triggerValues.grouped.count'])
      expect(listed).not.toContain(absent);
    expect(listed).not.toContain('triggerValues.grouped.unit');
  });

  it('should leave bare key and count out when two triggers are grouped', () => {
    const first = trigger('first', 'player', { unit: 'unit.type' }, { by: 'kind' });
    const second = trigger('second', 'player', { unit: 'unit.type' }, { by: 'kind' });
    const variables = templateVariables(
      template('news', ['first', 'second'], [variant('draft')]),
      catalogue([first, second]),
    );
    for (const id of ['first', 'second'])
      for (const name of ['key', 'count'])
        expect(variable(variables, `triggerValues.${id}.${name}`)?.aliases).toEqual([`group.${name}`]);
    const listed = names(variables);
    expect(listed).not.toContain('key');
    expect(listed).not.toContain('count');
    expect(listed).not.toContain('group.key');
    expect(listed).not.toContain('group.count');
  });

  // Grouped rules anchor on a generated key such as group/player/<JSON key>, which has no member identity.
  it.each([
    ['world', trigger('world-news', 'world', { era: 'world.era' }), 'era',
      ['world', 'worldId', 'world.name', 'world.id', 'subject.key', 'subject.kind', 'subject.name', 'subject.id']],
    ['grouped player', trigger('grouped', 'player', { unit: 'unit.type', amount: 'amount' }, { by: 'kind' }), 'unit', [
      'subject.key', 'subject.kind', 'subject.name', 'subject.id', 'subject.leader',
      'player', 'playerId', 'player.name', 'player.id', 'player.leader',
      'capital', 'capitalId', 'player.capital.name',
      'majorAlly', 'majorAllyId', 'player.majorAlly.name', 'player.majorAlly.leader',
    ]],
    ['event', trigger('event-report', 'event', { type: 'event.type' }), 'type',
      ['subject.key', 'subject.kind', 'subject.id', 'eventId', 'event', 'event.id', 'event.name']],
    ...(['pair', 'incident'] as const).map(kind => [kind, trigger(kind, kind, { detail: `${kind}.detail` }), 'detail',
      ['subject.key', 'subject.kind', 'subject.id', `${kind}Id`, `${kind}.id`, 'subject.name', 'name', `${kind}.name`]] as const),
  ] as const)('should list trigger values but no subject identity for a %s subject', (_kind, rule, value, absent) => {
    const variables = templateVariables(template('news', [rule.id], [variant('draft')]), catalogue([rule]));
    const listed = names(variables);
    expect(listed).toContain(value);
    expect(variables.filter((entry) => entry.group === 'subject')).toEqual([]);
    for (const name of absent) expect(listed).not.toContain(name);
  });

  it('should list the player subject name, leader and civic slots', () => {
    const variables = templateVariables(
      template('news', ['era'], [variant('draft')]),
      catalogue([trigger('era', 'player', { era: 'player.era' })], {
        civicTerms: { defaults: { government: 'government', people: 'people' } },
      }),
    );
    const listed = names(variables);
    expect(listed).toEqual(expect.arrayContaining([
      'player', 'player.leader', 'player.civic.government', 'player.civic.people',
    ]));
    for (const absent of ['subject.leader', 'subject.civic.government', 'civic.government'])
      expect(listed).not.toContain(absent);
    expect(variable(variables, 'player')).toMatchObject({
      group: 'subject', aliases: ['player.name', 'subject.name'], mayBeEmpty: true,
    });
    expect(variable(variables, 'player.leader')).toMatchObject({ aliases: ['subject.leader'], mayBeEmpty: true });
    expect(variable(variables, 'player.civic.government')?.aliases).toEqual(['subject.civic.government', 'civic.government']);
  });

  it('should list short reference names and only the qualified fields without a short form', () => {
    const city = trigger('city-event', 'city', { cityName: 'city.name' });
    const variables = templateVariables(
      template('news', ['city-event'], [variant('draft')]),
      catalogue([city], { civicTerms: { defaults: { government: 'government' } } }),
    );
    const listed = names(variables);
    expect(listed).toEqual(expect.arrayContaining([
      'city', 'owner', 'owner.civic.government', 'city.owner.leader',
    ]));
    for (const absent of ['cityId', 'city.name', 'city.id', 'ownerId', 'city.owner.name', 'city.owner.id',
      'city.owner.civic.government', 'subject.name', 'subject.id'])
      expect(listed).not.toContain(absent);
    expect(variable(variables, 'owner')).toMatchObject({
      group: 'reference', aliases: ['city.owner.name'], mayBeEmpty: true, prints: 'as is',
    });
    expect(variable(variables, 'city')?.aliases).toEqual(['city.name', 'subject.name']);
    expect(variable(variables, 'owner.civic.government')?.aliases).toEqual(['city.owner.civic.government']);
    expect(variable(variables, 'city.owner.leader')?.aliases).toEqual([]);
  });

  it('should mark only the link placeholders the current text uses as keep', () => {
    const draft = variant('draft', {
      headline: 'A word from {{civilization}}',
      body: [paragraph],
    }, {
      links: [
        {
          placeholder: 'civilization',
          label: '{{civilization}}',
          target: { type: 'civilization', civilizationId: '{{playerId}}' },
        },
        {
          placeholder: 'era',
          label: '{{era}}',
          target: { type: 'civilization', civilizationId: '{{playerId}}' },
        },
      ],
    });
    const variables = templateVariables(
      template('news', ['empty'], [draft]),
      catalogue([trigger('empty', 'player')]),
      draft,
    );
    expect(variable(variables, 'civilization')).toMatchObject({ group: 'link', keep: true });
    expect(variable(variables, 'era')).toMatchObject({ group: 'link', keep: false });
  });

  it('should flag an unknown placeholder and expose the warning as a candidate message', () => {
    const draft = variant('draft', { headline: 'Known {{era}}', body: [paragraph] });
    const table = templateVariables(
      template('news', ['era'], [draft]),
      catalogue([trigger('era', 'player', { era: 'player.era' })]),
      draft,
    );
    const warnings = variantWarnings(
      { headline: 'Unknown {{mystery}}', body: ['A {{era}} line.'] },
      draft,
      table,
    );
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'unknown-variable' }));
    expect(variantWarnings({ headline: 'Unknown {{mystery}}', body: [paragraph] }, draft, table).map(warning => warning.message))
      .toContainEqual(expect.stringContaining('mystery'));
  });

  it('should flag a kept link that the candidate drops', () => {
    const draft = variant('draft', {
      headline: 'A word from {{civilization}}',
      body: [paragraph],
    }, {
      links: [{
        placeholder: 'civilization',
        label: '{{civilization}}',
        target: { type: 'civilization', civilizationId: '{{playerId}}' },
      }],
    });
    const table = templateVariables(
      template('news', ['empty'], [draft]),
      catalogue([trigger('empty', 'player')]),
      draft,
    );
    const warnings = variantWarnings({ headline: 'No link here', body: [paragraph] }, draft, table);
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'dropped-link' }));
  });

  it('should warn about a newly introduced empty-capable variable', () => {
    const draft = variant('draft', { headline: 'No distance', body: [paragraph] });
    const table = templateVariables(
      template('news', ['era'], [draft]),
      catalogue([trigger('era', 'player', {
        distance: "player.knows('distance') ? player.distance : null",
      })]),
      draft,
    );
    const warnings = variantWarnings({ headline: 'It is {{distance}} away', body: [paragraph] }, draft, table);
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'may-be-empty' }));
  });

  it('should list reader terms and placeholders seen only in a sibling', () => {
    const draft = variant('draft', { headline: 'Draft', body: [paragraph] });
    const sibling = variant('sibling', { headline: 'Sibling {{heirloom}}', body: [paragraph] });
    const table = templateVariables(
      template('news', ['era'], [draft, sibling]),
      catalogue([
        trigger('era', 'player', { era: 'player.era' }),
      ], {
        constants: { terms: { civilization: 'self.name' } },
        civicTerms: { defaults: { government: 'government', people: 'people' } },
      }),
      draft,
    );
    const listed = names(table);
    expect(listed).toEqual(expect.arrayContaining([
      'terms.civilization',
      'terms.civic.government',
      'terms.civic.people',
      'heirloom',
    ]));
    expect(variable(table, 'heirloom')).toMatchObject({ group: 'sibling', source: 'sibling:sibling' });
  });
});
