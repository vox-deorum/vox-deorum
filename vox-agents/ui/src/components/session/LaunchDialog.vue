<script setup lang="ts">
/** Makes a setup from a few questions. At the first launch it says what Vox Deorum offers before that. */

import { nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import InputNumber from 'primevue/inputnumber';
import SetupSelect from './SetupSelect.vue';
import { tacticalDifficulties } from '@/presentation/game-options';
import { gameOptions } from '@/stores/game-options';
import { maxLlmLeaders, type PlayStyle, type PlayWay } from '@/utils/play-style';

/** What the dialog shows: the features, or the questions. */
export type LaunchStep = 'about' | 'choice';

const props = defineProps<{
  visible: boolean;
  /** The kind of leaders to start from, or null when the player has to choose. */
  lastStyle: PlayStyle | null;
  /** Whether a game runs, so the setup can only be saved. */
  playing?: boolean;
  /** What is being carried out, or null while the player chooses. */
  busy: PlayWay | 'save' | null;
}>();

const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
  /** The answers are complete: play them, only save them, or show every option. */
  (event: 'choose', style: PlayStyle, next: PlayWay | 'save' | 'options'): void;
}>();

const features = [
  { icon: 'pi pi-crown', title: 'LLM leaders', body: 'GPT, Claude and others set your rivals’ strategy.' },
  { icon: 'pi pi-comments', title: 'Talk and bargain', body: 'Chat, make promises and haggle over deals.' },
  { icon: 'pi pi-megaphone', title: 'Your own newspaper', body: 'Your wars, elections and discoveries, in print.' },
  { icon: 'pi pi-compass', title: 'Smarter tactics', body: 'Computer players choose their battles better.' },
];

const playStyles: Array<{ value: PlayStyle; title: string; body: string; needsModel: boolean }> = [
  { value: 'llm', title: 'With LLM leaders (GPT, Claude, etc.)', body: 'The full Vox Deorum experience.', needsModel: true },
  { value: 'diplomats', title: 'With Vox Populi leaders and LLM diplomats', body: 'Chat with your (least) favorite leaders!', needsModel: true },
  { value: 'vp', title: 'With Vox Populi leaders', body: 'Still with newspapers, better tactical AI, etc.', needsModel: false },
];

const step = defineModel<LaunchStep>('step', { required: true });
/** The number of LLM leaders. */
const count = defineModel<number>('count', { required: true });
/** The difficulty whose tactical AI computer players use, or '' for the game's own. */
const tacticalDifficulty = defineModel<string>('tacticalDifficulty', { default: '' });
const style = ref<PlayStyle | null>(null);
const heading = ref<HTMLElement | null>(null);

/** Hands the answers to the Play page. */
function choose(next: PlayWay | 'save' | 'options'): void {
  if (style.value) emit('choose', style.value, next);
}

/** Changes the number of LLM leaders within what a game can hold. */
function setCount(value: number | null): void {
  count.value = Math.min(maxLlmLeaders, Math.max(1, value ?? 1));
}

/** Starts from what the player chose last. */
watch(() => props.visible, visible => {
  if (visible) style.value = props.lastStyle;
}, { immediate: true });

/** Moves to the new step's heading, so keyboard and screen reader users start at the top of it. */
watch(step, async () => {
  await nextTick();
  heading.value?.focus();
});
</script>

<template>
  <Dialog :visible="visible" modal class="setup-wizard-dialog launch-dialog" :closeOnEscape="!busy" aria-labelledby="launch-heading" @update:visible="emit('update:visible', false)">
    <!-- The steps share one grid cell, so the dialog keeps its height when the step changes. -->
    <div class="launch-steps">
      <section class="setup-wizard-step" :class="{ 'launch-step-off': step !== 'about' }">
        <div class="setup-wizard-heading">
          <h2 v-if="step === 'about'" id="launch-heading" ref="heading" tabindex="-1" autofocus>Welcome to Vox Deorum</h2>
          <h2 v-else>Welcome to Vox Deorum</h2>
          <p>Civilization V, with leaders who think, talk and make the news.</p>
        </div>
        <ul class="launch-features">
          <li v-for="feature in features" :key="feature.title">
            <i :class="feature.icon" aria-hidden="true" />
            <div><h3>{{ feature.title }}</h3><p>{{ feature.body }}</p></div>
          </li>
        </ul>
      </section>

      <section class="setup-wizard-step" :class="{ 'launch-step-off': step !== 'choice' }">
        <div class="setup-wizard-heading">
          <h2 v-if="step === 'choice'" id="launch-heading" ref="heading" tabindex="-1" autofocus>How would you like to play?</h2>
          <h2 v-else>How would you like to play?</h2>
        </div>
        <div class="setup-wizard-choices" role="radiogroup" aria-label="How would you like to play?">
          <label v-for="choice in playStyles" :key="choice.value" class="setup-wizard-choice">
            <input v-model="style" type="radio" name="play-style" :value="choice.value" :disabled="!!busy">
            <span><strong>{{ choice.title }}</strong><span>{{ choice.body }}</span></span>
            <span v-if="choice.needsModel" class="launch-needs" role="img" aria-label="Needs a cloud or local model" title="Cloud or local model">
              <i class="pi pi-cloud" />or<i class="pi pi-desktop" />
            </span>
          </label>
        </div>
        <div class="setup-fields">
          <div v-if="style === 'llm'" class="setup-field" role="group" aria-labelledby="launch-count">
            <span id="launch-count" class="setup-label">LLM leaders</span>
            <div class="launch-count">
              <Button icon="pi pi-minus" severity="secondary" aria-label="One fewer" :disabled="count <= 1 || !!busy" @click="setCount(count - 1)" />
              <InputNumber :modelValue="count" :min="1" :max="maxLlmLeaders" ariaLabel="LLM leaders" :disabled="!!busy" @update:modelValue="setCount" />
              <Button icon="pi pi-plus" severity="secondary" aria-label="One more" :disabled="count >= maxLlmLeaders || !!busy" @click="setCount(count + 1)" />
            </div>
            <p class="setup-help">Vox Populi leads the other rivals.</p>
          </div>
          <div class="launch-tactics">
            <SetupSelect v-model="tacticalDifficulty" label="Tactical Difficulty" :options="tacticalDifficulties(gameOptions, [tacticalDifficulty])" :disabled="!!busy" />
            <p class="setup-help">How well computer players fight.</p>
          </div>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="setup-wizard-footer">
        <Button v-if="step === 'choice'" label="All options" icon="pi pi-sliders-h" severity="secondary" text :disabled="!style || !!busy" @click="choose('options')" />
        <div class="setup-wizard-footer-next launch-next">
          <Button v-if="step === 'about'" label="Get started" @click="step = 'choice'" />
          <Button v-else-if="playing" label="Save" :disabled="!style || !!busy" :loading="busy === 'save'" @click="choose('save')" />
          <template v-else>
            <Button label="Open Civ V" icon="pi pi-external-link" severity="secondary" :disabled="!style || !!busy" :loading="busy === 'open'" @click="choose('open')" />
            <Button label="Quick start" icon="pi pi-play" :disabled="!style || !!busy" :loading="busy === 'new'" @click="choose('new')" />
          </template>
        </div>
      </div>
    </template>
  </Dialog>
</template>
