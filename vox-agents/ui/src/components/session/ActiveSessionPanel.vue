<script setup lang="ts">
import { computed } from 'vue';
import Button from 'primevue/button';
import Message from 'primevue/message';
import Tag from 'primevue/tag';
import Toolbar from 'primevue/toolbar';
import type { SessionStatus } from '@/utils/types';

const props = defineProps<{
  session: SessionStatus;
  loading: boolean;
}>();

defineEmits<{
  viewPlayers: [];
  togglePause: [];
  stop: [];
}>();

/** Whether pause or resume is available for the current session state. */
const canTogglePause = computed(() => {
  return props.session.state === 'running' || props.session.state === 'recovering';
});

/** How the player left the game, while the session waits for the next one. Quitting Civ V ends the session instead. */
const waitingAfter = computed(() => {
  const { state, playerLeft } = props.session;
  const waits = state === 'starting' || state === 'running' || state === 'recovering';
  return waits && playerLeft !== 'quit' ? playerLeft : undefined;
});

/** Map the session state to a PrimeVue severity. */
const stateSeverity = computed(() => {
  if (waitingAfter.value) return 'info';
  switch (props.session.state) {
    case 'starting': return 'info';
    case 'running': return 'success';
    case 'recovering':
    case 'stopping': return 'warn';
    case 'error': return 'danger';
    default: return undefined;
  }
});

/** Show the state in words, such as Running, or where the player is between two games. */
const stateLabel = computed(() => {
  if (waitingAfter.value) return waitingAfter.value === 'menu' ? 'At the main menu' : 'Loading a game';
  return props.session.state.charAt(0).toUpperCase() + props.session.state.slice(1);
});

/** Format the time elapsed since the session started. */
const elapsedTime = computed(() => {
  if (!props.session.startTime) return '';

  const start = new Date(props.session.startTime);
  const elapsed = Math.floor((Date.now() - start.getTime()) / 1000);
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor((elapsed % 3600) / 60);
  const seconds = elapsed % 60;

  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
});
</script>

<template>
  <div class="panel-container mb-3">
    <Toolbar>
      <template #start>
        <h3>Active Session</h3>
        <Tag class="ml-2" :severity="stateSeverity" :value="stateLabel" />
        <Tag v-if="session.paused" class="ml-2" severity="warn" icon="pi pi-pause" value="Paused" />
      </template>
      <template #end>
        <div class="flex flex-wrap gap-2">
          <Button
            label="View Players"
            icon="pi pi-users"
            severity="secondary"
            :disabled="loading"
            @click="$emit('viewPlayers')"
          />
          <Button
            :label="session.paused ? 'Resume' : 'Pause'"
            :icon="session.paused ? 'pi pi-play' : 'pi pi-pause'"
            severity="secondary"
            :disabled="!canTogglePause"
            :loading="loading"
            @click="$emit('togglePause')"
          />
          <Button
            label="Stop Session"
            icon="pi pi-stop"
            severity="danger"
            :loading="loading"
            @click="$emit('stop')"
          />
        </div>
      </template>
    </Toolbar>

    <Message v-if="waitingAfter === 'menu'" severity="info" :closable="false" class="mx-3 mb-3">
      Start or load a game in Civ V to continue this session.
    </Message>

    <Message v-if="session.error" severity="error" :closable="false" class="mx-3 mb-3">
      <strong>Error</strong> {{ session.error }}
    </Message>

    <dl class="panel-facts">
      <div v-if="session.config.name">
        <dt>Setup</dt>
        <dd>{{ session.config.name }}</dd>
      </div>
      <div>
        <dt>Session ID</dt>
        <dd>{{ session.id }}</dd>
      </div>
      <div v-if="session.gameID">
        <dt>Game ID</dt>
        <dd>{{ session.gameID }}</dd>
      </div>
      <div v-if="session.turn !== undefined">
        <dt>Current Turn</dt>
        <dd>{{ session.turn }}</dd>
      </div>
      <div v-if="elapsedTime">
        <dt>Duration</dt>
        <dd>{{ elapsedTime }}</dd>
      </div>
      <div>
        <dt>Observe</dt>
        <dd>
          <i :class="session.config.autoPlay ? 'pi pi-check' : 'pi pi-times'"></i>
          {{ session.config.autoPlay ? 'Yes' : 'No' }}
        </dd>
      </div>
      <div>
        <dt>Game Mode</dt>
        <dd>{{ session.config.gameMode }}</dd>
      </div>
      <div v-if="session.config.repetition">
        <dt>Repetitions</dt>
        <dd>{{ session.config.repetition }}</dd>
      </div>
    </dl>
  </div>
</template>
