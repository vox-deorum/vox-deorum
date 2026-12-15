/**
 * Shared fixtures for the dashboard deal tests (deal catalog and helper logic, plus the CentralOffer,
 * InventoryPanel and DealScreen components): a typed tradable-range builder, the PrimeVue control
 * stubs, and a sample promise target.
 */
import type { NormalizedSideRange, PromiseTargetInfo } from '../../src/types/index.js';
import {
  ButtonStub,
  InputNumberStub,
  InputTextStub,
  TagStub,
} from '../../ui/tests/helpers/stubs.js';

/** A fully-legal tradable-range fixture; pass `over` to mark specific candidates illegal/absent. */
export const range = (over: Partial<NormalizedSideRange> = {}): NormalizedSideRange => ({
  netGoldPerTurn: 42,
  gold: { available: true, max: 500, reasons: [] },
  goldPerTurn: { available: true, reasons: [] },
  maps: { legal: true, reasons: [] },
  openBorders: { legal: true, reasons: [] },
  defensivePact: { legal: true, reasons: [] },
  researchAgreement: { legal: true, reasons: [] },
  peaceTreaty: { legal: true, reasons: [] },
  allowEmbassy: { legal: true, reasons: [] },
  declarationOfFriendship: { legal: true, reasons: [] },
  vassalage: { legal: true, reasons: [] },
  vassalageRevoke: { legal: true, reasons: [] },
  resources: [],
  cities: [],
  techs: [],
  thirdPartyPeace: [],
  thirdPartyWar: [],
  voteCommitments: [],
  ...over,
});

/** A major-civ promise target (Carthage) eligible for a cooperative-war pledge. */
export const carthageTarget: PromiseTargetInfo = {
  playerID: 3, teamID: 3, name: 'Carthage', kind: 'major', coopWarEligible: true,
};

/** PrimeVue control stubs so remove / amount / message inputs are drivable in jsdom. */
export const dealStubs = {
  Button: ButtonStub,
  InputNumber: InputNumberStub,
  InputText: InputTextStub,
  Tag: TagStub,
};
