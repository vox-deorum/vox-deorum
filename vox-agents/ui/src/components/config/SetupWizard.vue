<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import ProgressSpinner from 'primevue/progressspinner';
import Select from 'primevue/select';
import { api } from '@/api/client';
import CredentialFields from '@/components/config/CredentialFields.vue';
import ModelPickerList from '@/components/config/ModelPickerList.vue';
import { describeLeaders } from '@/utils/session-summary';
import { useModelDiscovery } from '@/composables/useModelDiscovery';
import { isKnownNonChatModel, type DiscoveredModel, type LLMConfig, type VoxAgentsConfig } from '@/utils/types';
import { errorMessage } from '@/utils/errors';
import type { PlayStyle, PlayWay } from '@/utils/play-style';

type SetupStep = 'path' | 'credentials' | 'models' | 'custom';

interface Props {
  visible: boolean;
  apiKeys: Record<string, string>;
  config: VoxAgentsConfig | null;
  /** The kind of leaders the player wants, passed on to the Play page after saving. */
  playStyle?: PlayStyle;
  leaders?: number;
  /** The setup the player was starting, by name, and how. Play goes on with it. */
  start?: { name: string; way: PlayWay };
}

interface Emits {
  (event: 'update:visible', value: boolean): void;
  (event: 'update:config', value: VoxAgentsConfig): void;
  (event: 'update:apiKeys', value: Record<string, string>): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const router = useRouter();
const {
  selectedProvider,
  enteredCredentials,
  discoveredModels,
  selectedModelId,
  discoveryPending,
  discoveryErrorKind,
  credentialFields,
  selectedModel,
  recommendedDefaultModel,
  recommendedSmallModel,
  recommendedLargeModel,
  discoveryStatusCopy,
  findModel,
  updateCredential,
  clearDiscoveryError,
  nonEmptySelectedCredentials,
  discover,
  reset,
  invalidate
} = useModelDiscovery({ isActive: () => props.visible });

const currentStep = ref<SetupStep>('path');
const saving = ref(false);
const saveError = ref('');
const heading = ref<HTMLElement | null>(null);
const codexLogin = ref<{ verificationUrl: string; userCode: string } | null>(null);
const codexError = ref('');
const codeCopied = ref(false);
let codexPollTimer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;

const paths = [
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
const addresses: Record<string, string> = {
  ollama: 'http://127.0.0.1:11434/v1',
  'lm-studio': 'http://127.0.0.1:1234/v1',
};
const pathId = ref('');
const serviceId = ref('');
const path = computed(() => paths.find(option => option.value === pathId.value));
const service = computed(() => path.value?.services.find(option => option.value === serviceId.value));
const local = computed(() => pathId.value === 'local');
const serviceLabel = computed(() => serviceId.value === 'other' ? 'your server' : service.value?.label);
const fields = computed(() => local.value ? credentialFields.value.map(field => field.type === 'password'
  ? { ...field, label: 'API key (optional)' }
  : { ...field, label: 'Server address', helpLink: undefined, placeholder: 'http://127.0.0.1:8000/v1' }
) : credentialFields.value);

/** Name a saved alias or inline model without losing the service it belongs to. */
function modelId(entry?: LLMConfig | string): string {
  return typeof entry === 'string' ? entry : entry ? `${entry.provider}/${entry.name}` : '';
}

const currentId = computed(() => {
  const id = modelId(props.config?.llms.default);
  return id.startsWith('openai-compatible/') && !props.apiKeys.OPENAI_COMPATIBLE_URL ? '' : id;
});
const introduction = computed(() => {
  if (props.playStyle === 'diplomats') return 'Vox Populi plans your rivals’ moves. A model handles your conversations.';
  if (props.playStyle === 'llm') {
    const who = props.leaders ? describeLeaders(props.leaders) : 'LLM leaders';
    return `Your ${who} ${props.leaders === 1 ? 'needs' : 'need'} a model for strategy and diplomacy.`;
  }
  return currentId.value ? `Your current Main AI is ${currentId.value}.` : 'Choose a service or run a model on your own computer.';
});
const modelHeading = computed(() => {
  if (props.playStyle === 'diplomats') return 'Choose a model for your diplomats';
  if (props.playStyle === 'llm') return `Choose a model for your ${props.leaders === 1 ? 'leader' : 'leaders'}`;
  return 'Choose your Main AI';
});
const saveLabel = computed(() => {
  if (props.start) return props.start.way === 'new' ? 'Save and start game' : 'Save and open Civ V';
  return props.playStyle ? 'Save and continue' : 'Save changes';
});

const roles = [
  { key: 'evaluator', name: 'Judge', icon: 'pi-sitemap', detail: 'Chooses a model for each job' },
  { key: 'small', name: 'Quick', icon: 'pi-bolt', detail: 'Reports and small talk' },
  { key: 'large', name: 'Deep', icon: 'pi-lightbulb', detail: 'War, peace and major deals' },
] as const;
type Role = typeof roles[number]['key'];
type Assignments = Record<Role, string> & { enabled: boolean };
// 'keep' preserves the saved entry, including inline definitions. 'main' follows the Main AI.
const assignments = ref<Assignments>();
const draft = ref<Assignments>();
const existingJudge = computed(() => !!props.config?.llms.evaluator);
const hasJudge = computed(() => assignments.value?.enabled ?? existingJudge.value);
const automaticRouting = computed(() => {
  const setting = props.config?.triage;
  return Array.isArray(setting) ? setting.length > 0 : setting;
});
const changingServer = computed(() => local.value && props.apiKeys.OPENAI_COMPATIBLE_URL
  && props.apiKeys.OPENAI_COMPATIBLE_URL !== enteredCredentials.value.OPENAI_COMPATIBLE_URL?.trim());
const summary = computed(() => {
  if (!hasJudge.value) {
    if (existingJudge.value) return 'Saving will remove your Judge, Quick and Deep AI assignments.';
    if (Object.entries(props.config?.llms ?? {}).some(([key, model]) =>
      key !== 'default' && key !== 'embedder' && typeof model === 'string' && !key.includes('/'))) {
      return 'Your other model assignments in Settings still apply.';
    }
    if (props.playStyle === 'diplomats') return 'Vox Populi still makes strategic decisions.';
    return 'Your leaders use the Main AI for strategy and diplomacy.';
  }
  return roles.map(({ key, name }) => {
    const id = assignments.value?.[key] ?? 'keep';
    const label = id === 'keep' ? modelId(props.config?.llms[key]) : findModel(id)?.name;
    return `${name}: ${label || 'Main AI'}`;
  }).join(' · ');
});

/** Start a cancellable edit. Offer recommended helpers only for a new judge. */
function customize(): void {
  const llms = props.config?.llms;
  draft.value = assignments.value ? { ...assignments.value } : {
    enabled: existingJudge.value,
    evaluator: existingJudge.value ? 'keep' : 'main',
    small: llms?.small ? 'keep' : existingJudge.value ? 'main' : recommendedSmallModel.value?.id ?? 'main',
    large: llms?.large ? 'keep' : existingJudge.value ? 'main' : recommendedLargeModel.value?.id ?? 'main',
  };
  currentStep.value = 'custom';
}

/** Keep existing roles available even when the new service cannot list them. */
function roleOptions(key: Role) {
  const current = modelId(props.config?.llms[key]);
  return [
    { label: 'Use Main AI', value: 'main' },
    ...(current ? [{ label: `Keep ${current}`, value: 'keep' }] : []),
    ...discoveredModels.value.map(model => ({ label: model.name, value: model.id })),
  ];
}

/** Apply the draft only when Done is pressed. No configuration is written until Save. */
function finishCustom(apply: boolean): void {
  if (apply && draft.value) {
    // Without a shared judge, manually configured tiers can still serve individual agents.
    assignments.value = draft.value.enabled || existingJudge.value ? draft.value : undefined;
  }
  draft.value = undefined;
  currentStep.value = 'models';
}

/** Stop any in-flight requests and forget the temporary sign-in prompt. */
function stopWork(): void {
  generation++;
  invalidate();
  clearTimeout(codexPollTimer);
  codexLogin.value = null;
  codexError.value = '';
  codeCopied.value = false;
}

/** Start fresh, preselecting a known connection when opened from Settings. */
function resetWizard(): void {
  stopWork();
  reset(props.apiKeys);
  currentStep.value = 'path';
  assignments.value = draft.value = undefined;
  saveError.value = '';
  pathId.value = serviceId.value = '';
  if (props.playStyle) return;
  const provider = currentId.value.split('/')[0];
  const id = provider === 'openai-compatible'
    ? Object.keys(addresses).find(key => addresses[key] === props.apiKeys.OPENAI_COMPATIBLE_URL) ?? 'other'
    : provider;
  const known = paths.find(option => option.services.some(item => item.value === id));
  if (known && id) {
    pathId.value = known.value;
    serviceId.value = id;
  }
}

/** Never carry a server's key over to a different address. */
function editCredential(key: string, value: string): void {
  if (key === 'OPENAI_COMPATIBLE_URL' && value !== enteredCredentials.value[key]) {
    updateCredential('OPENAI_COMPATIBLE_API_KEY', '');
  }
  updateCredential(key, value);
}

/** Apply a local preset once, leaving the address editable when returning from the model list. */
function connect(): void {
  if (!service.value) return;
  selectedProvider.value = local.value ? 'openai-compatible' : serviceId.value;
  if (local.value) {
    const saved = props.apiKeys.OPENAI_COMPATIBLE_URL ?? '';
    const address = addresses[serviceId.value] ?? (Object.values(addresses).includes(saved) ? '' : saved);
    updateCredential('OPENAI_COMPATIBLE_URL', address);
    updateCredential('OPENAI_COMPATIBLE_API_KEY', address && address === saved ? props.apiKeys.OPENAI_COMPATIBLE_API_KEY ?? '' : '');
  }
  currentStep.value = 'credentials';
  if (selectedProvider.value === 'codex') void beginCodexLogin();
}

/** Prefer a listed current choice over the service's recommendation. */
async function discoverSelectedModels(): Promise<void> {
  if (!await discover()) return;
  stopWork();
  discoveredModels.value = discoveredModels.value.filter(model =>
    !isKnownNonChatModel(selectedProvider.value, model.name) && model.recommendedOptions?.embeddingSize === undefined);
  selectedModelId.value = findModel(currentId.value)?.id ?? recommendedDefaultModel.value?.id ?? '';
  currentStep.value = 'models';
}

/** Ask Codex to sign in and wait for its browser prompt or an existing session. */
async function beginCodexLogin(): Promise<void> {
  stopWork();
  clearDiscoveryError();
  const request = generation;
  try {
    await api.startCodexLogin();
    if (request === generation) await checkLogin(request);
  } catch (error) {
    if (request === generation) codexError.value = errorMessage(error, 'ChatGPT sign-in could not start.');
  }
}

/** Wait between completed checks so a slow response cannot overwrite a newer code. */
async function checkLogin(request: number): Promise<void> {
  try {
    const status = await api.getCodexLoginStatus();
    if (request !== generation || !props.visible) return;
    if (status.error) {
      codexLogin.value = null;
      codexError.value = status.error;
    } else if (status.state === 'ready') {
      codexLogin.value = null;
      codexError.value = '';
      await discoverSelectedModels();
    } else {
      if (codexLogin.value?.userCode !== status.login?.userCode) {
        codeCopied.value = false;
        codexError.value = '';
        codexLogin.value = status.login;
      }
      codexPollTimer = setTimeout(() => void checkLogin(request), 2000);
    }
  } catch (error) {
    if (request !== generation) return;
    codexLogin.value = null;
    codexError.value = errorMessage(error, 'ChatGPT sign-in status could not be checked.');
  }
}

/** Copy the browser sign-in code when clipboard access is available. */
async function copyCodexCode(): Promise<void> {
  const prompt = codexLogin.value;
  if (!prompt) return;
  try {
    if (!navigator.clipboard) throw new Error('Clipboard access is unavailable.');
    await navigator.clipboard.writeText(prompt.userCode);
    if (codexLogin.value === prompt) codeCopied.value = true;
  } catch {
    if (codexLogin.value !== prompt) return;
    codexError.value = 'Copy is unavailable. Select the code and copy it manually.';
  }
}

/** Back out of model selection without starting a second Codex sign-in. */
function goBack(): void {
  stopWork();
  clearDiscoveryError();
  saveError.value = '';
  assignments.value = undefined;
  currentStep.value = currentStep.value === 'models' && selectedProvider.value !== 'codex' ? 'credentials' : 'path';
}

/** Build a selected model entry while retaining an explicit configured entry when one exists. */
function selectedModelDefinition(model: DiscoveredModel): LLMConfig | string {
  const existing = props.config?.llms[model.id];
  if (typeof existing === 'string') return existing;
  if (existing) {
    const options = { ...(model.recommendedOptions ?? {}), ...(existing.options ?? {}) };
    return {
      ...existing,
      ...(Object.keys(options).length > 0 ? { options } : {})
    };
  }

  return {
    provider: selectedProvider.value,
    name: model.name,
    ...(model.recommendedOptions && Object.keys(model.recommendedOptions).length > 0
      ? { options: model.recommendedOptions }
      : {})
  };
}

/** Build the saved model entries: the Main AI, the judge, and the tier aliases a judge routes to. */
function buildSetupLlms(config: VoxAgentsConfig, mainId: string): VoxAgentsConfig['llms'] {
  const llms = { ...config.llms };
  /** Add a discovered model's definition; configured aliases are already present. */
  const addModel = (id: string): void => {
    const model = findModel(id);
    if (model) llms[id] = selectedModelDefinition(model);
  };

  // An inline default may have its own options even if the same model is also in the registry.
  if (typeof llms.default !== 'object' || modelId(llms.default) !== mainId) {
    addModel(mainId);
    llms.default = mainId;
  }
  if (assignments.value) {
    for (const { key } of roles) {
      const id = assignments.value.enabled ? assignments.value[key] : 'main';
      if (id === 'keep') continue;
      if (id !== 'main') {
        addModel(id);
        llms[key] = id;
      } else if (key === 'evaluator' && assignments.value.enabled) {
        llms.evaluator = llms.default;
      } else {
        delete llms[key];
      }
    }
  }
  return llms;
}

/** Save the selected models while retaining all existing configuration and model entries. */
async function saveSetup(): Promise<void> {
  const model = selectedModel.value;
  if (!props.config || !model || saving.value) return;
  const request = generation;
  saving.value = true;
  saveError.value = '';
  const updatedConfig: VoxAgentsConfig = {
    ...props.config,
    llms: buildSetupLlms(props.config, model.id)
  };
  const savedKeys = Object.fromEntries(
    Object.entries({ ...props.apiKeys, ...nonEmptySelectedCredentials() })
      .filter(([, value]) => value !== '')
  );
  if (local.value && !enteredCredentials.value.OPENAI_COMPATIBLE_API_KEY?.trim()) {
    savedKeys.OPENAI_COMPATIBLE_API_KEY = '';
  }
  try {
    const update = Object.keys(savedKeys).length > 0
      ? { config: updatedConfig, apiKeys: savedKeys }
      : { config: updatedConfig };
    await api.updateCurrentConfig(update);
    if (request !== generation || !props.visible) return;
    emit('update:config', updatedConfig);
    emit('update:apiKeys', { ...props.apiKeys, ...savedKeys });
    emit('update:visible', false);
    if (!props.playStyle && !props.start) return;
    await router.push({
      path: '/session',
      query: { setup: props.playStyle ?? 'llm', ...(props.start && { start: props.start.name, way: props.start.way }) },
    });
  } catch (error) {
    saveError.value = errorMessage(error, 'Setup could not be saved.');
  } finally {
    saving.value = false;
  }
}

watch(() => props.visible, visible => {
  if (visible) resetWizard();
  else stopWork();
}, { immediate: true });

watch(() => props.apiKeys, keys => {
  if (props.visible && currentStep.value === 'path') enteredCredentials.value = { ...keys };
});

watch(currentStep, async () => {
  await nextTick();
  heading.value?.focus();
});

onUnmounted(stopWork);
</script>

<template>
  <Dialog
    :visible="visible" modal class="setup-wizard-dialog llm-setup-dialog" aria-labelledby="setup-wizard-title"
    :closable="!saving" :closeOnEscape="!saving" @update:visible="emit('update:visible', false)"
  >
    <section class="setup-wizard-step" :inert="saving">
      <template v-if="currentStep === 'path'">
        <div class="setup-wizard-heading">
          <h2 id="setup-wizard-title" ref="heading" tabindex="-1" autofocus>How will you connect?</h2>
          <p>{{ introduction }}</p>
        </div>
        <div class="setup-wizard-choices" role="radiogroup" aria-label="Connection">
          <label v-for="option in paths" :key="option.value" class="setup-wizard-choice">
            <input v-model="pathId" name="setup-door" type="radio" :value="option.value" @change="serviceId = ''" />
            <span><strong>{{ option.title }}</strong><small>{{ option.detail }}</small></span>
            <span class="launch-needs"><i class="pi" :class="option.icon" aria-hidden="true" /></span>
          </label>
        </div>
        <div v-if="path" role="radiogroup" :aria-label="path.question">
          <strong>{{ path.question }}</strong>
          <div class="setup-services">
            <label v-for="item in path.services" :key="item.value" class="setup-wizard-choice">
              <input v-model="serviceId" name="setup-service" type="radio" :value="item.value" />
              <span>{{ item.label }}</span>
            </label>
          </div>
        </div>
      </template>

      <template v-else-if="currentStep === 'credentials'">
        <template v-if="selectedProvider === 'codex'">
          <div class="setup-wizard-heading">
            <h2 id="setup-wizard-title" ref="heading" tabindex="-1">Sign in with ChatGPT</h2>
            <p>Use your subscription to connect Vox Deorum through Codex.</p>
          </div>
          <div aria-live="polite">
            <template v-if="codexLogin">
              <ul class="launch-features">
                <li>
                  <i class="pi pi-key" aria-hidden="true" />
                  <div><h3>Enter this code on the sign-in page</h3><p>Open the page in your browser and approve the connection.</p></div>
                </li>
              </ul>
              <div class="setup-code-row">
                <strong class="setup-wizard-code">{{ codexLogin.userCode }}</strong>
                <Button :label="codeCopied ? 'Copied' : 'Copy code'" icon="pi pi-copy" severity="secondary" @click="copyCodexCode" />
              </div>
              <p class="setup-hint"><i class="pi pi-lock" /> Sign-in goes directly through Codex. Vox Deorum doesn’t save this one-time code.</p>
            </template>
            <div v-else-if="!codexError && !discoveryErrorKind" class="loading-container">
              <ProgressSpinner class="setup-wizard-spinner" />
              <p>{{ discoveryPending ? 'Finding models…' : 'Preparing ChatGPT sign-in…' }}</p>
            </div>
            <p v-if="codexError" class="setup-wizard-error" role="alert">{{ codexError }}</p>
          </div>
        </template>
        <template v-else-if="selectedProvider === 'claude-code'">
          <div class="setup-wizard-heading">
            <h2 id="setup-wizard-title" ref="heading" tabindex="-1">Connect Claude Code</h2>
            <p>Vox Deorum uses your Claude Code sign-in on this PC.</p>
          </div>
          <ul class="launch-features">
            <li>
              <i class="pi pi-desktop" aria-hidden="true" />
              <div><h3>Already signed in?</h3><p>Choose Find models to see which models your plan includes.</p></div>
            </li>
            <li>
              <i class="pi pi-sign-in" aria-hidden="true" />
              <div>
                <h3>First time using Claude Code?</h3>
                <p><a href="https://docs.anthropic.com/en/docs/claude-code/getting-started" target="_blank" rel="noopener noreferrer">Install Claude Code</a>, sign in with your Claude account, then return here.</p>
              </div>
            </li>
          </ul>
          <p class="setup-hint"><i class="pi pi-lock" /> Claude Code handles sign-in. Vox Deorum doesn’t receive or save your password.</p>
        </template>
        <template v-else>
          <div class="setup-wizard-heading">
            <h2 id="setup-wizard-title" ref="heading" tabindex="-1">Connect to {{ serviceLabel }}</h2>
            <p v-if="local">Start your server, load a model and check its OpenAI-compatible address below.</p>
            <p v-else-if="pathId === 'subscription'">Use the API key included with your subscription.</p>
            <p v-else>Your provider bills API usage separately from chat subscriptions.</p>
          </div>
          <ul v-if="!local" class="launch-features">
            <li>
              <i class="pi pi-key" aria-hidden="true" />
              <div><h3>Get your key</h3><p>Open your {{ serviceLabel }} account and copy a key from the API keys page.</p></div>
            </li>
          </ul>
          <CredentialFields :fields="fields" :values="enteredCredentials" id-prefix="setup" usageExplained @update="editCredential" />
          <p class="setup-hint">
            <i class="pi pi-lock" />
            Vox Deorum sends {{ local ? 'any key you enter to this server' : `your key to ${serviceLabel}` }} to find and use models.
            It stores the key on this PC when you save.
          </p>
        </template>
        <div v-if="discoveryErrorKind" class="setup-wizard-error-panel" role="alert">
          <strong>We could not check that connection.</strong>
          <p>{{ discoveryStatusCopy }}</p>
        </div>
      </template>

      <template v-else-if="currentStep === 'models'">
        <div class="setup-wizard-heading">
          <h2 id="setup-wizard-title" ref="heading" tabindex="-1">{{ modelHeading }}</h2>
          <p class="setup-connected"><i class="pi pi-check-circle" /> Connected to {{ serviceLabel }}</p>
        </div>
        <ModelPickerList
          v-model="selectedModelId" :models="discoveredModels" :recommendedId="recommendedDefaultModel?.id"
          :currentId="currentId" compact
        />
        <div class="setup-model-review">
          <div>
            <strong>Main AI<template v-if="selectedModel">: {{ selectedModel.name }}</template></strong>
            <p>{{ summary }}</p>
          </div>
          <Button label="Customize models" severity="secondary" icon="pi pi-sliders-h" :disabled="saving" @click="customize" />
        </div>
        <p v-if="changingServer" class="setup-hint"><i class="pi pi-info-circle" /> Saving changes the address and key for all models that use your local server, including embeddings.</p>
        <div v-if="saveError" class="setup-wizard-error-panel" role="alert">
          <strong>Could not finish setup.</strong><p>{{ saveError }}</p>
        </div>
      </template>

      <template v-else-if="draft">
        <div class="setup-wizard-heading">
          <h2 id="setup-wizard-title" ref="heading" tabindex="-1">Customize models</h2>
          <p>A Judge AI can choose which model takes each job. Each decision adds a request and may cost more.</p>
        </div>
        <label class="flex align-items-center gap-2 cursor-pointer">
          <input v-model="draft.enabled" type="checkbox" name="use-judge" />
          <strong>Assign a Judge AI</strong><small>Experimental</small>
        </label>
        <template v-if="draft.enabled">
          <div v-for="role in roles" :key="role.key" class="setup-model-role">
            <label :for="role.key">
              <i class="pi" :class="role.icon" />
              <span><strong>{{ role.name }} AI</strong><small>{{ role.detail }}</small></span>
            </label>
            <Select
              v-model="draft[role.key]" :inputId="role.key" :options="roleOptions(role.key)"
              optionLabel="label" optionValue="value" :filter="discoveredModels.length > 4"
              :virtualScrollerOptions="discoveredModels.length > 98 ? { itemSize: 40 } : undefined"
            />
          </div>
        </template>
        <ul v-else class="launch-features">
          <li>
            <i class="pi pi-star" aria-hidden="true" />
            <div><h3>One model for everything</h3><p>You can add other models later in Settings.</p></div>
          </li>
        </ul>
        <p v-if="draft.enabled && !automaticRouting" class="setup-hint"><i class="pi pi-info-circle" /> Automatic routing is off by default. Enable it separately in your game configuration.</p>
        <p v-else class="setup-hint"><i class="pi pi-star" /> Main AI: {{ selectedModel?.name ?? 'Choose on the model screen' }}</p>
      </template>
    </section>

    <template #footer>
      <div class="setup-wizard-footer">
        <template v-if="currentStep === 'path'">
          <Button v-if="playStyle" label="Change play style" icon="pi pi-arrow-left" severity="secondary" text @click="router.push({ path: '/session', query: { setup: playStyle } })" />
          <Button v-else label="Cancel" severity="secondary" text @click="emit('update:visible', false)" />
          <Button label="Continue" icon="pi pi-arrow-right" iconPos="right" :disabled="!service" @click="connect" />
        </template>
        <template v-else-if="currentStep === 'custom'">
          <Button label="Cancel" severity="secondary" text @click="finishCustom(false)" />
          <Button label="Done" icon="pi pi-check" @click="finishCustom(true)" />
        </template>
        <template v-else>
          <Button label="Back" icon="pi pi-arrow-left" severity="secondary" text :disabled="saving" @click="goBack" />
          <Button
            v-if="currentStep === 'models'" :label="saveLabel" :icon="start?.way === 'new' ? 'pi pi-play' : 'pi pi-check'"
            :loading="saving" :disabled="saving || !selectedModel || !config" @click="saveSetup"
          />
          <Button
            v-else-if="selectedProvider !== 'codex' || discoveryErrorKind"
            :label="discoveryErrorKind ? 'Try again' : 'Find models'" icon="pi pi-arrow-right" iconPos="right"
            :loading="discoveryPending" :disabled="discoveryPending" @click="discoverSelectedModels"
          />
          <a v-else-if="codexLogin" :href="codexLogin.verificationUrl" target="_blank" rel="noopener noreferrer" class="p-button">
            Open sign-in page <i class="pi pi-external-link" />
          </a>
          <Button v-else-if="codexError" label="Retry" icon="pi pi-refresh" @click="beginCodexLogin" />
        </template>
      </div>
    </template>
  </Dialog>
</template>
