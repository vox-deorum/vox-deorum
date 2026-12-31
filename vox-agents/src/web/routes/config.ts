/**
 * @module web/routes/config
 *
 * Configuration management API endpoints for reading and updating
 * config.json and .env files.
 */

import { Router, Request, Response } from 'express';
import fs from 'fs/promises';
import path from 'path';
import dotenv from 'dotenv';
import { createLogger } from '../../utils/logger.js';
import { errorMessage } from '../../utils/errors.js';
import { config, loadVoxConfig, refreshConfig } from '../../agents/config/load.js';
import { reloadRootPrompts, validatePromptsSetting } from '../../agents/prompts/prompt-files.js';
import { defaultConfig } from '../../agents/config/defaults.js';
import { computeConfigDiff } from '../../agents/config/diff.js';
import { getEnvFilePath } from '../../agents/config/env.js';
import { connectedProviders, forgetModels, listModels } from '../../agents/models/catalog.js';
import { findMainModelProblem } from '../../agents/models/connection.js';
import { discoverModels, DiscoveryError } from '../../agents/models/discovery.js';
import { getModelConfig } from '../../agents/models/models.js';
import { lacksMainModel, selectModelReference } from '../../agents/models/resolution.js';
import { recommendTierModels } from '../../agents/models/rules.js';
import { claudeCodeRuntime } from '../../agents/models/providers/claude-code-runtime.js';
import { codexProxyManager, ensureCodexProxy } from '../../agents/models/providers/codex-proxy.js';
import { validateModelTimeouts } from '../../agents/models/timeouts.js';
import { agentRegistry } from '../../agents/runtime/agent-registry.js';
import { modelTiers } from '../../types/config.js';
import { providerCredentials } from '../../types/constants.js';
import { sendError } from '../http-utils.js';
import type {
  ClaudeCodeLoginResponse,
  ClaudeCodeStatusResponse,
  CodexLoginResponse,
  CodexStatusResponse,
  ConfigCheckResponse,
  ConfiguredModelsResponse,
  ConfigResponse,
  DiscoverModelsRequest,
  DiscoverModelsResponse,
  DiscoveredModel,
  DiscoveryErrorResponse,
  ErrorResponse,
  ListedModel,
  VoxAgentsConfig,
} from '../../types/index.js';

const logger = createLogger('config', 'webui');
const router = Router();
let codexLoginError: string | null = null;

/** Every environment variable that connects a service, by provider. */
const credentialKeys = Object.entries(providerCredentials)
  .map(([provider, { required, optional = [] }]) => ({ provider, keys: [...required, ...optional] }));

