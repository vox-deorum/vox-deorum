<script setup lang="ts">
/** How LLM leaders think: model, style and pace. With `shared`, it edits what one player does differently. */

import { computed, useId } from 'vue';
import Checkbox from 'primevue/checkbox';
import InputNumber from 'primevue/inputnumber';
import SetupSelect from './SetupSelect.vue';
import ModelSelect from '@/components/shared/ModelSelect.vue';
import type { LeaderChoices } from '@/stores/leader-choices';
import { modelCatalog } from '@/stores/model-catalog';
import { bigEvents, customModel, type LeaderOptions } from '@/utils/setup-form';

const props = defineProps<{
  modelValue: Partial<LeaderOptions>;
  choices: LeaderChoices;
  /** The options every other player has. */
  shared?: LeaderOptions;
  /** Show only the pace, for a person who sets the strategy. */
  paceOnly?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: Partial<LeaderOptions>] }>();

/** Stands for "no difference" in a select, which needs a value that no model has. */
const same = 'choice:same';
const id = useId();

/** A select's writable value. Choosing "same" removes the player's own option. */
function selected(key: 'model' | 'style') {
  return computed<string>({
    get: () => props.modelValue[key] ?? same,
    set: value => update(key, value === same ? undefined : value),
  });
}

/** Replace one option without changing the parent's object. */
function update<K extends keyof LeaderOptions>(key: K, value: LeaderOptions[K] | undefined): void {
  const next = { ...props.modelValue };
  if (value === undefined) delete next[key];
  else next[key] = value;
  emit('update:modelValue', next);
}

const model = selected('model');
const style = selected('style');
const everyTurns = computed(() => props.modelValue.everyTurns ?? null);
/** Shared options always need a pace, so clearing the field keeps the last one. */
function setEveryTurns(value: number | null): void {
  if (value !== null || props.shared) update('everyTurns', value ?? undefined);
}
const reacts = computed<boolean>({
  get: () => (props.modelValue.interruption ?? 'none') !== 'none',
  set: value => update('interruption', value ? bigEvents : 'none'),
});
const ownReaction = computed<string>({
  get: () => props.modelValue.interruption === undefined ? same : props.modelValue.interruption === 'none' ? 'no' : 'yes',
  set: value => update('interruption', value === same ? undefined : value === 'yes' ? bigEvents : 'none'),
});

const sameOption = computed(() => props.shared ? [{ label: 'Same as the rest', value: same }] : []);

/** Whether the player still has to choose their first AI. */
const noMainAi = computed(() => modelCatalog.ready && !modelCatalog.defaultModel);
/** The choices before the models. Without a Main AI there is no default model to offer. */
const modelChoices = computed(() => [
  ...sameOption.value,
  ...(noMainAi.value ? [] : [{ label: modelCatalog.defaultModel ? `Default (${modelCatalog.defaultModel.name})` : 'Default', value: '' }]),
  ...(props.modelValue.model === customModel ? [{ label: 'Set in the setup file', value: customModel }] : []),
]);
/** Whether saving makes this model the Main AI too. */
const becomesMainAi = computed(() => noMainAi.value && !props.shared && modelCatalog.models.some(({ id }) => id === props.modelValue.model));

/** The styles offered to everyone, plus one this setup already uses. */
const styleOptions = computed(() => {
  const current = props.modelValue.style;
  const offered = props.choices.strategists.filter(agent => agent.offeredInSetup || agent.name === current);
  const options = offered.map(agent => ({ label: styleName(agent.name), value: agent.name }));
  if (current && !offered.some(agent => agent.name === current)) options.push({ label: styleName(current), value: current });
  return [...sameOption.value, ...options];
});
const styleHelp = computed(() => props.choices.strategists.find(agent => agent.name === props.modelValue.style)?.description);

/** A style's short name: "Simple LLM Strategist" is Simple. */
function styleName(name: string): string {
  const agent = props.choices.strategists.find(candidate => candidate.name === name);
  return (agent?.displayName ?? name).replace(/ LLM Strategist$/, '');
}
</script>

<template>
  <div class="setup-fields">
    <template v-if="!paceOnly">
      <div class="setup-field">
        <label :id="`${id}-model-label`" :for="`${id}-model`">Model</label>
        <ModelSelect v-model="model" :labelId="`${id}-model`" :ariaLabelledby="`${id}-model-label ${id}-model`" :first="modelChoices" />
      </div>
      <SetupSelect v-model="style" label="Thinking style" :options="styleOptions" />
      <p v-if="becomesMainAi" class="setup-help setup-field-wide">Saving also makes this model your Main AI, which other setups and Chat use by default.</p>
      <p v-if="styleHelp" class="setup-help setup-field-wide">{{ styleHelp }}</p>
    </template>
    <div class="setup-field">
      <label :for="`${id}-turns`">Change strategy</label>
      <div class="setup-turns">
        every
        <InputNumber :inputId="`${id}-turns`" :modelValue="everyTurns" :min="1" :max="100" :placeholder="shared ? 'same' : undefined" @update:modelValue="setEveryTurns" />
        turns
      </div>
    </div>
    <SetupSelect v-if="shared" v-model="ownReaction" label="After big events" :options="[...sameOption, { label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }]" />
    <div v-else class="setup-check setup-check-bottom">
      <Checkbox :inputId="`${id}-events`" v-model="reacts" binary />
      <label :for="`${id}-events`">And after big events</label>
    </div>
    <p v-if="choices.problem && !paceOnly && !shared" class="setup-help setup-field-wide" role="status">{{ choices.problem }}</p>
  </div>
</template>
