<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Button from 'primevue/button';
import Message from 'primevue/message';
import ProgressSpinner from 'primevue/progressspinner';
import { useConfirm } from 'primevue/useconfirm';
import { api } from '../api/client';
import { loadAgentCatalogue } from '../stores/agents';
import { reloadModelCatalog, watchModelCatalog } from '../stores/model-catalog';
import { isPlayStyle, type PlayStyle, type PlayWay } from '@/utils/play-style';
import { errorMessage } from '../utils/errors';
import { logger } from '@/utils/logger';
import type { AgentMapping, LLMConfig, VoxAgentsConfig, AgentInfo, DiscoveredModel, ListedModel, ModelSize } from '../utils/types';
import { apiKeyFields } from '../utils/types';
import AgentModelMappings from '../components/config/AgentModelMappings.vue';
import ApiKeysSection from '../components/config/ApiKeysSection.vue';
import ModelDefinitions from '../components/config/ModelDefinitions.vue';
import PathSettingsSection from '../components/config/PathSettingsSection.vue';
import GameSettingsSection from '../components/config/GameSettingsSection.vue';
import ModelOptionsDialog from '../components/config/ModelOptionsDialog.vue';
import SetupWizard from '../components/config/SetupWizard.vue';
import {
  parseLLMConfig,
  buildLLMConfig,
  getAgentsUsingModel,
  validateMappings
} from '../utils/config-utils';

// State
const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);
const success = ref(false);
const apiKeys = ref<Record<string, string>>({});
/** The credentials as last saved, to tell one the player cleared from one that was never set. */
let storedKeys: Record<string, string> = {};
const config = ref<VoxAgentsConfig | null>(null);
const setupWizardVisible = ref(false);
const route = useRoute();
const router = useRouter();
// Keep the launch request for this opening only. Reopening from Settings must never start a game.
const launch = ref<{ playStyle?: PlayStyle; leaders?: number; start?: { name: string; way: PlayWay } }>({});

// LLM Configuration State
const agentMappings = ref<AgentMapping[]>([]);
const modelDefinitions = ref<LLMConfig[]>([]);
const embedderModel = ref<string | null>(null);

// config.llms aliases that own a dedicated row instead of a free-form mapping row.
const tierAliases: ModelSize[] = ['default', 'small', 'large'];

/** Tier aliases and the shared evaluator are edited through their own controls. */
function isDedicatedAgent(agent: string): boolean {
  return agent === 'evaluator' || (tierAliases as string[]).includes(agent);
}

/** Keep the shared evaluator in configuration while giving it a dedicated control. */
const evaluatorModel = computed({
  get: () => agentMappings.value.find(mapping => mapping.agent === 'evaluator')?.model ?? null,
  set: (model: string | null) => {
    agentMappings.value = agentMappings.value.filter(mapping => mapping.agent !== 'evaluator');
    if (model) agentMappings.value.push({ agent: 'evaluator', model });
  }
});

/** Read the three tier rows from the mapping list so they stay a single source of truth. */
const tierModels = computed(() => Object.fromEntries(tierAliases.map(tier =>
  [tier, agentMappings.value.find(mapping => mapping.agent === tier)?.model ?? null]
)) as Record<ModelSize, string | null>);

/** Replace or clear the model assigned to one tier alias. */
function setTierModel(tier: ModelSize, model: string | null): void {
  agentMappings.value = agentMappings.value.filter(mapping => mapping.agent !== tier);
  if (model) agentMappings.value.push({ agent: tier, model });
}

/** Show ordinary mappings separately without dropping the dedicated evaluator and tier rows on edits. */
const visibleMappings = computed({
  get: () => agentMappings.value.filter(mapping => !isDedicatedAgent(mapping.agent)),
  set: (mappings: AgentMapping[]) => {
    const dedicated = agentMappings.value.filter(mapping => isDedicatedAgent(mapping.agent));
    agentMappings.value = [...mappings, ...dedicated];
  }
});

// Agent registry state
const agents = ref<AgentInfo[]>([]);

// Initialize confirmation service
const confirm = useConfirm();

// Model options dialog state
const modelOptionsVisible = ref(false);
const editingModel = ref<LLMConfig | null>(null);

/** Rebuild the editable LLM form state from one complete LLM configuration. */
function rehydrateLlmForm(llms: VoxAgentsConfig['llms']): void {
  const { mappings, definitions, embedder } = parseLLMConfig(llms);
  agentMappings.value = mappings;
  embedderModel.value = embedder;
  modelDefinitions.value = definitions.map(definition => ({
    ...definition,
    options: definition.options || {}
  }));
}

/** Retain non-LLM configuration separately from the editable LLM form state. */
function storeNonLlmConfig(updatedConfig: VoxAgentsConfig): void {
  config.value = { ...updatedConfig, llms: {} };
}