/** Whether config.json exists but cannot be read, so that saving would replace whatever its author wrote. */
async function isConfigDamaged(): Promise<boolean> {
  try {
    JSON.parse(await fs.readFile(path.join(process.cwd(), 'config.json'), 'utf-8'));
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** The credentials in use by provider, to notice which services a save changes. */
function currentCredentials(): Map<string, string> {
  return new Map(credentialKeys.map(({ provider, keys }) =>
    [provider, JSON.stringify(keys.map(key => process.env[key]?.trim() ?? ''))]));
}

/**
 * Whether an `llms` key says who uses a model, such as `default`, `diplomat` or `diplomat.small`. Offering one as a
 * model would let a player point `default` at itself.
 */
function isRoleName(key: string): boolean {
  const base = key.replace(/\.(?:default|small|large|evaluator)$/, '');
  return (modelTiers as readonly string[]).includes(key) || key === 'evaluator' || key === 'embedder' || agentRegistry.has(base);
}

/** Lists the model definitions in the configuration, each under its own key so that its options apply. */
function savedModels(): ListedModel[] {
  return Object.entries(config.llms).flatMap(([id, definition]) =>
    typeof definition === 'string' || isRoleName(id) ? [] : [{
      id, provider: definition.provider, name: definition.name, saved: true,
      ...(definition.options === undefined ? {} : { recommendedOptions: definition.options }),
    }]);
}

/** Finds the model LLM leaders use without one of their own, or undefined without a Main AI. */
function leaderModel(): DiscoveredModel | undefined {
  try {
    const reference = selectModelReference('simple-strategist');
    if (lacksMainModel(reference)) return undefined;
    const { provider, name } = getModelConfig(reference);
    return { id: `${provider}/${name}`, provider, name };
  } catch (error) {
    logger.warn(`Could not resolve the configured default model: ${errorMessage(error, 'Unexpected error')}`);
    return undefined;
  }
}

/** Validates the narrow JSON shape accepted by the model-discovery route. */
function isDiscoveryRequest(value: unknown): value is DiscoverModelsRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  if (typeof request.provider !== 'string' || request.provider.trim() === '') return false;
  if (request.credentials === undefined) return true;
  return request.credentials !== null
    && typeof request.credentials === 'object'
    && !Array.isArray(request.credentials)
    && Object.values(request.credentials).every((credential) => typeof credential === 'string');
}

/** Comment lines read after a trial entry, to catch a quoted value that would run on into later entries. */
const followingEnvLines = '\n#\'\n#"\n#`\n';

/**
 * Writes one .env entry in a quoting style that dotenv reads back exactly, or returns undefined when
 * no style does. dotenv never unescapes quotes or backslashes, so neither is escaped here; only
 * double quotes turn `\n` and `\r` back into line breaks. `rest` is the file content after this entry.
 */
function formatEnvEntry(key: string, value: string, rest: string): string | undefined {
  const escapedBreaks = value.replace(/\n/g, '\\n').replace(/\r/g, '\\r');
  const entries = [`${key}=${value}`, `${key}='${value}'`, `${key}=\`${value}\``, `${key}="${escapedBreaks}"`];
  const readsBackBefore = (following: string) =>
    entries.find((entry) => dotenv.parse(entry + following)[key] === value);
  // Prefer a style that stays intact whatever is added later. A quoted value ending in a backslash
  // only reads back when no matching quote follows, so otherwise check it against the real lines.
  return readsBackBefore(followingEnvLines) ?? readsBackBefore(`\n${rest}`);
}

/** Formats environment variables as .env content, throwing for a value the file cannot hold. */
function formatEnvFile(env: Record<string, string>): string {
  // Built from the last entry up, so each one can be checked against what follows it.
  return Object.entries(env).reduceRight((rest, [key, value]) => {
    const entry = formatEnvEntry(key, value, rest);
    if (entry === undefined) {
      throw new Error(`The value of ${key} cannot be stored in .env as entered. Change its quotes, backslashes or # and save again.`);
    }
    return `${entry}\n${rest}`;
  }, '');
}

/**
 * GET /api/config
 * Get current configuration from config.json and .env
 */
router.get('/', async (_req: Request, res: Response<ConfigResponse | ErrorResponse>) => {
  try {
    const config = loadVoxConfig('config.json');

    const envPath = getEnvFilePath();
    let apiKeys: Record<string, string> = {};

    if (envPath) {
      try {
        const envContent = await fs.readFile(envPath, 'utf-8');
        apiKeys = dotenv.parse(envContent);
      } catch {
        logger.debug('.env file not found or could not be read');
      }
    }

    res.json({
      config,
      apiKeys
    });
  } catch (error) {
    logger.error('Error loading configuration', error);
    sendError(res, 500, 'Failed to load configuration');
  }
});

/**
 * GET /api/config/check
 * Check whether a Main AI has been chosen, and whether it can work.
 */
router.get('/check', async (_req: Request, res: Response<ConfigCheckResponse | ErrorResponse>) => {
  try {
    const config = loadVoxConfig('config.json');
    const configured = config.llms.default !== undefined;
    const problem = configured ? await findMainModelProblem() : undefined;
    res.json({ configured, ...(problem === undefined ? {} : { problem }) });
  } catch (error) {
    logger.error('Error checking setup status', error);
    sendError(res, 500, 'Failed to check setup status');
  }
});

/** Discovers models for one provider using credentials supplied by the setup flow. */
router.post('/models', async (
  req: Request<object, object, DiscoverModelsRequest>,
  res: Response<DiscoverModelsResponse | DiscoveryErrorResponse>,
) => {
  if (!isDiscoveryRequest(req.body)) {
    sendError(res, 400, 'A provider and string credentials are required for model discovery.', { kind: 'unsupported' });
    return;
  }
  try {
    const models = await discoverModels(req.body.provider, req.body.credentials ?? {});
    const recommendedTiers = recommendTierModels(req.body.provider, models);
    res.json({
      provider: req.body.provider,
      models,
      ...(recommendedTiers === undefined ? {} : { recommendedTiers }),
    });
  } catch (error) {
    if (error instanceof DiscoveryError) {
      sendError(res, error.status, error.message, { kind: error.kind });
      return;
    }
    logger.error('Error discovering models', error);
    sendError(res, 502, 'Could not discover models', { kind: 'network' });
  }
});

/**
 * GET /api/config/models
 * List the saved models and those of every connected service, without the services' credentials.
 */
router.get('/models', async (_req: Request, res: Response<ConfiguredModelsResponse | ErrorResponse>) => {
  const listings = await Promise.all(connectedProviders().map(async provider => ({ provider, ...await listModels(provider) })));
  const saved = savedModels();
  const savedIds = new Set(saved.map(({ id }) => id));
  const defaultModel = leaderModel();
  res.json({
    ...(defaultModel === undefined ? {} : { defaultModel }),
    models: [...saved, ...listings.flatMap(({ models }) => models).filter(({ id }) => !savedIds.has(id))],
    connected: listings.filter(({ refused }) => !refused).map(({ provider }) => provider),
    loading: listings.filter(({ loading }) => loading).map(({ provider }) => provider),
    failures: listings.flatMap(({ failure }) => failure === undefined ? [] : [failure]),
  });
});

/** Starts Codex authentication without holding the portal request open. */
router.post('/codex/login', (_req: Request, res: Response<CodexLoginResponse | ErrorResponse>) => {
  codexLoginError = null;
  void ensureCodexProxy().catch((error) => {
    codexLoginError = errorMessage(error, 'Unexpected error');
    logger.warn(`Codex login startup failed: ${codexLoginError}`);
  });
  res.status(202).json({ state: codexProxyManager.state });
});

/** Returns Codex lifecycle state plus a temporary login prompt or startup error. */
router.get('/codex/status', (_req: Request, res: Response<CodexStatusResponse | ErrorResponse>) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    state: codexProxyManager.state,
    phase: codexProxyManager.phase ?? null,
    login: codexProxyManager.loginPrompt ?? null,
    error: codexLoginError,
  });
});

