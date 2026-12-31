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
import { useModelDiscovery } from '@/composables/useModelDiscovery';
import { fitsRole, modelGroups, type ModelRole } from '@/presentation/model-options';
import { modelCatalog, type ServiceSetup } from '@/stores/model-catalog';
import { modelDefinition } from '@/utils/config-utils';
import { connectionPaths, localProvider } from '@/utils/connection-services';
import { describeLeaders } from '@/utils/session-summary';
import {
  isEvaluationOnlyProvider, type ClaudeCodeStatusResponse, type CodexStatusResponse, type DiscoveredModel,
  type LLMConfig, type VoxAgentsConfig,
} from '@/utils/types';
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
  /** The one provider to set up for a model list. The wizard then saves only its credentials and the chosen model. */
  service?: string;
  /** What that list needs the model for. */
  modelRole?: ModelRole;
}

interface Emits {
  /** The provider in `service` works, and the model for the list is saved. */
  (event: 'connected', result: ServiceSetup): void;
  (event: 'update:visible', value: boolean): void;
  (event: 'update:config', value: VoxAgentsConfig): void;
  (event: 'update:apiKeys', value: Record<string, string>): void;
}

const props = withDefaults(defineProps<Props>(), { modelRole: 'chat' });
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
/** What the running sign-in waits for, or null when none runs. */
const signInPhase = ref<'preparing' | 'signing-in' | null>(null);
const signInError = ref('');
const codexLogin = ref<CodexStatusResponse['login']>(null);
const codeCopied = ref(false);
let signInTimer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;

const addresses: Record<string, string> = {
  ollama: 'http://127.0.0.1:11434/v1',
  'lm-studio': 'http://127.0.0.1:1234/v1',
};
const pathId = ref('');
const serviceId = ref('');
const path = computed(() => connectionPaths.find(option => option.value === pathId.value));
/** The services to choose from. One that only evaluates cannot be the Main AI. */
const services = computed(() => path.value?.services.filter(option => !isEvaluationOnlyProvider(option.value)) ?? []);
const selectedService = computed(() => path.value?.services.find(option => option.value === serviceId.value));
const local = computed(() => pathId.value === 'local');
const serviceLabel = computed(() => serviceId.value === 'other' ? 'your server' : selectedService.value?.label);
const fields = computed(() => local.value ? credentialFields.value.map(field => field.type === 'password'
  ? { ...field, label: 'API key (optional)' }
  : { ...field, label: 'Server address', helpLink: undefined, placeholder: 'http://127.0.0.1:8000/v1' }
) : credentialFields.value);

const isCodex = computed(() => selectedProvider.value === 'codex');
/** Whether the player signs in through a program that the server downloads, instead of entering a key. */
const usesSignIn = computed(() => isCodex.value || selectedProvider.value === 'claude-code');
/** What a running sign-in or model lookup is doing, or empty when neither runs. */
const signInProgress = computed(() => {
  if (discoveryPending.value) return 'Finding models…';
  if (signInPhase.value === 'preparing') {
    return `Getting ${isCodex.value ? 'Codex' : 'Claude Code'} ready. The first time, this downloads several hundred MB and can take a few minutes.`;
  }
  if (signInPhase.value === 'signing-in') return isCodex.value ? 'Preparing ChatGPT sign-in…' : 'Approve the sign-in in your browser.';
  return '';
});

/** Name a saved alias or inline model without losing the service it belongs to. */
function modelId(entry?: LLMConfig | string): string {
  return typeof entry === 'string' ? entry : entry ? `${entry.provider}/${entry.name}` : '';
}

const currentId = computed(() => {
  if (props.service) return '';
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
  if (props.service) return { chat: 'Choose a model', judge: 'Choose a judge', embedding: 'Choose an embedding model' }[props.modelRole];
  if (props.playStyle === 'diplomats') return 'Choose a model for your diplomats';
  if (props.playStyle === 'llm') return `Choose a model for your ${props.leaders === 1 ? 'leader' : 'leaders'}`;
  return 'Choose your Main AI';
});
const saveLabel = computed(() => {
  if (props.service) return 'Use this model';
  if (props.start) return props.start.way === 'new' ? 'Save and start game' : 'Save and open Civ V';
  return props.playStyle ? 'Save and continue' : 'Save changes';
});

