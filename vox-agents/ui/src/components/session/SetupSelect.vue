<script setup lang="ts">
/** A labelled choice in a setup form. */

import { computed, useId } from 'vue';
import Select from 'primevue/select';
import SetupOption from './SetupOption.vue';
import type { SelectOption } from '@/utils/types';

const props = defineProps<{ label: string; options: SelectOption[]; disabled?: boolean }>();
const value = defineModel<string>({ required: true });
const id = useId();

/** The name of the empty choice. A select shows nothing for an empty value, so it goes in the placeholder. */
const emptyLabel = computed(() => props.options.find(option => option.value === '')?.label);
/** What to know about the current choice, such as that the player's game lacks it. */
const note = computed(() => props.options.find(option => option.value === value.value)?.description);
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
    >
      <template #option="{ option }"><SetupOption :option="option" /></template>
    </Select>
    <p v-if="note" class="setup-note">{{ note }}</p>
  </div>
</template>
