<script setup lang="ts">
/** A labelled choice in a setup form. */

import { computed, useId } from 'vue';
import Select from 'primevue/select';
import SetupOption from './SetupOption.vue';
import type { SelectOption } from '@/utils/types';

/** One choice, or a titled group of choices. */
type Option = SelectOption | { label: string; items: SelectOption[] };

const props = defineProps<{ label: string; options: Option[]; grouped?: boolean; disabled?: boolean }>();
const value = defineModel<string>({ required: true });
const id = useId();

const choices = computed(() => props.options.flatMap(option => 'items' in option ? option.items : [option]));
/** The name of the empty choice. A select shows nothing for an empty value, so it goes in the placeholder. */
const emptyLabel = computed(() => choices.value.find(option => option.value === '')?.label);
/** What to know about the current choice, such as that the player's game lacks it. */
const note = computed(() => choices.value.find(option => option.value === value.value)?.description);
</script>

<template>
  <div class="setup-field">
    <label :id="`${id}-label`" :for="id">{{ label }}</label>
    <Select
      v-model="value"
      :labelId="id"
      :ariaLabelledby="`${id}-label ${id}`"
      :options="options"
      :disabled="disabled"
      :placeholder="emptyLabel"
      optionLabel="label"
      optionValue="value"
      :optionGroupLabel="grouped ? 'label' : undefined"
      :optionGroupChildren="grouped ? 'items' : undefined"
    >
      <template #option="{ option }"><SetupOption :option="option" /></template>
    </Select>
    <p v-if="note" class="setup-note">{{ note }}</p>
  </div>
</template>
