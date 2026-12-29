<script setup lang="ts">
/** Dialog shown at every launch and from Start a game: what Vox Deorum offers, how to play, and the LLM leaders. */

import { computed, nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import InputNumber from 'primevue/inputnumber';
import LeaderOptions from './LeaderOptions.vue';
import SetupSelect from './SetupSelect.vue';
import { tacticalDifficulties } from '@/presentation/game-options';
import { gameOptions } from '@/stores/game-options';
import type { LeaderChoices } from '@/stores/leader-choices';
import { maxLlmLeaders, type JumpInLeaders, type PlayStyle } from '@/utils/play-style';
import type { LeaderOptions as Options } from '@/utils/setup-form';

/** What the dialog shows: the features, how to play, then how many LLM leaders. */
export type LaunchStep = 'about' | 'choice' | 'leaders';

const props = defineProps<{
  visible: boolean;
  /** The choice from an earlier launch, or null without one. */
  lastStyle: PlayStyle | null;
  /** The LLM leaders to start from. */
  leaders: JumpInLeaders;
  choices: LeaderChoices;
  /** Whether Civ V is being opened from here. */
  busy?: boolean;
}>();

const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
  /** How the player would like to play. The Play page decides what comes next. */
  (event: 'choose', style: PlayStyle): void;
  /** Where the player sets up a game with LLM leaders. */
  (event: 'setUp', place: 'civ' | 'vd', leaders: JumpInLeaders): void;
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
/** The difficulty whose tactical AI computer players use, or '' for the game's own. */
const tacticalDifficulty = defineModel<string>('tacticalDifficulty', { default: '' });
const style = ref<PlayStyle | null>(null);
const count = ref(1);
const options = ref<Options>({ ...props.leaders.options });
const heading = ref<HTMLElement | null>(null);
/** Vox Populi leaders leave nothing to ask, so their choice opens the game. */
const opensGame = computed(() => style.value === 'diplomats' || style.value === 'vp');

/** Closes the dialog without a choice. It opens again at the next launch. */
function close(): void {
  emit('update:visible', false);
}

/** Hands the choice to the Play page, which moves to the next step or closes the dialog. */
function confirmChoice(): void {
  if (style.value) emit('choose', style.value);
}

/** Changes the number of LLM leaders within what a game can hold. */
function setCount(value: number | null): void {
  count.value = Math.min(maxLlmLeaders, Math.max(1, value ?? 1));
}

/** Hands the LLM leaders to the Play page with the place to set up the game. */
function setUp(place: 'civ' | 'vd'): void {
  emit('setUp', place, { count: count.value, options: { ...options.value } });
}

/** Starts from what the player chose last. */
watch(() => props.visible, visible => {
  if (!visible) return;
  style.value = props.lastStyle;
  count.value = props.leaders.count;
  options.value = { ...props.leaders.options };
}, { immediate: true });

/** Moves to the new step's heading, so keyboard and screen reader users start at the top of it. */
watch(step, async () => {
  await nextTick();
  heading.value?.focus();
});
</script>

<template>
  <Dialog :visible="visible" modal class="setup-wizard-dialog launch-dialog" :closeOnEscape="!busy" aria-labelledby="launch-heading" @update:visible="close">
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
          <p>You can choose differently for your next game.</p>
        </div>
        <div class="setup-wizard-choices" role="radiogroup" aria-label="How would you like to play?">
          <label v-for="choice in playStyles" :key="choice.value" class="setup-wizard-choice">
            <input v-model="style" type="radio" name="play-style" :value="choice.value">
            <span><strong>{{ choice.title }}</strong><span>{{ choice.body }}</span></span>
            <span v-if="choice.needsModel" class="launch-needs" role="img" aria-label="Needs a cloud or local model" title="Cloud or local model">
              <i class="pi pi-cloud" />or<i class="pi pi-desktop" />
            </span>
          </label>
        </div>
        <div class="launch-tactics">
          <SetupSelect v-model="tacticalDifficulty" label="Tactical Difficulty" :options="tacticalDifficulties(gameOptions, [tacticalDifficulty])" :disabled="busy" />
          <p class="setup-help">How well computer players fight. Higher levels can make their turns longer.</p>
        </div>
      </section>

      <section class="setup-wizard-step" :class="{ 'launch-step-off': step !== 'leaders' }">
        <div class="setup-wizard-heading">
          <h2 v-if="step === 'leaders'" id="launch-heading" ref="heading" tabindex="-1" autofocus>How many LLM leaders?</h2>
          <h2 v-else>How many LLM leaders?</h2>
          <p>Vox Populi leads the other rivals.</p>
        </div>
        <div class="launch-count">
          <Button icon="pi pi-minus" severity="secondary" rounded aria-label="One fewer" :disabled="count <= 1" @click="setCount(count - 1)" />
          <InputNumber :modelValue="count" :min="1" :max="maxLlmLeaders" ariaLabel="LLM leaders" @update:modelValue="setCount" />
          <Button icon="pi pi-plus" severity="secondary" rounded aria-label="One more" :disabled="count >= maxLlmLeaders" @click="setCount(count + 1)" />
        </div>
        <details class="setup-more">
          <summary><i class="pi pi-chevron-right" aria-hidden="true" />More options</summary>
          <LeaderOptions v-if="step === 'leaders'" :modelValue="options" :choices="choices" @update:modelValue="options = { ...options, ...$event }" />
        </details>
        <div class="launch-ways">
          <button type="button" class="launch-way" :disabled="busy" @click="setUp('civ')">
            <i class="pi" :class="busy ? 'pi-spinner pi-spin' : 'pi-play'" aria-hidden="true" />
            <span><strong>Set up in Civ V</strong><span>A new game or a saved one.</span></span>
            <i class="pi pi-chevron-right" aria-hidden="true" />
          </button>
          <button type="button" class="launch-way" :disabled="busy" @click="setUp('vd')">
            <i class="pi pi-sliders-h" aria-hidden="true" />
            <span><strong>Set up in Vox Deorum</strong><span>Save the setup and reuse it.</span></span>
            <i class="pi pi-chevron-right" aria-hidden="true" />
          </button>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="setup-wizard-footer">
        <div class="setup-wizard-footer-next launch-next">
          <Button v-if="step !== 'about'" label="Back" severity="secondary" :disabled="busy" @click="step = step === 'leaders' ? 'choice' : 'about'" />
          <Button v-if="step === 'about'" label="Get started" @click="step = 'choice'" />
          <Button v-else-if="step === 'choice'" :label="opensGame ? 'Open Civ V' : 'Continue'" :disabled="!style || busy" :loading="busy" @click="confirmChoice" />
        </div>
      </div>
    </template>
  </Dialog>
</template>
