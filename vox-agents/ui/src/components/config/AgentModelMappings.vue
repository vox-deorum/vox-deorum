<script setup lang="ts">
import Button from 'primevue/button';
import Card from 'primevue/card';
import Dropdown from 'primevue/dropdown';
import ModelSelect from '@/components/shared/ModelSelect.vue';
import type { AgentMapping, DiscoveredModel, ListedModel, ModelSize, SelectOption } from '@/utils/types';

/** Dedicated tier rows rendered above the free-form mapping rows. */
const tierRows: Array<{ tier: ModelSize; label: string }> = [
  { tier: 'default', label: 'Main AI' },
  { tier: 'small', label: 'Quick AI' },
  { tier: 'large', label: 'Deep AI' }
];

const props = defineProps<{
  mappings: AgentMapping[];
  agentTypes: SelectOption[];
  /** The definitions on the page, saved or not. */
  definitions: ListedModel[];
  /** The credentials on the page, saved or not. */
  apiKeys: Record<string, string>;
  embedderModel: string | null;
  evaluatorModel: string | null;
  tierModels: Record<ModelSize, string | null>;
}>();
const emit = defineEmits<{
  'update:mappings': [value: AgentMapping[]];
  'update:embedderModel': [value: string | null];
  'update:evaluatorModel': [value: string | null];
  'update:tierModel': [tier: ModelSize, value: string | null];
  /** A listed model was chosen, with the credentials that setting up its service saved. */
  choose: [model: DiscoveredModel, apiKeys: Record<string, string>];
}>();

/** Add a mapping for the first agent, whose model is still to choose. */
function addMapping(): void {
  emit('update:mappings', [...props.mappings, { agent: props.agentTypes[0]?.value || '', model: '' }]);
}

/** Replace one mapping without mutating the route-owned array. */
function updateMapping(index: number, patch: Partial<AgentMapping>): void {
  emit('update:mappings', props.mappings.map((mapping, current) => current === index ? { ...mapping, ...patch } : mapping));
}

/** Remove one mapping by its visible index. */
function deleteMapping(index: number): void {
  emit('update:mappings', props.mappings.filter((_, current) => current !== index));
}
</script>

<template>
  <Card class="config-card">
    <template #title>
      <i class="pi pi-link" /> Agent-Model Assignments
      <Button label="Add Mapping" icon="pi pi-plus" severity="secondary" class="ml-auto" @click="addMapping" />
    </template>
    <template #subtitle>Main AI makes most decisions. Quick AI takes small jobs and Deep AI takes big moments; both use Main AI when empty.</template>
    <template #content>
      <div class="mappings-list">
        <div v-for="row in tierRows" :key="row.tier" class="field-row">
          <span class="mapping-label">{{ row.label }}</span>
          <ModelSelect :modelValue="tierModels[row.tier]" :definitions="definitions" :apiKeys="apiKeys" :ariaLabel="row.label"
            :placeholder="row.tier === 'default' ? undefined : 'Same as Main AI'"
            :showClear="row.tier !== 'default'" class="model-dropdown"
            @choose="(model, keys) => emit('choose', model, keys)" @update:modelValue="emit('update:tierModel', row.tier, $event)" />
          <Button icon="pi pi-trash" text severity="danger" class="delete-btn" style="visibility: hidden" aria-hidden="true" tabindex="-1" />
        </div>
        <div v-for="(mapping, index) in mappings" :key="index" class="field-row">
          <Dropdown :modelValue="mapping.agent" :options="agentTypes" optionLabel="label" optionValue="value"
            placeholder="Select agent type" class="agent-input" @update:modelValue="updateMapping(index, { agent: $event })" />
          <ModelSelect :modelValue="mapping.model" :modelRole="mapping.agent.endsWith('.evaluator') ? 'judge' : 'chat'"
            :definitions="definitions" :apiKeys="apiKeys" :ariaLabel="`Model of ${mapping.agent || 'this agent'}`" class="model-dropdown"
            @choose="(model, keys) => emit('choose', model, keys)" @update:modelValue="updateMapping(index, { model: $event ?? '' })" />
          <Button icon="pi pi-trash" text severity="danger" class="delete-btn" @click="deleteMapping(index)" />
        </div>
        <div class="field-row">
          <span class="mapping-label">Embedder</span>
          <ModelSelect :modelValue="embedderModel" modelRole="embedding" :definitions="definitions" :apiKeys="apiKeys" ariaLabel="Embedder"
            placeholder="No embedding model" showClear class="model-dropdown"
            @choose="(model, keys) => emit('choose', model, keys)" @update:modelValue="emit('update:embedderModel', $event)" />
          <Button icon="pi pi-trash" text severity="danger" class="delete-btn" style="visibility: hidden" aria-hidden="true" tabindex="-1" />
        </div>
        <div class="field-row">
          <span class="mapping-label">Judge AI</span>
          <ModelSelect :modelValue="evaluatorModel" modelRole="judge" :definitions="definitions" :apiKeys="apiKeys" ariaLabel="Judge AI"
            placeholder="No judge" showClear class="model-dropdown"
            @choose="(model, keys) => emit('choose', model, keys)" @update:modelValue="emit('update:evaluatorModel', $event)" />
          <Button icon="pi pi-trash" text severity="danger" class="delete-btn" style="visibility: hidden" aria-hidden="true" tabindex="-1" />
        </div>
      </div>
    </template>
  </Card>
</template>
