/**
 * @module agents/models/catalog
 *
 * Keeps the model list of every connected service, in memory and in a file, so the portal can
 * offer models at once. The file holds model names and recommended options, never credentials.
 */

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/load.js';
import { providerCredentials } from '../../types/constants.js';
import type { DiscoveredModel } from '../../types/api.js';
import { errorMessage } from '../../utils/errors.js';
import { isRecord } from '../../utils/guards.js';
import { createLogger } from '../../utils/logger.js';
import { discoverModels, DiscoveryError } from './discovery.js';
import { resetClaudeCodeDiscovery } from './providers/claude-code-discovery.js';
import { codexProxyManager } from './providers/codex-proxy.js';
import { forgetCatalog, forgetProvider } from './resolution.js';

const logger = createLogger('ModelCatalog');

/** How old a list may be before it is refreshed in the background. */
export const modelListMaxAgeMs = 60 * 60 * 1000;

/** The same for a local server, where the player can add a model at any time. */
const localListMaxAgeMs = 60 * 1000;

/** How long a request waits for a service without a list. The lookup goes on after that. */
export const modelListWaitMs = 5_000;

/** The models a service listed, and when. */
interface ModelList {
  models: DiscoveredModel[];
  fetchedAt: number;
}

/** What is known about a service's models. */
export interface ModelListing {
  models: DiscoveredModel[];
  /** Whether the service is being asked for its list now. */
  loading?: boolean;
  /** Whether the service does not accept the credentials it has. */
  refused?: boolean;
  /** Why there is no list. */
  failure?: string;
}

/** The lists by provider, read from the file on first use. */
let lists: Map<string, ModelList> | undefined;

/** The current lookup of each provider. One that was replaced or dropped no longer counts. */
const lookups = new Map<string, Promise<ModelListing>>();

/** Failures that came after the request had stopped waiting, for the next request to report once. */
const lateFailures = new Map<string, ModelListing>();

/** The file that keeps the lists between runs. */
const listsPath = (): string => path.join(process.cwd(), 'cache', 'model-catalogs.json');

/** Whether a value from the file is a usable list. */
function isModelList(value: unknown): value is ModelList {
  return isRecord(value) && typeof value.fetchedAt === 'number' && Array.isArray(value.models)
    && value.models.every(model => isRecord(model)
      && [model.id, model.provider, model.name].every(field => typeof field === 'string'));
}

/** Gets the lists, reading the file once. A missing or damaged file counts as empty. */
function getLists(): Map<string, ModelList> {
  if (lists) return lists;
  lists = new Map();
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(listsPath(), 'utf-8'));
    if (isRecord(saved)) {
      for (const [provider, list] of Object.entries(saved)) if (isModelList(list)) lists.set(provider, list);
    }
  } catch (error) {
    logger.debug(`No saved model lists: ${errorMessage(error)}`);
  }
  return lists;
}

/** Saves the lists for the next run. Without the file they are looked up again. */
function saveLists(): void {
  try {
    fs.mkdirSync(path.dirname(listsPath()), { recursive: true });
    fs.writeFileSync(listsPath(), JSON.stringify(Object.fromEntries(getLists())));
  } catch (error) {
    logger.debug(`Could not save the model lists: ${errorMessage(error)}`);
  }
}

/** Removes a provider's list, also from the file. */
function dropList(provider: string): void {
  if (getLists().delete(provider)) saveLists();
}

/**
 * Lists a provider's models anew, sharing a lookup that is already on its way. Never rejects. A failure keeps the
 * list from before, except when the service refuses the credentials, because its models cannot be used then.
 */