/** Whether Back would leave the connection the wizard was opened for. */
const atStart = computed(() => !!props.service && !local.value && (currentStep.value === 'credentials' || isCodex.value));

const roles = [
  { key: 'evaluator', name: 'Judge', icon: 'pi-sitemap', detail: 'Chooses a model for each job' },
  { key: 'small', name: 'Quick', icon: 'pi-bolt', detail: 'Reports and small talk' },
  { key: 'large', name: 'Deep', icon: 'pi-lightbulb', detail: 'War, peace and major deals' },
] as const;
type Role = typeof roles[number]['key'];
type Assignments = Record<Role, string> & { enabled: boolean };
/** The choice to follow the Main AI. Its value cannot be the name of a saved model. */
const useMain = 'choice:main';
/** The choice to preserve the saved entry, including inline definitions. */
const keepSaved = 'choice:keep';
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
    const id = assignments.value?.[key] ?? keepSaved;
    const label = id === keepSaved ? modelId(props.config?.llms[key]) : listedModel(id)?.name;
    return `${name}: ${label || 'Main AI'}`;
  }).join(' · ');
});

/** Start a cancellable edit. Offer recommended helpers only for a new judge. */
function customize(): void {
  const llms = props.config?.llms;
  draft.value = assignments.value ? { ...assignments.value } : {
    enabled: existingJudge.value,
    evaluator: existingJudge.value ? keepSaved : useMain,
    small: llms?.small ? keepSaved : existingJudge.value ? useMain : recommendedSmallModel.value?.id ?? useMain,
    large: llms?.large ? keepSaved : existingJudge.value ? useMain : recommendedLargeModel.value?.id ?? useMain,
  };
  currentStep.value = 'custom';
}

/** Find a model of the new service, or of one that was connected before. */
function listedModel(id: string): DiscoveredModel | undefined {
  return findModel(id) ?? modelCatalog.models.find(model => model.id === id);
}

