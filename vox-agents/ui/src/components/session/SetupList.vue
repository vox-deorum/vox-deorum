<script setup lang="ts">
/** The player's saved setups, and the ways to play each one. */

import { computed, onMounted, onUnmounted } from 'vue';
import Button from 'primevue/button';
import Message from 'primevue/message';
import ProgressSpinner from 'primevue/progressspinner';
import Tag from 'primevue/tag';
import Toolbar from 'primevue/toolbar';
import { gameOptions, watchGameOptions } from '@/stores/game-options';
import type { PlayWay } from '@/utils/play-style';
import { describeGame, describePlayers, isWatchOnly } from '@/utils/session-summary';
import type { SessionConfigEntry } from '@/utils/types';

const props = defineProps<{
  setups: readonly SessionConfigEntry[];
  loading: boolean;
  error: string | null;
  /** Whether a start is on its way. */
  busy: boolean;
  /** Whether a game runs, so no other can start. */
  playing: boolean;
  /** The ID of the setup the running game uses. */
  used?: string;
  /** The ID of the setup the running game was switched to. */
  next?: string;
}>();
defineEmits<{
  play: [setup: SessionConfigEntry, way: PlayWay];
  edit: [setup: SessionConfigEntry];
  duplicate: [setup: SessionConfigEntry];
  delete: [setup: SessionConfigEntry];
}>();

/** Whether the running game needs this setup, so it cannot be deleted. */
function inUse({ id }: SessionConfigEntry): boolean {
  return props.playing && id !== undefined && (id === props.used || id === props.next);
}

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
    </Toolbar>

    <div v-if="loading && setups.length === 0" class="table-loading"><ProgressSpinner /><span class="ml-2">Loading your setups...</span></div>
    <Message v-else-if="error" severity="error" :closable="false" class="m-3">{{ error }}</Message>
    <p v-else-if="setups.length === 0" class="setup-empty">No setups yet. Make one to start playing.</p>
    <ul v-else class="setup-list">
      <li v-for="setup in sorted" :key="setup.filename">
        <div class="setup-facts">
          <h4>
            {{ setup.name }}
            <Tag v-if="playing && setup.id !== undefined && setup.id === used" severity="success" value="Playing" />
            <Tag v-if="isWatchOnly(setup)" severity="secondary" value="Watch only" />
          </h4>
          <p>{{ describePlayers(setup) }}</p>
          <p class="text-muted">{{ describeGame(setup, gameOptions) }}</p>
          <p v-if="setup.lastPlayed" class="text-muted text-small">{{ played(setup) }}</p>
        </div>
        <div class="setup-actions">
          <template v-if="!playing">
            <Button
              :label="isWatchOnly(setup) ? 'Watch a new game' : 'New game'" icon="pi pi-play" severity="secondary" :disabled="busy"
              :aria-label="`${isWatchOnly(setup) ? 'Watch a new game' : 'New game'} with ${setup.name}`" @click="$emit('play', setup, 'new')"
            />
            <Button v-if="!setup.autoPlay" label="Open Civ V" icon="pi pi-external-link" severity="secondary" :disabled="busy" :aria-label="`Open Civ V with ${setup.name}`" @click="$emit('play', setup, 'open')" />
          </template>
          <Button icon="pi pi-pencil" severity="secondary" text title="Edit" :aria-label="`Edit ${setup.name}`" @click="$emit('edit', setup)" />
          <Button icon="pi pi-copy" severity="secondary" text title="Duplicate" :aria-label="`Duplicate ${setup.name}`" @click="$emit('duplicate', setup)" />
          <Button icon="pi pi-trash" severity="danger" text title="Delete" :disabled="inUse(setup)" :aria-label="`Delete ${setup.name}`" @click="$emit('delete', setup)" />
        </div>
      </li>
    </ul>
  </section>
</template>
