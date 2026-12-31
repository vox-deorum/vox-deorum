/** The models every list in the portal offers, and the wizard that connects one more service for a list. */

import { shallowReactive, shallowRef } from 'vue';
import { api } from '@/api/client';
import type { ModelRole } from '@/presentation/model-options';
import { modelDefinition } from '@/utils/config-utils';
import { errorMessage } from '@/utils/errors';
import { createPoller } from '@/utils/polling';
import type { ConfiguredModelsResponse, DiscoveredModel, VoxAgentsConfig } from '@/utils/types';

const pollIntervalMs = 2000;

/** The last catalog the server sent, which stays while a newer one loads. */
export const modelCatalog = shallowReactive<ConfiguredModelsResponse & { ready: boolean; problem: string }>({
  defaultModel: undefined, models: [], connected: [], loading: [], failures: [],
  /** Whether a catalog arrived yet. */
  ready: false,
  /** Why the last request failed, or ''. */
  problem: '',
});

let watchers = 0;
let requests = 0;
let pending = false;

/** Ask for the catalog now, replacing a request from before the last change. */
export async function reloadModelCatalog(): Promise<void> {
  const request = ++requests;
  pending = true;
  try {
    const answer = await api.getConfigModels();
    if (request === requests) Object.assign(modelCatalog, { defaultModel: undefined, ...answer, ready: true, problem: '' });
  } catch (caught) {
    if (request === requests) modelCatalog.problem = errorMessage(caught, 'Could not load the models.');
  } finally {
    if (request === requests) pending = false;
  }
}

const poller = createPoller(() => {
  if (!pending && modelCatalog.loading.length) void reloadModelCatalog();
}, pollIntervalMs);

/** Load the catalog for an open page, and follow the lists that are still loading until the returned function is called. */
export function watchModelCatalog(): () => void {
  if (!watchers++ && !pending) void reloadModelCatalog();
  const release = poller.acquire();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    watchers--;
    release();
  };
}

/** Make a model the Main AI when there is none yet. One that no list offers may be gone, so it stays with its setup. */
export async function adoptMainAi(id: string): Promise<void> {
  const model = modelCatalog.models.find(entry => entry.id === id);
  if (!model) return;
  const { config } = await api.getCurrentConfig();
  if (config.llms.default !== undefined) return;
  await api.updateCurrentConfig({ config: {
    ...config, llms: { [id]: modelDefinition(model), ...config.llms, default: id },
  } });
  void reloadModelCatalog();
}

/** What setting up a service saved: its model, and the credentials it changed. */
export interface ServiceSetup {
  model: DiscoveredModel;
  apiKeys: Record<string, string>;
}

/** A service being set up for one model list. App.vue shows the wizard for it. */
export interface ServiceSetupRequest {
  service: string;
  modelRole: ModelRole;
  config: VoxAgentsConfig | null;
  apiKeys: Record<string, string>;
}
export const serviceSetupRequest = shallowRef<ServiceSetupRequest | null>(null);

/** Counts the setups asked for and ended, so that one which ended before the settings arrived does not open. */
let setups = 0;
/** Takes the outcome of the open wizard. */
let finish: (result: ServiceSetup | null) => void = () => undefined;

/**
 * Open the wizard over the page at one service, with the page's own credentials when it edits them. Resolves to what
 * the wizard saved, or null when the player cancels.
 */
export async function setUpService(service: string, modelRole: ModelRole, edited?: Record<string, string>): Promise<ServiceSetup | null> {
  const setup = ++setups;
  // The wizard reads the settings again when it saves, so it can open without them.
  const { config, apiKeys } = await api.getCurrentConfig().catch(() => ({ config: null, apiKeys: {} }));
  if (setup !== setups) return null;
  finish(null);
  return new Promise(resolve => {
    finish = resolve;
    serviceSetupRequest.value = { service, modelRole, config, apiKeys: edited ?? apiKeys };
  });
}

/** Close the wizard and give its outcome to the list that opened it. */
export function finishServiceSetup(result: ServiceSetup | null): void {
  setups++;
  serviceSetupRequest.value = null;
  if (result) {
    const { model } = result;
    // The list can show the new choice by name before the server's next answer.
    if (!modelCatalog.models.some(({ id }) => id === model.id)) modelCatalog.models = [...modelCatalog.models, model];
    void reloadModelCatalog();
  }
  finish(result);
  finish = () => undefined;
}