/** The models for a role: the new service's, those of every other connected one, and the saved ones. */
function roleOptions(key: Role) {
  const current = modelId(props.config?.llms[key]);
  const found = new Set(discoveredModels.value.map(model => model.id));
  // What this service listed before may come from another account or server.
  const others = modelCatalog.models.filter(model => !found.has(model.id) && (model.saved || model.provider !== selectedProvider.value));
  return modelGroups(
    { ...modelCatalog, models: [...discoveredModels.value, ...others] },
    key === 'evaluator' ? 'judge' : 'chat',
    {
      first: { label: 'General', items: [
        { label: 'Use Main AI', value: useMain },
        ...(current ? [{ label: `Keep ${current}`, value: keepSaved }] : []),
      ] },
      modelsOnly: true,
    },
  );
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

/** Stop following any request or sign-in and forget its progress. The server finishes a download on its own. */
function stopWork(): void {
  generation++;
  invalidate();
  clearTimeout(signInTimer);
  signInPhase.value = null;
  signInError.value = '';
  codexLogin.value = null;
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
  if (props.service) {
    openService(props.service);
    return;
  }
  if (props.playStyle) return;
  const provider = currentId.value.split('/')[0];
  const id = provider === 'openai-compatible'
    ? Object.keys(addresses).find(key => addresses[key] === props.apiKeys.OPENAI_COMPATIBLE_URL) ?? 'other'
    : provider;
  const known = connectionPaths.find(option => option.services.some(item => item.value === id));
  if (known && id) {
    pathId.value = known.value;
    serviceId.value = id;
  }
}

/** Go straight to one provider's connection. A local one starts with the choice of its server. */
function openService(provider: string): void {
  if (provider === localProvider) {
    pathId.value = 'local';
    return;
  }
  pathId.value = connectionPaths.find(option => option.services.some(item => item.value === provider))?.value ?? '';
  serviceId.value = provider;
  connect();
}

/** Never carry a server's key over to a different address. */
function editCredential(key: string, value: string): void {
  if (key === 'OPENAI_COMPATIBLE_URL' && value !== enteredCredentials.value[key]) {
    updateCredential('OPENAI_COMPATIBLE_API_KEY', '');
  }
  updateCredential(key, value);
}

/**
 * Open the chosen service's connection. Codex signs in at once, but Claude Code waits for the player's Connect.
 * A local preset is applied once, leaving the address editable when returning from the model list.
 */
function connect(): void {
  if (!selectedService.value) return;
  selectedProvider.value = local.value ? localProvider : serviceId.value;
  if (local.value) {
    const saved = props.apiKeys.OPENAI_COMPATIBLE_URL ?? '';
    const address = addresses[serviceId.value] ?? (Object.values(addresses).includes(saved) ? '' : saved);
    updateCredential('OPENAI_COMPATIBLE_URL', address);
    updateCredential('OPENAI_COMPATIBLE_API_KEY', address && address === saved ? props.apiKeys.OPENAI_COMPATIBLE_API_KEY ?? '' : '');
  }
  currentStep.value = 'credentials';
  if (isCodex.value) void beginSignIn();
}

/** Prefer a listed current choice over the service's recommendation. */
async function discoverSelectedModels(): Promise<void> {
  if (!await discover()) return;
  stopWork();
  discoveredModels.value = discoveredModels.value.filter(model => fitsRole(model, props.modelRole));
  const only = props.service && discoveredModels.value.length === 1 ? discoveredModels.value[0] : undefined;
  selectedModelId.value = (findModel(currentId.value) ?? recommendedDefaultModel.value ?? only)?.id ?? '';
  currentStep.value = 'models';
}

/**
 * Start the service's sign-in, or join the one the server already runs, and follow it to the model list.
 * A failed model lookup is retried from here too, because an expired sign-in may be the reason.
 */
async function beginSignIn(): Promise<void> {
  stopWork();
  clearDiscoveryError();
  signInPhase.value = 'preparing';
  // The pressed button disappears while the sign-in runs.
  heading.value?.focus();
  const request = generation;
  try {
    await (isCodex.value ? api.startCodexLogin() : api.startClaudeCodeLogin());
    if (request === generation) await checkSignIn(request);
  } catch (error) {
    if (request === generation) failSignIn(errorMessage(error, `${serviceLabel.value} sign-in could not start.`));
  }
}

/** End the sign-in with a reason, which offers Retry. */
function failSignIn(reason: string): void {
  signInPhase.value = null;
  codexLogin.value = null;
  signInError.value = reason;
}

/** Read where the sign-in stands, in the same terms for both services. */
async function readSignIn(): Promise<ClaudeCodeStatusResponse & Pick<CodexStatusResponse, 'login'>> {
  if (!isCodex.value) return { ...await api.getClaudeCodeLoginStatus(), login: null };
  const { state, phase, login, error } = await api.getCodexLoginStatus();
  return { state: state === 'starting' ? phase ?? 'preparing' : state, login, error };
}

/**
 * Check the sign-in until it is ready or fails. The next check waits for this one, so that a slow response cannot
 * overwrite a newer code. A program that just ended reports "stopped" shortly before its error, so only a second
 * "stopped" in a row counts as interrupted.
 */
async function checkSignIn(request: number, wasStopped = false): Promise<void> {
  try {
    const { state, login, error } = await readSignIn();
    if (request !== generation || !props.visible) return;
    if (error) return failSignIn(error);
    if (state === 'ready') {
      signInPhase.value = null;
      codexLogin.value = null;
      signInError.value = '';
      await discoverSelectedModels();
      return;
    }
    if (state === 'stopped') {
      if (wasStopped) return failSignIn('The setup was interrupted. Retry to continue.');
    } else {
      signInPhase.value = state;
      if (codexLogin.value?.userCode !== login?.userCode) {
        codeCopied.value = false;
        signInError.value = '';
        codexLogin.value = login;
      }
    }
    signInTimer = setTimeout(() => void checkSignIn(request, state === 'stopped'), 2000);
  } catch (error) {
    if (request === generation) failSignIn(errorMessage(error, `${serviceLabel.value} sign-in status could not be checked.`));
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
    signInError.value = 'Copy is unavailable. Select the code and copy it manually.';
  }
}

/** Back out of model selection without starting a second Codex sign-in. */
function goBack(): void {
  stopWork();
  clearDiscoveryError();
  saveError.value = '';
  assignments.value = undefined;
  currentStep.value = currentStep.value === 'models' && !isCodex.value ? 'credentials' : 'path';
}

/** Build a selected model entry while retaining an explicit configured entry when one exists. */
function selectedModelDefinition(model: DiscoveredModel, llms: VoxAgentsConfig['llms']): LLMConfig | string {
  const existing = llms[model.id];
  if (typeof existing === 'string') return existing;
  if (existing) {
    const options = { ...(model.recommendedOptions ?? {}), ...(existing.options ?? {}) };
    return {
      ...existing,
      ...(Object.keys(options).length > 0 ? { options } : {})
    };
  }

  return modelDefinition(model);
}

/** Build the saved model entries: the Main AI, the judge, and the tier aliases a judge routes to. */
function buildSetupLlms(config: VoxAgentsConfig, mainId: string): VoxAgentsConfig['llms'] {
  const llms = { ...config.llms };
  /** Add a discovered model's definition; configured aliases are already present. */
  const addModel = (id: string): void => {
    const model = listedModel(id);
    if (model) llms[id] = selectedModelDefinition(model, config.llms);
  };

  // An inline default may have its own options even if the same model is also in the registry.
  if (typeof llms.default !== 'object' || modelId(llms.default) !== mainId) {
    addModel(mainId);
    llms.default = mainId;
  }
  if (assignments.value) {
    for (const { key } of roles) {
      const id = assignments.value.enabled ? assignments.value[key] : useMain;
      if (id === keepSaved) continue;
      if (id !== useMain) {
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

/** The credentials of the service to save. An empty server key replaces the one of another server. */
function serviceKeys(): Record<string, string> {
  return { ...(local.value ? { OPENAI_COMPATIBLE_API_KEY: '' } : {}), ...nonEmptySelectedCredentials() };
}

/** Add one model and its credentials to the settings as they are saved now, which the page behind may be editing. */
async function saveModel(model: DiscoveredModel): Promise<void> {
  const request = generation;
  saving.value = true;
  saveError.value = '';
  const apiKeys = serviceKeys();
  try {
    const { config } = await api.getCurrentConfig();
    const llms = { ...config.llms, [model.id]: selectedModelDefinition(model, config.llms) };
    await api.updateCurrentConfig({ config: { ...config, llms }, ...(Object.keys(apiKeys).length > 0 ? { apiKeys } : {}) });
    if (request === generation && props.visible) emit('connected', { model, apiKeys });
  } catch (error) {
    saveError.value = errorMessage(error, 'The model could not be saved.');
  } finally {
    saving.value = false;
  }
}

/** Save the selected models while retaining all existing configuration and model entries. */
async function saveSetup(): Promise<void> {
  const model = selectedModel.value;
  if (!model || saving.value) return;
  if (props.service) return saveModel(model);
  if (!props.config) return;
  const request = generation;
  saving.value = true;
  saveError.value = '';
  const updatedConfig: VoxAgentsConfig = {
    ...props.config,
    llms: buildSetupLlms(props.config, model.id)
  };
  const savedKeys = {
    ...Object.fromEntries(Object.entries(props.apiKeys).filter(([, value]) => value !== '')),
    ...serviceKeys(),
  };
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
          <h2 id="setup-wizard-title" ref="heading" tabindex="-1" autofocus>{{ service ? 'Set up a local model' : 'How will you connect?' }}</h2>
          <p>{{ service ? path?.detail : introduction }}</p>
        </div>
        <div v-if="!service" class="setup-wizard-choices" role="radiogroup" aria-label="Connection">
          <label v-for="option in connectionPaths" :key="option.value" class="setup-wizard-choice">
            <input v-model="pathId" name="setup-door" type="radio" :value="option.value" @change="serviceId = ''" />
            <span><strong>{{ option.title }}</strong><small>{{ option.detail }}</small></span>
            <span class="launch-needs"><i class="pi" :class="option.icon" aria-hidden="true" /></span>
          </label>
        </div>
        <div v-if="path" role="radiogroup" :aria-label="path.question">
          <strong>{{ path.question }}</strong>
          <div class="setup-services">
            <label v-for="item in services" :key="item.value" class="setup-wizard-choice">
              <input v-model="serviceId" name="setup-service" type="radio" :value="item.value" />
              <span>{{ item.label }}</span>
            </label>
          </div>
        </div>
      </template>

      <template v-else-if="currentStep === 'credentials'">
        <template v-if="usesSignIn">
          <div class="setup-wizard-heading">
            <h2 id="setup-wizard-title" ref="heading" tabindex="-1" autofocus>{{ isCodex ? 'Sign in with ChatGPT' : 'Connect Claude Code' }}</h2>
            <p>Use your subscription to connect Vox Deorum through {{ isCodex ? 'Codex' : 'Claude Code' }}.</p>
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
            <div v-else-if="signInProgress" class="loading-container text-center">
              <ProgressSpinner class="setup-wizard-spinner" />
              <p>{{ signInProgress }}</p>
              <p v-if="!isCodex && signInPhase === 'signing-in'">This page continues on its own.</p>
            </div>
            <ul v-else-if="!isCodex && !signInError && !discoveryErrorKind" class="launch-features">
              <li>
                <i class="pi pi-download" aria-hidden="true" />
                <div>
                  <h3>Vox Deorum sets up Claude Code for you</h3>
                  <p>The first time, this downloads several hundred MB. If you need to sign in, your browser opens.</p>
                </div>
              </li>
            </ul>
            <p v-if="signInError" class="setup-wizard-error" role="alert">{{ signInError }}</p>
          </div>
          <p v-if="!isCodex" class="setup-hint"><i class="pi pi-lock" /> Claude Code handles sign-in. Vox Deorum doesn’t receive or save your password.</p>
        </template>
        <template v-else>
          <div class="setup-wizard-heading">
            <h2 id="setup-wizard-title" ref="heading" tabindex="-1" autofocus>Connect to {{ serviceLabel }}</h2>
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
          <CredentialFields :fields="fields" :values="enteredCredentials" id-prefix="setup" @update="editCredential" />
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
          :currentId="currentId"
        />
        <div v-if="!service" class="setup-model-review">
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
              optionLabel="label" optionValue="value" optionGroupLabel="label" optionGroupChildren="items"
              filter autoFilterFocus resetFilterOnHide filterPlaceholder="Search models"
              :virtualScrollerOptions="discoveredModels.length + modelCatalog.models.length > 90 ? { itemSize: 40 } : undefined"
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
          <Button label="Continue" icon="pi pi-arrow-right" iconPos="right" :disabled="!selectedService" @click="connect" />
        </template>
        <template v-else-if="currentStep === 'custom'">
          <Button label="Cancel" severity="secondary" text @click="finishCustom(false)" />
          <Button label="Done" icon="pi pi-check" @click="finishCustom(true)" />
        </template>
        <template v-else>
          <Button v-if="atStart" label="Cancel" severity="secondary" text :disabled="saving" @click="emit('update:visible', false)" />
          <Button v-else label="Back" icon="pi pi-arrow-left" severity="secondary" text :disabled="saving" @click="goBack" />
          <Button
            v-if="currentStep === 'models'" :label="saveLabel" :icon="start?.way === 'new' ? 'pi pi-play' : 'pi pi-check'"
            :loading="saving" :disabled="saving || !selectedModel || (!service && !config)" @click="saveSetup"
          />
          <Button
            v-else-if="!usesSignIn"
            :label="discoveryErrorKind ? 'Try again' : 'Find models'" icon="pi pi-arrow-right" iconPos="right"
            :loading="discoveryPending" :disabled="discoveryPending" @click="discoverSelectedModels"
          />
          <a v-else-if="codexLogin" :href="codexLogin.verificationUrl" target="_blank" rel="noopener noreferrer" class="p-button">
            Open sign-in page <i class="pi pi-external-link" />
          </a>
          <Button v-else-if="discoveryErrorKind" label="Try again" icon="pi pi-refresh" @click="beginSignIn" />
          <Button v-else-if="signInError" label="Retry" icon="pi pi-refresh" @click="beginSignIn" />
          <Button v-else-if="!isCodex && !signInProgress" label="Connect" icon="pi pi-arrow-right" iconPos="right" @click="beginSignIn" />
        </template>
      </div>
    </template>
  </Dialog>
</template>