/** Build a complete configuration from the current non-LLM and editable LLM state. */
function buildCurrentConfig(): VoxAgentsConfig | null {
  if (!config.value) return null;
  return {
    ...config.value,
    llms: buildLLMConfig(agentMappings.value, modelDefinitions.value, embedderModel.value)
  };
}

/** Provide the setup wizard with the current editable configuration, including unsaved LLM changes. */
const wizardConfig = computed(() => buildCurrentConfig());

/** Whether a definition is written under the name of what uses it, such as `default`, which cannot use itself. */
function isRoleName(id: string): boolean {
  return isDedicatedAgent(id) || id === 'embedder' || agents.value.some(({ name }) => id === name || id.startsWith(`${name}.`));
}

/** The definitions on this page for the model lists, which also offer the ones not saved yet. */
const listedDefinitions = computed<ListedModel[]>(() => modelDefinitions.value.flatMap(({ id, provider, name, options }) =>
  id && !isRoleName(id) ? [{ id, provider, name, recommendedOptions: options, saved: true }] : []));

/** Registered agents only: the tier aliases have dedicated rows and are not free-form choices. */
const agentTypes = computed(() => agents.value.map(agent => ({
  label: agent.name,
  value: agent.name
})));

let releaseModelCatalog: (() => void) | undefined;
onUnmounted(() => releaseModelCatalog?.());

// Load configuration, agents and models on mount
onMounted(async () => {
  releaseModelCatalog = watchModelCatalog();
  await Promise.all([loadConfig(), loadAgents()]);
});

watch(
  () => route.query.setup,
  setup => {
    if (!isPlayStyle(setup)) return;
    const { start, way, leaders, ...query } = route.query;
    delete query.setup;
    const count = Number(leaders);
    launch.value = {
      playStyle: setup,
      leaders: Number.isInteger(count) && count > 0 && count <= 22 ? count : undefined,
      start: typeof start === 'string' ? { name: start, way: way === 'open' ? 'open' : 'new' } : undefined,
    };
    setupWizardVisible.value = true;
    void router.replace({ query });
  },
  { immediate: true }
);

// Load agents from server
async function loadAgents() {
  try {
    agents.value = await loadAgentCatalogue();
  } catch (err) {
    error.value = errorMessage(err, 'Failed to load agents');
    logger.error('Error loading agents:', err);
  }
}

/** Show credentials that are saved now. */
function takeSavedKeys(keys: Record<string, string>): void {
  apiKeys.value = { ...apiKeys.value, ...keys };
  storedKeys = { ...storedKeys, ...keys };
}

// Load configuration from server
async function loadConfig() {
  loading.value = true;
  error.value = null;

  try {
    const data = await api.getCurrentConfig();

    // Initialize API keys with empty strings for missing keys
    const loadedKeys: Record<string, string> = {};
    for (const field of apiKeyFields) {
      loadedKeys[field.key] = data.apiKeys[field.key] || '';
    }
    takeSavedKeys(loadedKeys);

    rehydrateLlmForm(data.config.llms || {});
    storeNonLlmConfig(data.config);
  } catch (err: any) {
    error.value = err.message || 'Failed to load configuration';
    logger.error('Error loading config:', err);
  } finally {
    loading.value = false;
  }
}

/** Ask for confirmation when deleting the last definition of an assigned model. */
function confirmDeleteModel(modelIndex: number): void {
  const modelId = modelDefinitions.value[modelIndex]?.id;
  if (modelId === undefined) return;
  const hasDuplicateDefinition = modelDefinitions.value.some((model, index) =>
    index !== modelIndex && model.id === modelId
  );
  const inUse = hasDuplicateDefinition ? [] : getAgentsUsingModel(modelId, agentMappings.value);

  if (inUse.length > 0) {
    confirm.require({
      message: `This model is used by the following agents: ${inUse.join(', ')}. Deleting this model will also remove these assignments. Do you want to continue?`,
      header: 'Confirm Delete',
      icon: 'pi pi-exclamation-triangle',
      rejectClass: 'p-button-text',
      acceptClass: 'p-button-danger',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      accept: () => deleteModel(modelIndex)
    });
  } else {
    deleteModel(modelIndex);
  }
}

/** Remove the selected row and clear mappings only when its model ID no longer exists. */
function deleteModel(modelIndex: number): void {
  const modelId = modelDefinitions.value[modelIndex]?.id;
  modelDefinitions.value = modelDefinitions.value.filter((_, index) => index !== modelIndex);
  if (!modelDefinitions.value.some(model => model.id === modelId)) {
    agentMappings.value = agentMappings.value.filter(mapping => mapping.model !== modelId);
  }
}

/** Open the options dialog for the given model */
function openModelOptions(model: LLMConfig): void {
  editingModel.value = model;
  modelOptionsVisible.value = true;
}

