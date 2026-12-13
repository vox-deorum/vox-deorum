import type { NewspaperEvidence, NewspaperEvent } from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { editorialConfigSchema, type EditorialConfig } from '../../src/newspaper/editorial/config/schema.js';
import { deepFreeze } from './newspaper-config.js';

export const editionBriefRule = {
  id: 'fixture-edition-brief', subject: 'event', tier: 'filler', event: 'PlayerAdoptPolicyBranch',
  when: 'event.branch?.startsWith("Fixture brief ")', adjust: '-29',
};

export const editionBriefTemplate = {
  id: editionBriefRule.id, triggers: [editionBriefRule.id], tags: ['domestic'], weight: { base: 1 },
  variants: [{ id: 'fixture-brief', headline: 'Council brief', body: ['The council reviewed its agenda.'], weight: { base: 1 } }],
};

const briefedCatalogues = new WeakMap<EditorialConfig, EditorialConfig>();

/** Parse one catalogue with the fixture brief rule once, so every check on that catalogue reuses its expressions. */
function briefedCatalogue(config: EditorialConfig): EditorialConfig {
  let prepared = briefedCatalogues.get(config);
  if (!prepared) {
    prepared = deepFreeze(editorialConfigSchema.parse({
      ...config, triggers: [...config.triggers, editionBriefRule], templates: [...config.templates, editionBriefTemplate],
      // The briefs share one rule across issues, so both repetition penalties would push them off the page.
      defaults: { ...config.defaults, rulePenalty: 0, ruleFatigue: 0 },
    }));
    briefedCatalogues.set(config, prepared);
  }
  return prepared;
}

/** Add low-priority, unrelated reports for a test that needs to print the story under test. */
export function withEditionBriefs(evidence: NewspaperEvidence, config: EditorialConfig, count = 4) {
  const turn = evidence.request.cutoffTurn;
  const briefs: NewspaperEvent[] = Array.from({ length: count }, (_, index) => {
    const id = 90_000 + 10 * turn + index;
    return { type: editionBriefRule.event, values: { PlayerID: evidence.request.receiverPlayerID, Branch: `Fixture brief ${id}` },
      source: { table: 'GameEvents', id, turn, createdAt: id } };
  });
  return {
    evidence: { ...evidence, events: [...evidence.events, ...briefs] },
    config: briefedCatalogue(config),
  };
}