/** Starts the Claude Code download and sign-in, or joins the running one, without holding the request open. */
router.post('/claude-code/login', (_req: Request, res: Response<ClaudeCodeLoginResponse>) => {
  res.status(202).json({ state: claudeCodeRuntime.startSetup(() => forgetModels('claude-code')) });
});

/** Returns how far the Claude Code setup is, or the error that stopped it. */
router.get('/claude-code/status', (_req: Request, res: Response<ClaudeCodeStatusResponse>) => {
  res.set('Cache-Control', 'no-store');
  res.json(claudeCodeRuntime.setupStatus);
});

/**
 * POST /api/config
 * Update configuration in config.json and .env
 */
router.post('/', async (req: Request<object, object, Partial<ConfigResponse>>, res: Response<{ success: boolean } | ErrorResponse>) => {
  let keysWritten = false;
  try {
    const { config, apiKeys } = req.body;
    const configDiff = config === undefined
      ? undefined
      : computeConfigDiff(config as VoxAgentsConfig, defaultConfig);

    try {
      // Reject an invalid root prompt folder before writing anything, so it is never saved and the
      // portal shows the reason.
      if (configDiff !== undefined) {
        validatePromptsSetting((config as VoxAgentsConfig).prompts ?? false, 'config.prompts');
      }

      // The saved .env is reloaded into process.env below, so reject malformed timeouts first.
      if (apiKeys) {
        validateModelTimeouts(apiKeys);
      }
    } catch (error) {
      sendError(res, 400, errorMessage(error));
      return;
    }

    // The portal showed the defaults instead of this file, so saving would lose what is in it.
    if (configDiff !== undefined && await isConfigDamaged()) {
      sendError(res, 409, 'config.json has a mistake in it and cannot be read. Correct or remove the file, then save again.');
      return;
    }

    // Update .env before config.json so an API-key write failure cannot install a new default model.
    const envPath = getEnvFilePath();
    if (apiKeys && envPath) {
      // Read existing .env and merge. New keys override while existing keys are preserved.
      let existingKeys: Record<string, string> = {};
      try {
        const existingContent = await fs.readFile(envPath, 'utf-8');
        existingKeys = dotenv.parse(existingContent);
      } catch (error) {
        // Starting fresh on a read failure could overwrite keys we couldn't load.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }

      // The key of one local server must never reach another.
      const newServer = apiKeys.OPENAI_COMPATIBLE_URL !== undefined && apiKeys.OPENAI_COMPATIBLE_URL !== existingKeys.OPENAI_COMPATIBLE_URL;
      const forgottenKey: Record<string, string> = newServer && existingKeys.OPENAI_COMPATIBLE_API_KEY ? { OPENAI_COMPATIBLE_API_KEY: '' } : {};
      let envContent: string;
      try {
        envContent = formatEnvFile({ ...existingKeys, ...forgottenKey, ...apiKeys });
      } catch (error) {
        sendError(res, 400, errorMessage(error));
        return;
      }
      await fs.writeFile(envPath, envContent);
      keysWritten = true;
      logger.info('Updated .env file');

      const before = currentCredentials();
      dotenv.config({ path: envPath, override: true });
      logger.info('Reloaded environment variables');
      for (const [provider, credentials] of currentCredentials()) {
        if (credentials !== before.get(provider)) forgetModels(provider);
      }
    }

    if (configDiff !== undefined) {
      const configPath = path.join(process.cwd(), 'config.json');

      await fs.writeFile(configPath, JSON.stringify(configDiff, null, 2));
      logger.info('Updated config.json');

      refreshConfig();
      logger.info('Refreshed system configuration');
      // Reload the root prompt folder, validated above, so later chats read the saved files.
      reloadRootPrompts();
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Error updating configuration', error);
    sendError(res, 500, keysWritten
      ? 'The connection details were saved, but the configuration update failed. Check Settings and try again.'
      : 'Failed to update configuration');
  }
});

export default router;
