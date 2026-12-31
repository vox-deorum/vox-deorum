/**
 * @module agents/config/defaults
 *
 * Default `VoxAgentsConfig` shipped with the codebase.
 * `config.json` overrides individual values, including the shipped embedder,
 * through `mergeConfigWithDefaults`. No Main AI (`llms.default`) is shipped.
 */

import type { VoxAgentsConfig } from '../../types/index.js';

/**
 * Default configuration values
 */
export const defaultConfig: VoxAgentsConfig = {
  agent: {
    name: 'vox-agents'
  },
  webui: {
    port: 5555,
    enabled: true
  },
  mcpServer: {
    transport: {
      type: 'http',
      endpoint: 'http://127.0.0.1:4000/mcp'
    }
  },
  logging: {
    level: 'info'
  },
  llms: {
    'openai-compatible/embedder': {
      provider: 'openai-compatible',
      name: 'embedder',
      options: { embeddingSize: 4096 }
    },
    'embedder': 'openai-compatible/embedder',
  },
  configsDir: 'configs',
  episodeDbPath: 'episodes.duckdb',
  telemetryDir: '',
  obs: {
    wsPort: 4455
  },
  useDX11: true,
  prompts: false
};
