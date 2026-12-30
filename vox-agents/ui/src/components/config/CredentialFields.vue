<script setup lang="ts">
/** Credential inputs for one model provider, shared by the setup wizard and model discovery. */
import InputText from 'primevue/inputtext';
import Password from 'primevue/password';
import type { apiKeyFields } from '@/utils/types';

defineProps<{
  fields: readonly (typeof apiKeyFields)[number][];
  values: Record<string, string>;
  /** Prefix for each input id, which its label's `for` points to, such as `setup` for `setup-<key>`. */
  idPrefix: string;
  /** The wizard already explains key usage beside the form. */
  usageExplained?: boolean;
}>();

const emit = defineEmits<{ update: [key: string, value: string] }>();
</script>

<template>
  <div class="setup-wizard-credentials">
    <div v-for="field in fields" :key="field.key" class="setup-wizard-field">
      <div class="setup-wizard-label-row">
        <label :for="`${idPrefix}-${field.key}`">{{ field.label }}</label>
        <a
          v-if="field.helpLink"
          :href="field.helpLink"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="`Help finding ${field.label}`"
        ><i class="pi pi-question-circle" /></a>
        <button
          v-if="!usageExplained && field.type === 'password'"
          type="button"
          class="setup-wizard-info"
          aria-label="About keys and costs"
          v-tooltip.top="'A key lets this PC use your account. The service may charge your account based on its plan.'"
        ><i class="pi pi-info-circle" /></button>
      </div>
      <Password
        v-if="field.type === 'password'"
        :inputId="`${idPrefix}-${field.key}`"
        :modelValue="values[field.key]"
        toggleMask
        :feedback="false"
        @update:modelValue="emit('update', field.key, $event ?? '')"
      />
      <InputText
        v-else
        :id="`${idPrefix}-${field.key}`"
        :modelValue="values[field.key]"
        :placeholder="field.placeholder"
        @update:modelValue="emit('update', field.key, $event ?? '')"
      />
    </div>
  </div>
</template>
