<script setup lang="ts">
/** Says what comes next while Civ V starts. Vox Deorum hears from Civ V only once a game loads, so it shows every step at once. */

import { computed } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import { gameOptions } from '@/stores/game-options';
import type { PlayWay } from '@/utils/play-style';
import { describeGame, describePlayers, isWatchOnly } from '@/utils/session-summary';
import type { StrategistSessionConfig } from '@/utils/types';

const props = defineProps<{
  visible: boolean;
  setup: StrategistSessionConfig;
  way: PlayWay;
  /** Whether Civ V was already open. */
  ready: boolean;
  /** Whether the player kept a Civ V open that may lack the mods. */
  needsMods: boolean;
}>();
defineEmits<{ 'update:visible': [value: boolean] }>();

/** What happens or what to do, in order. */
const steps = computed(() => props.way === 'new' ? [
  { title: 'Your new game loads by itself', body: describeGame(props.setup, gameOptions.value) },
  { title: isWatchOnly(props.setup) ? 'You watch' : 'You play', body: describePlayers(props.setup) },
] : [
  ...(props.needsMods ? [{
    title: 'Turn on the mods if they are off',
    body: 'In the main menu, choose Mods and turn on (1) Community Patch, (2) Vox Populi, (3a) VP - EUI Compatibility Files and (5) Vox Deorum. Then choose Next and Single Player.',
  }] : []),
  { title: 'You start or load a game there', body: `A new game uses “${props.setup.name}”. A saved game keeps its own setup.` },
  { title: 'Your leaders join by themselves', body: 'This page then shows your game.' },
]);
</script>

<template>
  <Dialog :visible="visible" modal class="opening-dialog" aria-labelledby="opening-title" @update:visible="$emit('update:visible', $event)">
    <template #header>
      <div>
        <h2 id="opening-title" tabindex="-1" autofocus>{{ ready ? 'Civ V is ready' : 'Civ V is opening' }}</h2>
        <p v-if="!ready" class="text-muted"><i class="pi pi-spinner pi-spin" aria-hidden="true" /> This takes a few minutes.</p>
      </div>
    </template>
    <ol class="opening-steps">
      <li v-for="step in steps" :key="step.title"><div><h3>{{ step.title }}</h3><p>{{ step.body }}</p></div></li>
    </ol>
    <template #footer><Button label="Got it" @click="$emit('update:visible', false)" /></template>
  </Dialog>
</template>
