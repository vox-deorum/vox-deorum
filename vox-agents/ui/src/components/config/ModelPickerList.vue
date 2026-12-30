<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import InputText from 'primevue/inputtext';
import Listbox from 'primevue/listbox';
import type { DiscoveredModel } from '@/utils/types';

interface Props {
  models: DiscoveredModel[];
  name?: string;
  recommendedId?: string;
  currentId?: string;
  /** A single service is already named in the wizard, so omit repeated provider prefixes. */
  compact?: boolean;
}

const props = withDefaults(defineProps<Props>(), { name: 'setup-model' });
const selected = defineModel<string>({ required: true });
const filter = ref('');
const query = ref('');

watch(filter, (value, _, onCleanup) => {
  const term = value.trim().toLowerCase();
  if (!term || props.models.length <= 100) query.value = term;
  else {
    const timer = setTimeout(() => { query.value = term; }, 150);
    onCleanup(() => clearTimeout(timer));
  }
});

watch(() => props.models, () => { filter.value = ''; });

/** Keep a current or recommended option in sight when the catalogue first opens. */
const ordered = computed(() => {
  if (!props.compact) return props.models;
  const first = props.models.find(model => model.id === props.currentId)
    ?? props.models.find(model => model.id === props.recommendedId);
  return first ? [first, ...props.models.filter(model => model !== first)] : props.models;
});

const matches = computed(() => !query.value ? ordered.value : ordered.value.filter(model =>
  model.id.toLowerCase().includes(query.value) || model.name.toLowerCase().includes(query.value)
));

/** A search must never hide the model the player is about to save. */
const visible = computed(() => {
  if (!props.compact || !query.value) return matches.value;
  const choice = props.models.find(model => model.id === selected.value);
  return choice && !matches.value.includes(choice) ? [choice, ...matches.value] : matches.value;
});

/** Distinguish a saved model from the service's recommendation. */
function badge(id: string): string {
  return id === props.currentId ? 'Current' : id === props.recommendedId ? 'Recommended' : '';
}
</script>

<template>
  <div v-if="!compact || models.length > 4" class="setup-wizard-field">
    <InputText :id="`${name}-filter`" v-model="filter" type="search" placeholder="Search models" aria-label="Search models" />
  </div>
  <Listbox
    v-if="models.length > 100 && visible.length" v-model="selected" :options="visible" optionLabel="name" optionValue="id"
    aria-label="Available AIs" class="setup-catalog" metaKeySelection :virtualScrollerOptions="{ itemSize: 44 }" scrollHeight="12rem"
  >
    <template #option="{ option }">
      <strong class="text-overflow-ellipsis overflow-hidden white-space-nowrap" :title="option.id">{{ compact ? option.name : option.id }}</strong>
      <span v-if="badge(option.id)" class="setup-wizard-badge">{{ badge(option.id) }}</span>
    </template>
  </Listbox>
  <div v-else-if="visible.length" class="setup-wizard-model-list" role="radiogroup" aria-label="Available AIs">
    <label v-for="model in visible" :key="model.id" class="setup-wizard-model">
      <input v-model="selected" type="radio" :name="name" :value="model.id" />
      <span><strong>{{ compact ? model.name : model.id }}</strong><small v-if="!compact">{{ model.name }}</small></span>
      <span v-if="badge(model.id)" class="setup-wizard-badge">{{ badge(model.id) }}</span>
    </label>
  </div>
  <div v-if="!matches.length" class="setup-wizard-empty" role="status">
    {{ query ? 'No AIs match that filter.' : 'No AIs were found for this service.' }}
  </div>
</template>
