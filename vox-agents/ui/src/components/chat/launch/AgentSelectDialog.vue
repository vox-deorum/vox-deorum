<script setup lang="ts">
/**
 * AgentSelectDialog component - starts a chat about a stored telemetry database with a chosen agent.
 * Used in TelemetryDatabaseView and TelemetryTraceView. NewChatDialog starts chats in a running game.
 */

import { ref, computed, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import ProgressSpinner from 'primevue/progressspinner';
import type { AgentInfo, Span } from '@/utils/types';
import { loadAgentCatalogue } from '@/stores/agents';
import { errorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { useChatLauncher } from '@/composables/useChatLauncher';

const props = defineProps<{
  databasePath: string;
  /** Span to talk about, for more precise context. */
  span?: Span;
}>();
const visible = defineModel<boolean>('visible', { required: true });

const loading = ref(false);
const loadError = ref<string | null>(null);
const agents = ref<AgentInfo[]>([]);
const selectedAgent = ref<AgentInfo | null>(null);

const { isCreatingSession, launchError, launchChat, resetLaunch } = useChatLauncher(closeDialog);
const error = computed(() => loadError.value ?? launchError.value);

const databaseName = computed(() => props.databasePath.split(/[/\\]/).pop() || props.databasePath);

/** Resolve the span turn once for both the displayed context and created chat request. */
const turn = computed(() => props.span?.attributes?.turn ?? props.span?.turn ?? undefined);

/** Agents that can answer about a stored database. */
const chattableAgents = computed(() => agents.value.filter(agent => agent.tags.includes('telepathist')));

/** Load the agents, clearing an earlier failure. */
async function loadAgents(): Promise<void> {
  loadError.value = null;
  resetLaunch();
  loading.value = true;
  try {
    agents.value = await loadAgentCatalogue();
  } catch (err) {
    logger.error('Error loading agents:', err);
    loadError.value = errorMessage(err, 'Failed to load agents');
  } finally {
    loading.value = false;
  }
}

/** Close the dialog and clear the selection and errors. */
function closeDialog(): void {
  visible.value = false;
  selectedAgent.value = null;
  loadError.value = null;
  resetLaunch();
}

/** Create a chat between an observer and the selected agent. */
async function startChat(): Promise<void> {
  if (!selectedAgent.value) return;
  await launchChat({
    agentName: selectedAgent.value.name,
    databasePath: props.databasePath,
    ...(turn.value !== undefined && { turn: turn.value }),
    callerPlayerID: -1,
  }, 'Failed to create session');
}

watch(visible, open => {
  if (open) void loadAgents();
}, { immediate: true });
</script>

<template>
  <Dialog
    v-model:visible="visible"
    modal
    :closable="true"
    :dismissableMask="true"
    :style="{ width: 'min(60rem, 95vw)' }"
    @hide="closeDialog"
  >
    <template #header>
      <h2>Select Agent</h2>
      <div class="context-tags">
        <Tag value="Database" severity="secondary" />
        <Tag :value="databaseName" />
        <Tag v-if="turn !== undefined" :value="`Turn ${turn}`" severity="secondary" />
        <Tag v-if="span?.name" :value="span.name" severity="secondary" />
      </div>
    </template>

    <!-- Loading State -->
    <div v-if="loading" class="loading-container">
      <ProgressSpinner />
      <p>Loading available agents...</p>
    </div>

    <!-- Error State -->
    <div v-else-if="error" class="error-container">
      <i class="pi pi-exclamation-triangle"></i>
      <p>{{ error }}</p>
      <Button label="Retry" @click="loadAgents" />
    </div>

    <!-- Agent Table -->
    <div v-else class="data-table agent-table">
      <div class="table-header">
        <div class="col-fixed-150">Name</div>
        <div class="col-expand">Description</div>
        <div class="col-fixed-250">Tags</div>
      </div>
      <div class="table-body" role="radiogroup" aria-label="Agent">
        <div v-if="chattableAgents.length === 0" class="table-empty">
          <i class="pi pi-inbox"></i>
          <p>No agents available</p>
        </div>
        <label
          v-for="agent in chattableAgents"
          :key="agent.name"
          class="table-row clickable"
          :class="{ 'selected': selectedAgent?.name === agent.name }"
        >
          <span class="col-fixed-150 agent-name">
            <input v-model="selectedAgent" type="radio" name="database-agent" :value="agent">
            {{ agent.name }}
          </span>
          <div class="col-expand text-wrap">{{ agent.description }}</div>
          <div class="col-fixed-250">
            <Tag v-for="tag in agent.tags" :key="tag" :value="tag" class="mr-2" />
          </div>
        </label>
      </div>
    </div>

    <template #footer>
      <Button label="Cancel" severity="secondary" text @click="closeDialog" />
      <Button
        :label="isCreatingSession ? 'Creating Session...' : 'Start Chat'"
        :disabled="!selectedAgent || isCreatingSession"
        :loading="isCreatingSession"
        @click="startChat"
      />
    </template>
  </Dialog>
</template>

<style scoped>
.context-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  min-width: 0;
}

.agent-name {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  overflow-wrap: anywhere;
}

.agent-name input {
  flex: none;
  accent-color: var(--p-primary-color);
}

/* Database and span names can be long. */
.context-tags :deep(.p-tag) {
  overflow-wrap: anywhere;
  white-space: normal;
}
</style>
