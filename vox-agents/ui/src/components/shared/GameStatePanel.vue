<!--
Component: GameStatePanel
Purpose: What a page about the running game shows until that game's data is there.
-->
<script setup lang="ts">
import { useRouter } from 'vue-router';
import Button from 'primevue/button';
import ProgressSpinner from 'primevue/progressspinner';
import type { GameFeedState } from '@/stores/game-feed';

defineProps<{
  state: Exclude<GameFeedState, 'ready'>;
  /** What is being loaded, for example "the leaders". */
  what: string;
  error: string;
}>();

defineEmits<{ retry: [] }>();

defineSlots<{ /** More buttons while no game is running. */ default?: () => unknown }>();

const router = useRouter();
</script>

<template>
  <div v-if="state === 'loading'" class="loading-container game-state" role="status">
    <ProgressSpinner />
    <p>Loading {{ what }}...</p>
  </div>
  <div v-else-if="state === 'error'" class="error-container game-state" role="alert">
    <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
    <p>{{ error }}</p>
    <Button label="Try again" severity="secondary" @click="$emit('retry')" />
  </div>
  <section v-else-if="state === 'none'" class="panel-container game-blank">
    <h2>No game is running</h2>
    <div>
      <Button label="Go to Play" icon="pi pi-play" @click="router.push({ name: 'session' })" />
      <slot />
    </div>
  </section>
  <section v-else class="panel-container game-blank" role="status">
    <h2>Waiting for a game</h2>
    <p>Load or start one in Civ V.</p>
  </section>
</template>
