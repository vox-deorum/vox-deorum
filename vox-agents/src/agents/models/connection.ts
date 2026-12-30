/**
 * @module agents/models/connection
 *
 * Tests whether the Main AI can work, before a game starts that needs it.
 */

import type { Model } from '../../types/index.js';
import { errorMessage } from '../../utils/errors.js';
import { allowsUnlistedModelReferences, discoverModels, DiscoveryError } from './discovery.js';
import { getModelConfig } from './models.js';
import { CodexProxyError, codexProxyManager } from './providers/codex-proxy.js';
import { resolveAlias } from './resolution.js';

/** How long the player waits for the test. A service that has not answered by then may still work. */
const connectionTestTimeoutMs = 5_000;

/** Says why a failed model lookup means that the AI cannot work, or returns undefined when it may still work. */
function lookupProblem(provider: string, error: unknown): string | undefined {
  if (!(error instanceof DiscoveryError)) return undefined;
  // The proxy knows which of its failures a retry cannot fix, such as a missing command.
  if (error.cause instanceof CodexProxyError) return error.cause.retryable ? undefined : error.cause.message;
  const impossible = ['auth', 'missing-credential', 'network'].includes(error.kind)
    // Its list comes from the local sign-in, so there is no server that could have a bad moment.
    || (provider === 'claude-code' && error.kind === 'provider');
  return impossible ? error.message : undefined;
}

/** Drops what providers accept in a model name but may not list: a variant such as `:nitro`, `-latest` or a date. */
const plainName = (name: string): string => name.toLowerCase().replace(/:[^/:]*$/, '').replace(/-(latest|\d{8})$/, '');

/** Looks the Main AI up at its provider, and says why it cannot work. */
async function lookUpMainModel({ provider, name }: Model): Promise<string | undefined> {
  // These run on Vertex AI, which has another list than the one a lookup reads.
  if (provider === 'google' && (name.startsWith('claude-') || process.env.GOOGLE_GENAI_USE_VERTEXAI === 'true')) return undefined;
  let models;
  try {
    models = await discoverModels(provider);
  } catch (error) {
    return lookupProblem(provider, error);
  }
  // A local server can run a model that config.json describes without listing it.
  const unlisted = allowsUnlistedModelReferences(provider)
    || (provider === 'openai-compatible' && resolveAlias('default') === undefined);
  if (unlisted || models.some((model) => plainName(model.name) === plainName(name))) return undefined;
  return `${provider}/${name} is no longer available.`;
}

/**
 * Says why the Main AI cannot work: its service refuses the credentials or cannot be reached, or the model is
 * gone. Returns undefined when it works, and when the test cannot tell, so that a game is never held back by a guess.
 */
export async function findMainModelProblem(): Promise<string | undefined> {
  let main: Model;
  try {
    main = getModelConfig('default');
  } catch (error) {
    return errorMessage(error);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), connectionTestTimeoutMs); });
  try {
    const problem = await Promise.race([lookUpMainModel(main), timeout]);
    // The Codex lookup waits for a sign-in instead of failing.
    return problem ?? (main.provider === 'codex' && codexProxyManager.loginPrompt ? 'ChatGPT needs you to sign in again.' : undefined);
  } finally {
    clearTimeout(timer);
  }
}