function lookUp(provider: string): Promise<ModelListing> {
  const running = lookups.get(provider);
  if (running) return running;
  // Its own cache would answer with the list from the start of this process.
  if (provider === 'claude-code') resetClaudeCodeDiscovery();

  /** Whether this lookup still counts. One that a key change dropped may answer for the old key. */
  const isCurrent = (): boolean => lookups.get(provider) === lookup;
  const lookup: Promise<ModelListing> = Promise.resolve().then(() => discoverModels(provider, {})).then(
    (models): ModelListing => {
      if (!isCurrent()) return { models: [], loading: true };
      // An empty list is asked for again, because a local server may not have loaded its models yet.
      if (models.length > 0) {
        getLists().set(provider, { models, fetchedAt: Date.now() });
        saveLists();
      } else dropList(provider);
      // A game start must know every model that the portal now offers.
      forgetCatalog(provider);
      return { models };
    },
    (error: unknown): ModelListing => {
      if (!isCurrent()) return { models: [], loading: true };
      const kind = error instanceof DiscoveryError ? error.kind : undefined;
      // AWS cannot list its models, which is no problem to report.
      if (kind === 'unsupported') return { models: [] };
      const refused = kind === 'auth' || kind === 'missing-credential';
      const kept = getLists().get(provider);
      if (refused) dropList(provider);
      // The next try waits as long as after a success, so that a service that is offline is not asked all the time.
      else if (kept) kept.fetchedAt = Date.now();
      const failure = errorMessage(error, 'Unexpected error');
      // The message can quote the service's reply, so the log only names the kind of error.
      logger.warn(`Could not list the models of ${provider}: ${kind ?? 'unexpected error'}`);
      return { models: [], failure, ...(refused ? { refused } : {}) };
    },
  ).finally(() => { if (isCurrent()) lookups.delete(provider); });
  lookups.set(provider, lookup);
  return lookup;
}

/** Whether the Codex proxy waits for the player to sign in, so its lookup cannot finish by itself. */
function needsSignIn(provider: string): boolean {
  return provider === 'codex' && codexProxyManager.loginPrompt !== undefined;
}

/**
 * Gets a provider's models: at once from the kept list, refreshing an old one in the background, or
 * after a short wait for the first lookup.
 */
export async function listModels(provider: string): Promise<ModelListing> {
  const lateFailure = lateFailures.get(provider);
  if (lateFailure) {
    lateFailures.delete(provider);
    return lateFailure;
  }
  const kept = getLists().get(provider);
  if (kept && !needsSignIn(provider)) {
    const maxAge = provider === 'openai-compatible' ? localListMaxAgeMs : modelListMaxAgeMs;
    if (Date.now() - kept.fetchedAt > maxAge) void lookUp(provider);
    return { models: kept.models, ...(lookups.has(provider) ? { loading: true } : {}) };
  }
  const lookup = lookUp(provider);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), needsSignIn(provider) ? 0 : modelListWaitMs);
  });
  try {
    const listing = await Promise.race([lookup, timeout]);
    if (listing) return listing;
  } finally {
    clearTimeout(timer);
  }
  void lookup.then(listing => { if (listing.failure) lateFailures.set(provider, listing); });
  return needsSignIn(provider)
    ? { models: [], refused: true, failure: 'ChatGPT needs you to sign in again.' }
    : { models: [], loading: true };
}

/**
 * Forgets a provider's list, any lookup on its way and what game starts verified, after its credentials or sign-in
 * changed.
 */
export function forgetModels(provider: string): void {
  lookups.delete(provider);
  lateFailures.delete(provider);
  dropList(provider);
  forgetProvider(provider);
  if (provider === 'claude-code') resetClaudeCodeDiscovery();
}

/**
 * The services with complete credentials, evaluation-only ones included. One that needs no key here, such as
 * ChatGPT, counts when the configuration uses a model of it.
 */
export function connectedProviders(): string[] {
  const used = new Set(Object.values(config.llms).map(entry =>
    typeof entry === 'string' ? entry.slice(0, Math.max(0, entry.indexOf('/'))) : entry.provider));
  return Object.entries(providerCredentials)
    .filter(([provider, { required }]) => required.length > 0
      ? required.every(key => Boolean(process.env[key]?.trim()))
      : used.has(provider))
    .map(([provider]) => provider);
}

/**
 * Refreshes every connected service's list in the background when the portal starts. Codex waits until a list is
 * opened unless its proxy runs, because starting the proxy can open a sign-in page.
 */
export function prepareModelLists(): void {
  for (const provider of connectedProviders()) {
    if (provider !== 'codex' || codexProxyManager.state === 'ready') void lookUp(provider);
  }
}
