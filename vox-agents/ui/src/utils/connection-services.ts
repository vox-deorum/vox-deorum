/** The services a player can connect, by the way they connect. The wizard and the model lists share it. */

import { llmProviders } from '@/utils/types';

/** The provider behind every server the player runs. */
export const localProvider = 'openai-compatible';

/** The ways to connect, with the services of each. A service's value is its provider, except for local servers. */
export const connectionPaths = [
  {
    value: 'subscription', title: 'Use a subscription', icon: 'pi-cloud', question: 'Which subscription?',
    detail: 'Use your plan with ChatGPT, Claude, Synthetic.new or Chutes.ai.',
    services: [
      { label: 'ChatGPT', value: 'codex' }, { label: 'Claude', value: 'claude-code' },
      { label: 'Synthetic.new', value: 'synthetic' }, { label: 'Chutes.ai', value: 'chutes' },
    ],
  },
  {
    value: 'api', title: 'Use an API key', icon: 'pi-key', question: 'Who issued your key?',
    detail: 'Pay as you go with OpenRouter, Anthropic, OpenAI or Google AI.',
    services: [
      { label: 'OpenRouter', value: 'openrouter' }, { label: 'Anthropic', value: 'anthropic' },
      { label: 'OpenAI', value: 'openai' }, { label: 'Google AI', value: 'google' },
      { label: 'TypeSafe', value: 'typesafe' },
    ],
  },
  {
    value: 'local', title: 'Run a model on this PC', icon: 'pi-desktop', question: 'Which server?',
    detail: 'Use Ollama, LM Studio or another local server.',
    services: [
      { label: 'Ollama', value: 'ollama' }, { label: 'LM Studio', value: 'lm-studio' },
      { label: 'Other server', value: 'other' },
    ],
  },
];

/** Every provider a player can set up, with its name after "Set up". */
export const setupProviders = connectionPaths.flatMap(({ value, services }) => value === 'local'
  ? [{ provider: localProvider, label: 'a local model' }]
  : services.map(service => ({ provider: service.value, label: service.label })));

/** A provider's name as the player knows it. */
export function serviceName(provider: string): string {
  if (provider === localProvider) return 'Local server';
  return setupProviders.find(service => service.provider === provider)?.label
    ?? llmProviders.find(option => option.value === provider)?.label ?? provider;
}
