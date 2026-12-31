<script setup lang="ts">
/**
 * The choice of a model, the same on every page: the models of connected services, and "Set up X" for the
 * others, which opens the wizard and then chooses the model it saved. Other attributes go to the select.
 */

import { computed, nextTick, ref, watch } from 'vue';
import Select from 'primevue/select';
import { catalogNote, modelGroups, serviceToSetUp, type ModelRole } from '@/presentation/model-options';
import { modelCatalog, setUpService } from '@/stores/model-catalog';
import type { DiscoveredModel, ListedModel, SelectOption } from '@/utils/types';

const props = withDefaults(defineProps<{
  modelValue: string | null;
  modelRole?: ModelRole;
  /** The page's own choices before the models. The one with an empty value names the empty field. */
  first?: SelectOption[];
  /** Definitions the page has not saved yet. */
  definitions?: ListedModel[];
  /** Credentials the page is editing, which the wizard then starts from. */
  apiKeys?: Record<string, string>;
  placeholder?: string;
}>(), { modelRole: 'chat', first: () => [], definitions: () => [], placeholder: 'Choose a model' });
const emit = defineEmits<{
  'update:modelValue': [value: string | null];
  /** A model of the catalog was chosen, with the credentials the wizard saved for it. */
  choose: [model: DiscoveredModel, apiKeys: Record<string, string>];
}>();

const groups = computed(() => modelGroups(modelCatalog, props.modelRole, {
  first: { label: 'General', items: props.first }, definitions: props.definitions, current: props.modelValue,
}));
const count = computed(() => groups.value.reduce((total, { items }) => total + items.length + 1, 0));
const note = computed(() => catalogNote(modelCatalog));
/** The select shows nothing for an empty value, so its name goes in the placeholder. */
const emptyLabel = computed(() => props.first.find(({ value }) => value === '')?.label ?? props.placeholder);

const shown = ref(props.modelValue);
watch(() => props.modelValue, value => { shown.value = value; });

/** Take a model, or set up a service and take the model that came of it. */
async function choose(value: string | null): Promise<void> {
  const service = serviceToSetUp(value);
  if (!service) {
    const model = modelCatalog.models.find(({ id }) => id === value);
    if (model) emit('choose', model, {});
    emit('update:modelValue', value);
    return;
  }
  // The select already shows the entry as its value. Follow it, so that going back is a change it notices.
  shown.value = value;
  await nextTick();
  shown.value = props.modelValue;
  const result = await setUpService(service, props.modelRole, props.apiKeys);
  if (!result) return;
  emit('choose', result.model, result.apiKeys);
  emit('update:modelValue', result.model.id);
}
</script>

<template>
  <Select
    :modelValue="shown" :options="groups" optionLabel="label" optionValue="value" optionGroupLabel="label" optionGroupChildren="items"
    :placeholder="emptyLabel" :filter="count > 12" autoFilterFocus resetFilterOnHide filterPlaceholder="Search models"
    :virtualScrollerOptions="count > 100 ? { itemSize: 40 } : undefined" @update:modelValue="choose"
  >
    <template v-if="note" #footer><p class="model-list-note" role="status">{{ note }}</p></template>
  </Select>
</template>
