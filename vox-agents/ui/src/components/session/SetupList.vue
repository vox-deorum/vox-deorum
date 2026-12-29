<script setup lang="ts">
/** The player's saved setups. Each one starts a new game. */

import { computed, onMounted, onUnmounted, ref } from 'vue';
import Button from 'primevue/button';
import Message from 'primevue/message';
import ProgressSpinner from 'primevue/progressspinner';
import Toolbar from 'primevue/toolbar';
import { gameOptions, watchGameOptions } from '@/stores/game-options';
import { describeGame, describePlayers } from '@/utils/session-summary';
import type { SessionConfigEntry } from '@/utils/types';

const props = defineProps<{
  setups: readonly SessionConfigEntry[];
  loading: boolean;
  error: string | null;
  /** Whether a game already runs or is starting. */
  busy: boolean;
}>();
defineEmits<{
  create: [];
  start: [setup: SessionConfigEntry];
  edit: [setup: SessionConfigEntry];
  duplicate: [setup: SessionConfigEntry];
  delete: [setup: SessionConfigEntry];
}>();

const createButton = ref<{ $el: HTMLElement } | null>(null);

/** Point a player who came to set up a game at New setup, beside the setups they already have. */
function focusCreate(): void {
  createButton.value?.$el.focus();
}
defineExpose({ focusCreate });

/** Setups in the order they were last played or changed. */
const sorted = computed(() => {
  /** When a setup was last of interest. */
  const time = ({ lastPlayed = '', updatedAt }: SessionConfigEntry): string => lastPlayed > updatedAt ? lastPlayed : updatedAt;
  return [...props.setups].sort((left, right) => time(right).localeCompare(time(left)) || left.name.localeCompare(right.name));
});

/** Say when a setup was last played, with the year only when it is another one. Games from before this was recorded are unknown. */
function played({ lastPlayed }: SessionConfigEntry): string {
  if (!lastPlayed) return '';
  const date = new Date(lastPlayed);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return `Last played ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year })}`;
}

// The summaries use the names of the player's game.
let releaseOptions: (() => void) | undefined;
onMounted(() => { releaseOptions = watchGameOptions(); });
onUnmounted(() => releaseOptions?.());
</script>

<template>
  <section class="panel-container h-auto" aria-labelledby="setups-title">
    <Toolbar>
      <template #start><h3 id="setups-title">Your setups</h3></template>
      <template #end><Button ref="createButton" label="New setup" icon="pi pi-plus" severity="secondary" @click="$emit('create')" /></template>
    </Toolbar>

    <div v-if="loading && setups.length === 0" class="table-loading"><ProgressSpinner /><span class="ml-2">Loading your setups...</span></div>
    <Message v-else-if="error" severity="error" :closable="false" class="m-3">{{ error }}</Message>
    <p v-else-if="setups.length === 0" class="setup-empty">No setups yet. Save one to start the same kind of game again.</p>
    <ul v-else class="setup-list">
      <li v-for="setup in sorted" :key="setup.filename">
        <div class="setup-facts">
          <h4>{{ setup.name }}</h4>
          <p>{{ describePlayers(setup) }}</p>
          <p class="text-muted">{{ describeGame(setup, gameOptions) }}</p>
          <p v-if="setup.lastPlayed" class="text-muted text-small">{{ played(setup) }}</p>
        </div>
        <div class="setup-actions">
          <Button label="Start" icon="pi pi-play" severity="secondary" :disabled="busy" :aria-label="`Start ${setup.name}`" @click="$emit('start', setup)" />
          <Button icon="pi pi-pencil" severity="secondary" text title="Edit" :aria-label="`Edit ${setup.name}`" @click="$emit('edit', setup)" />
          <Button icon="pi pi-copy" severity="secondary" text title="Duplicate" :aria-label="`Duplicate ${setup.name}`" @click="$emit('duplicate', setup)" />
          <Button icon="pi pi-trash" severity="danger" text title="Delete" :aria-label="`Delete ${setup.name}`" @click="$emit('delete', setup)" />
        </div>
      </li>
    </ul>
  </section>
</template>
