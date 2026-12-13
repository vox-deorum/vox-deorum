/** Builders shared by the wonder, culture and civic event story tests. */
import { expect } from 'vitest';
import type { NewspaperEvent, NewspaperSnapshot } from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { EditorialConfig } from '../../src/newspaper/editorial/config/schema.js';
import { stockEditorialConfig } from './newspaper-config.js';
import { evidence, relationship, snapshot } from './newspaper-diplomacy.js';
import { cityRow, gameEvent, runStockCheck } from './newspaper-editorial.js';

/** Load the stock catalogue with only the named rules and their templates. */
export async function stockRules(ids: string[]): Promise<EditorialConfig> {
  const stock = await stockEditorialConfig();
  return { ...stock, triggers: stock.triggers.filter(rule => ids.includes(rule.id)),
    templates: stock.templates.filter(template => template.triggers.some(id => ids.includes(id))) };
}

/** Make the story's event, numbered 100 on turn 10 unless given, recorded after that turn's city readings so it can link them. */
export function storyEvent(type: string, values: NewspaperEvent['values'], turn = 10, id = 100): NewspaperEvent {
  const row = gameEvent(id, type, turn, values);
  return { ...row, source: { ...row.source, createdAt: turn * 1000 + 9 } };
}

/** Record a city of France (Tours) or Brazil (Recife), with an optional second city for the same owner. */
export function storyCity(owner: number, turn: number, values: NewspaperSnapshot['values'] = {}, id = 10 + owner): NewspaperSnapshot {
  return cityRow(id, turn, 2 * id - 10, owner, owner === 0 ? 'Tours' : 'Recife', { Wonders: [], ...values });
}

/** Make a building completion on the plot and under the owner of its city. */
export function construction(owner: number, building: string, flags: NewspaperEvent['values'] = {}, turn = 10): NewspaperEvent {
  return storyEvent('CityConstructed', {
    OwnerID: owner, CityID: 10 + owner, CityX: 10 + owner * 2, CityY: 2, Building: building,
    IsGoldPurchase: false, IsFaithPurchase: false, ...flags,
  }, turn);
}

export interface StoryOptions { met?: boolean; war?: boolean; only?: string }

/** Run the given rules for France with dated contact with Brazil and enough page space for the story. */
export async function storyCheck(config: EditorialConfig, events: NewspaperEvent[], cities: NewspaperSnapshot[] = [],
  earlier: NewspaperSnapshot[] = [], options: StoryOptions = {}) {
  const relations = options.met === false ? [] : [relationship(1, options.war ? 'war' : 'peace')];
  const observations = [5, 10].flatMap(turn => [
    snapshot(0, turn, relations),
    ...(options.met === false ? [] : [snapshot(1, turn, [relationship(0, options.war ? 'war' : 'peace')])]),
  ]);
  const playerRows = observations.map(row => ({
    subjectID: row.subjectID, values: { Era: 'Ancient Era' }, source: row.source,
  }));
  const projected = {
    ...evidence(events, observations), players: playerRows.filter(row => row.source.turn === 10), cities,
    history: {
      fromTurn: 5, baseline: { cities: [], players: [] },
      snapshots: { cities: [...earlier, ...cities], players: playerRows }, events, gaps: [],
    },
  };
  const rules = options.only ? {
    ...config, triggers: config.triggers.filter(rule => rule.id === options.only),
    templates: config.templates.filter(template => template.triggers.includes(options.only!)),
  } : config;
  const run = await runStockCheck(projected, rules, {
    playerIdentities: { 0: { name: 'France', major: true, teamId: 100 }, 1: { name: 'Brazil', major: true, teamId: 101 } },
    accessScores: config.constants.access,
  });
  expect(run.choiceErrors).toEqual([]);
  /** Read the audit entry for one rule and subject. */
  function audit(rule: string, subject = 'event/100') {
    return run.result.decision.triggerAudit.find(entry => entry.rule === rule)?.subjects.find(entry => entry.subject === subject);
  }
  return {
    /** Read the editor's outcome for one rule and subject. */
    outcome(rule: string, subject?: string) {
      return audit(rule, subject)?.outcome;
    },
    /** Read one value supplied by a successful rule. */
    value(rule: string, name: string, subject?: string) {
      return audit(rule, subject)?.expressions.find(entry => entry.field === `values.${name}`)?.value;
    },
    /** Find the printed article by the rule that supplied it. */
    article(rule: string) {
      return run.stories(rule)[0];
    },
  };
}
