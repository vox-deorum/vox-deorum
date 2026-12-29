<script setup lang="ts">
/** A labelled choice in a setup form. */

import { computed, useId } from 'vue';
import Select from 'primevue/select';

/** One choice, or a titled group of choices. */
type Option = { label: string; value: string } | { label: string; items: Array<{ label: string; value: string }> };

const props = defineProps<{ label: string; options: Option[]; grouped?: boolean }>();
const value = defineModel<string>({ required: true });
const id = useId();

/** The name of the empty choice. A select shows nothing for an empty value, so it goes in the placeholder. */
const emptyLabel = computed(() => props.options.flatMap(option => 'items' in option ? option.items : [option])
  .find(option => option.value === '')?.label);
</script>

<template>
  <div class="setup-field">
    <label :id="`${id}-label`" :for="id">{{ label }}</label>
    <Select
      v-model="value"
      :labelId="id"
      :ariaLabelledby="`${id}-label ${id}`"
      :options="options"
      :placeholder="emptyLabel"
      optionLabel="label"
      optionValue="value"
      :optionGroupLabel="grouped ? 'label' : undefined"
      :optionGroupChildren="grouped ? 'items' : undefined"
    />
  </div>
</template>
