/** What a model list offers: the models that fit its job, then the services still to set up. */

import { localProvider, serviceName, setupProviders } from '@/utils/connection-services';
import {
  isEvaluationOnlyProvider, isKnownNonChatModel, type ConfiguredModelsResponse, type DiscoveredModel, type ListedModel, type SelectOption,
} from '@/utils/types';

/** What a model is chosen for. A judge evaluates, so it can also use models made only for that. */
export type ModelRole = 'chat' | 'judge' | 'embedding';

/** A titled part of a model list. */
export interface ModelGroup {
  label: string;
  items: SelectOption[];
}

/** The services whose embedding models Vox Deorum can call. */
const embeddingProviders = ['openai', localProvider];

/** Marks the value of an entry that sets up a service instead of choosing a model. */
const setupPrefix = 'set-up:';

/** Whether a model turns text into numbers. Catalogs do not say, so an unsaved one is known by its name. */
function isEmbeddingModel({ name, recommendedOptions }: DiscoveredModel): boolean {
  return recommendedOptions?.embeddingSize !== undefined || /embed/i.test(name);
}

/** Whether a model can do the job. */
export function fitsRole(model: DiscoveredModel, role: ModelRole): boolean {
  if (role === 'embedding') {
    return isEmbeddingModel(model) && (model.recommendedOptions?.embeddingSize !== undefined || embeddingProviders.includes(model.provider));
  }
  if (role === 'judge' && isEvaluationOnlyProvider(model.provider)) return true;
  return !isEmbeddingModel(model) && !isKnownNonChatModel(model.provider, model.name);
}

/** Whether a service has models for the job. */
function serviceFits(provider: string, role: ModelRole): boolean {
  if (role === 'embedding') return embeddingProviders.includes(provider);
  return role === 'judge' || !isEvaluationOnlyProvider(provider);
}

/** The service that a chosen entry sets up, or undefined for a model. */
export function serviceToSetUp(value: string | null | undefined): string | undefined {
  return value?.startsWith(setupPrefix) ? value.slice(setupPrefix.length) : undefined;
}

interface ModelGroupOptions {
  /** The page's own choices, which come before the models. A model among them is not listed twice. */
  first?: ModelGroup;
  /** Definitions the page has not saved yet. They replace saved ones with the same ID. */
  definitions?: ListedModel[];
  /** The value in use, which stays selectable when nothing offers it. */
  current?: string | null;
  /** Leave out the services still to set up. */
  modelsOnly?: boolean;
}

/** Names a saved model by its service, or by its definition when that has a name of its own, such as `careful`. */
function savedLabel({ id, provider, name }: ListedModel): string {
  return id === `${provider}/${name}` ? `${name} (${serviceName(provider)})` : id;
}

/** Everything a model list offers for a job, in titled groups. */
export function modelGroups(
  catalog: Pick<ConfiguredModelsResponse, 'models' | 'connected'> & { ready: boolean },
  role: ModelRole,
  { first = { label: 'General', items: [] }, definitions = [], current, modelsOnly }: ModelGroupOptions = {},
): ModelGroup[] {
  const own = new Set(first.items.map(({ value }) => value));
  const defined = new Set(definitions.map(({ id }) => id));
  const models = [...definitions, ...catalog.models.filter(({ id }) => !defined.has(id))]
    .filter(model => !own.has(model.id) && fitsRole(model, role));
  /** The entries for some of the models, by name. */
  const entries = (list: ListedModel[], label: (model: ListedModel) => string): SelectOption[] =>
    list.map(model => ({ label: label(model), value: model.id })).sort((left, right) => left.label.localeCompare(right.label));
  const listed = models.filter(model => !model.saved);
  const kept = current && !own.has(current) && !models.some(({ id }) => id === current) ? [{ label: current, value: current }] : [];

  return [
    { label: first.label, items: [...first.items, ...kept] },
    { label: 'Saved models', items: entries(models.filter(model => model.saved), savedLabel) },
    ...[...new Set(listed.map(({ provider }) => provider))].map(provider => ({
      label: serviceName(provider), items: entries(listed.filter(model => model.provider === provider), ({ name }) => name),
    })),
    {
      label: 'More services',
      // Which services are connected is only known once the catalog arrived.
      items: modelsOnly || !catalog.ready ? [] : setupProviders
        .filter(({ provider }) => serviceFits(provider, role) && !catalog.connected.includes(provider))
        .map(({ provider, label }) => ({ label: `Set up ${label}`, value: setupPrefix + provider })),
    },
  ].filter(({ items }) => items.length > 0);
}

/** Why models may be missing from the lists, or ''. */
export function catalogNote({ loading, failures, problem, ready }: Pick<ConfiguredModelsResponse, 'loading' | 'failures'> & { problem: string; ready: boolean }): string {
  if (problem) return problem;
  if (!ready) return 'Loading models…';
  return [
    ...(loading.length ? [`Loading models from ${loading.map(serviceName).join(', ')}…`] : []),
    ...(failures.length ? [`Some models are missing. ${failures.join(' ')}`] : []),
  ].join(' ');
}
