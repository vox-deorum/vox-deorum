<script setup lang="ts">
/** Dialog shown at every launch: what Vox Deorum offers, then how the player would like to play. */

import { computed, nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import type { PlayStyle } from '@/utils/play-style';

const props = defineProps<{
  visible: boolean;
  /** The choice from an earlier launch; null shows the first-launch welcome. */
  lastStyle: PlayStyle | null;
}>();

const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
  (event: 'choose', style: PlayStyle): void;
}>();

const features = [
  { icon: 'pi pi-crown', title: 'LLM leaders', body: 'GPT, Claude and others set your rivals’ strategy.' },
  { icon: 'pi pi-comments', title: 'Talk and bargain', body: 'Chat, make promises and haggle over deals.' },
  { icon: 'pi pi-megaphone', title: 'Your own newspaper', body: 'Your wars, elections and discoveries, in print.' },
  { icon: 'pi pi-compass', title: 'Smarter tactics', body: 'Computer players choose their battles better.' },
];

const choices: Array<{ value: PlayStyle; title: string; body: string; needsModel: boolean }> = [
  { value: 'llm', title: 'With LLM leaders (GPT, Claude, etc.)', body: 'The full Vox Deorum experience.', needsModel: true },
  { value: 'diplomats', title: 'With Vox Populi leaders and LLM diplomats', body: 'Chat with your (least) favorite leaders!', needsModel: true },
  { value: 'vp', title: 'With Vox Populi leaders', body: 'Still with newspapers, better tactical AI, etc.', needsModel: false },
];

const step = ref<'about' | 'choice'>('about');
const style = ref<PlayStyle | null>(null);
const heading = ref<HTMLElement | null>(null);

/** Whether this player has chosen before, so the dialog opens on the question. */
const returning = computed(() => props.lastStyle !== null);

/** Moves to a step and its heading, so keyboard and screen reader users start at the top of it. */
async function goTo(next: 'about' | 'choice'): Promise<void> {
  step.value = next;
  await nextTick();
  heading.value?.focus();
}

/** Closes the dialog without a choice. It opens again at the next launch. */
function close(): void {
  emit('update:visible', false);
}

/** Hands the choice to the Play page, which decides what opens next. */
function confirmChoice(): void {
  if (!style.value) return;
  emit('choose', style.value);
  close();
}

watch(() => props.visible, visible => {
  if (!visible) return;
  style.value = props.lastStyle;
  step.value = returning.value ? 'choice' : 'about';
}, { immediate: true });
</script>

<template>
  <Dialog :visible="visible" modal class="setup-wizard-dialog launch-dialog" aria-labelledby="launch-heading" @update:visible="close">
    <template #header>
      <div v-if="returning" class="launch-brand"><img src="/favicon.ico" alt="" width="34" height="34"><span>Vox Deorum</span></div>
      <div v-else class="setup-wizard-progress" role="group" aria-label="Welcome progress">
        <span :aria-current="step === 'about' ? 'step' : undefined"><b>1</b>Welcome</span>
        <span :aria-current="step === 'choice' ? 'step' : undefined"><b>2</b>Your game</span>
      </div>
    </template>

    <!-- Both steps share one grid cell, so the dialog keeps its height when the step changes. -->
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
          <label v-for="choice in choices" :key="choice.value" class="setup-wizard-choice">
            <input v-model="style" type="radio" name="play-style" :value="choice.value">
            <span><strong>{{ choice.title }}</strong><span>{{ choice.body }}</span></span>
            <span v-if="choice.needsModel" class="launch-needs" role="img" aria-label="Needs a cloud or local model" title="Cloud or local model">
              <i class="pi pi-cloud" />or<i class="pi pi-desktop" />
            </span>
          </label>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="setup-wizard-footer">
        <div class="setup-wizard-footer-next launch-next">
          <Button v-if="step === 'choice'" label="Back" severity="secondary" @click="goTo('about')" />
          <Button v-if="step === 'about'" label="Get started" @click="goTo('choice')" />
          <Button v-else label="Continue" :disabled="!style" @click="confirmChoice" />
        </div>
      </div>
    </template>
  </Dialog>
</template>
