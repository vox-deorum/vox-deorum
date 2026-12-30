/** Check that the stock designs give every era a printable, varied choice of newspaper. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { scaleEditorialConstants } from '../../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions } from '../../../../../src/newspaper/editorial/config/load.js';
import { evaluateEditorialTerms } from '../../../../../src/newspaper/editorial/check.js';
import { evaluatePresentation, fittingFrontLayouts, prepareFrontLayouts } from '../../../../../src/newspaper/editorial/presentation/eligibility.js';
import { choosePressRunDesign } from '../../../../../src/newspaper/editorial/presentation/issue.js';
import { selectMastheadRule } from '../../../../../src/newspaper/editorial/presentation/masthead-rules.js';
import { resolveMasthead } from '../../../../../src/newspaper/editorial/presentation/masthead.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { receiverFacts } from '../../../../helpers/newspaper-presentation.js';

/** Give the editor the recorded era, policy branches, and civilization of one receiver. */
function stockFacts(era: string | null | undefined, name?: string, policies: Record<string, string[]> = {}) {
  return receiverFacts({ ...(era === undefined ? {} : { Era: era }), PolicyBranches: policies }, { name }).facts;
}

describe('stock newspaper designs', () => {
  let config: Awaited<ReturnType<typeof stockEditorialConfig>>;
  let compiled: Awaited<ReturnType<typeof getEditorialExpressions>>;
  beforeAll(async () => {
    config = await stockEditorialConfig();
    compiled = await getEditorialExpressions(config);
  });

  it('should print in some design for a receiver without a recorded civilization in every era', async () => {
    for (const era of ['Ancient', 'Classical', 'Medieval', 'Renaissance', 'Industrial', 'Modern', 'Atomic', 'Information', 'Future', 'Unknown', null, undefined]) {
      const batch = { facts: stockFacts(era) };
      const weights = await evaluatePresentation(config, compiled, batch);
      const terms = await evaluateEditorialTerms(compiled, batch);
      expect(config.designs.some(design => (weights.get(design) ?? 0) > 0 && resolveMasthead(design, terms)), String(era)).toBe(true);
    }
  });

  // The era rule of each early-material design is the subject here, so the designs are named.
  it.each([
    { id: 'handprint-shelter', eras: ['Ancient'] },
    { id: 'potsherd-dispatches', eras: ['Ancient', 'Classical'] },
    { id: 'scribes-roll', eras: ['Classical'] },
  ])('should offer $id only in its recorded eras', async ({ id, eras }) => {
    const design = config.designs.find(entry => entry.id === id)!;
    for (const era of ['Ancient', 'Classical', 'Medieval', undefined]) {
      const weights = await evaluatePresentation(config, compiled, { facts: stockFacts(era) });
      expect((weights.get(design) ?? 0) > 0, String(era)).toBe(eras.includes(era!));
    }
  });

  // Underground typescript belongs to an unhappy Order government, so an unrecorded happiness does not qualify.
  it.each([
    { ideology: 'Order', happiness: 30, era: 'Atomic', offered: true },
    { ideology: 'Order', happiness: 70, era: 'Atomic', offered: false },
    { ideology: 'Order', happiness: undefined, era: 'Atomic', offered: false },
    { ideology: 'Freedom', happiness: 30, era: 'Atomic', offered: false },
    { ideology: 'Order', happiness: 30, era: 'Modern', offered: false },
  ])('should offer the carbon-copy typescript under $ideology at $happiness happiness in $era: $offered', async ({ ideology, happiness, era, offered }) => {
    const { facts } = receiverFacts({
      Era: era, PolicyBranches: { [ideology]: [] }, ...(happiness === undefined ? {} : { HappinessPercentage: happiness }),
    });
    const design = config.designs.find(entry => entry.id === 'carbon-copy-typescript')!;
    const weights = await evaluatePresentation(config, compiled, { facts });
    expect((weights.get(design) ?? 0) > 0).toBe(offered);
  });

  it.each(['Ancient Era', 'Classical Era'])('should offer at least three competitive opening designs in the %s', async era => {
    // Austria relies on general designs. Egypt has a strong regional choice that raises the cutoff.
    for (const name of ['Austria', 'Egypt']) {
      const batch = { facts: stockFacts(era, name), constants: scaleEditorialConstants(config.constants, 1) };
      const weights = await evaluatePresentation(config, compiled, batch);
      const terms = await evaluateEditorialTerms(compiled, batch);
      const fronts = prepareFrontLayouts(config, weights, terms);
      for (const breaking of [false, true]) {
        const eligible = [...fittingFrontLayouts(fronts, breaking).keys()];
        const { audit } = choosePressRunDesign(eligible, weights, createInitialPublicationState(), () => 0);
        const choices = audit.candidates.filter(candidate => candidate.drawWeight > 0);
        expect(choices.length, `${name}, ${breaking ? 'breaking' : 'regular'}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it.each([
    { era: 'Medieval', policies: { Fealty: ['Fiefdoms'] } },
    { era: 'Atomic', policies: { Industry: [], Order: ['Five-Year Plan'] } },
  ])('should give the competitive $era formats distinct mastheads', async ({ era, policies }) => {
    const batch = { facts: stockFacts(era, 'The Netherlands', policies as Record<string, string[]>) };
    const weights = await evaluatePresentation(config, compiled, batch);
    const terms = await evaluateEditorialTerms(compiled, batch);
    const strongest = Math.max(...config.designs.map(design => weights.get(design) ?? 0));
    expect(strongest).toBeGreaterThan(0);
    const competitive = config.designs.filter(design => (weights.get(design) ?? 0) >= strongest / 2);
    expect(competitive.length).toBeGreaterThan(1);
    const names: string[] = [];
    let themed = 0;
    for (const design of competitive) {
      const choice = await selectMastheadRule({
        campaignId: 'recording', receiverPlayerId: 0, design, rules: config.mastheadRules!, compiled, batch, terms,
      });
      if (choice) themed++;
      const title = (choice ?? resolveMasthead(design, terms))?.title;
      expect(title).toBeTruthy();
      names.push(title!);
    }
    expect(themed).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(competitive.length);
  });
});