/** Apply options emitted from the dialog back onto the model */
function applyModelOptions(options: LLMConfig['options']): void {
  const target = editingModel.value;
  if (!target) return;
  const updated = { ...target, options };
  modelDefinitions.value = modelDefinitions.value.map(model => model === target ? updated : model);
  editingModel.value = updated;
}

/** Define a chosen model on this page, and take over the credentials its setup saved. Other edits stay as they are. */
function addChosenModel(model: DiscoveredModel, savedKeys: Record<string, string>): void {
  takeSavedKeys(savedKeys);
  if (modelDefinitions.value.some(definition => definition.id === model.id)) return;
  modelDefinitions.value = [...modelDefinitions.value, {
    id: model.id,
    provider: model.provider,
    name: model.name,
    options: { ...(model.recommendedOptions ?? {}) }
  }];
}

// Save configuration (API keys and config)
async function saveConfig() {
  saving.value = true;
  error.value = null;
  success.value = false;

  try {
    // Validate mappings before saving
    const validationErrors = validateMappings(agentMappings.value, modelDefinitions.value);
    if (validationErrors.length > 0) {
      error.value = validationErrors.join('. ');
      saving.value = false;
      return;
    }

    // An empty value replaces a saved one. One that was never set stays out of the file.
    const changedKeys = Object.fromEntries(
      Object.entries(apiKeys.value).filter(([key, value]) => value !== '' || storedKeys[key])
    );

    // Build the updated config with LLM settings
    const updatedConfig = buildCurrentConfig();
    if (!updatedConfig) return;

    await api.updateCurrentConfig({
      apiKeys: changedKeys,
      config: updatedConfig
    });

    storedKeys = { ...storedKeys, ...changedKeys };
    void reloadModelCatalog();
    success.value = true;
    setTimeout(() => {
      success.value = false;
    }, 3000);
  } catch (err: any) {
    error.value = err.message || 'Failed to save configuration';
    logger.error('Error saving config:', err);
  } finally {
    saving.value = false;
  }
}

/** Rehydrate the editable form immediately after the setup wizard saves a configuration. */
function updateWizardConfig(updatedConfig: VoxAgentsConfig): void {
  rehydrateLlmForm(updatedConfig.llms);
  storeNonLlmConfig(updatedConfig);
  void reloadModelCatalog();
}
</script>

<template>
  <div class="config-view">
    <!-- Page Header with Title and Actions -->
    <div class="page-header">
      <div class="page-header-left">
        <h1>System Settings</h1>
        <!-- Loading Spinner Icon -->
        <ProgressSpinner v-if="loading" style="width: 24px; height: 24px" />
      </div>
      <div class="page-header-controls">
        <Button
          label="Setup wizard"
          icon="pi pi-sparkles"
          severity="secondary"
          @click="launch = {}; setupWizardVisible = true"
          :disabled="loading || saving"
        />
        <Button
          label="Reload"
          icon="pi pi-refresh"
          severity="secondary"
          text
          @click="loadConfig(); reloadModelCatalog()"
          :disabled="loading || saving"
        />
        <Button
          label="Save All"
          icon="pi pi-save"
          @click="saveConfig"
          :loading="saving"
          :disabled="loading"
        />
      </div>
    </div>

    <!-- Status Messages -->
    <div class="status-messages" v-if="success || error">
      <!-- Success Message -->
      <Message v-if="success" severity="success" :closable="false">
        Saved successfully
      </Message>
      <!-- Error Message -->
      <Message v-if="error" severity="error" :closable="true" @close="error = null">
        {{ error }}
      </Message>
    </div>

    <ApiKeysSection v-model="apiKeys" />

    <PathSettingsSection v-if="config" :config="config" @update:config="storeNonLlmConfig" />

    <GameSettingsSection v-if="config" :config="config" @update:config="storeNonLlmConfig" />

    <AgentModelMappings
      :apiKeys="apiKeys"
      v-model:mappings="visibleMappings"
      v-model:embedderModel="embedderModel"
      v-model:evaluatorModel="evaluatorModel"
      :agentTypes="agentTypes"
      :definitions="listedDefinitions"
      :tierModels="tierModels"
      @update:tierModel="setTierModel"
      @choose="addChosenModel"
    />

    <ModelDefinitions
      v-model:models="modelDefinitions"
      @open-options="openModelOptions"
      @delete-model="confirmDeleteModel"
    />

    <ModelOptionsDialog
      v-model:visible="modelOptionsVisible"
      :model="editingModel"
      @apply="applyModelOptions"
    />

    <SetupWizard
      v-if="wizardConfig"
      v-model:visible="setupWizardVisible"
      :apiKeys="apiKeys"
      :config="wizardConfig"
      v-bind="launch"
      @update:apiKeys="takeSavedKeys"
      @update:config="updateWizardConfig"
    />
  </div>
</template>

<style scoped>
.status-messages {
  margin-bottom: var(--vd-pad);
}
</style>
