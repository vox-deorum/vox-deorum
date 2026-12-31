<script setup lang="ts">
import Button from 'primevue/button';
import SessionListPanel from '../shared/SessionListPanel.vue';
import type { TelemetrySession } from '@/utils/types';

/** The live contexts of the running games. */
defineProps<{ sessions: TelemetrySession[] }>();

const emit = defineEmits<{
  'session-selected': [sessionId: string];
}>();
</script>

<template>
  <SessionListPanel
    title="Active Games"
    :count="sessions.length"
    empty-message="No active game sessions available"
    empty-icon="pi pi-info-circle"
    count-severity="success"
  >
    <template #header>
        <div class="col-expand">Game ID</div>
        <div class="col-fixed-80">Player</div>
        <div class="col-fixed-100">Actions</div>
    </template>

    <div v-for="session in sessions" :key="session.sessionId"
         class="table-row clickable"
         @click="emit('session-selected', session.sessionId)">
      <div class="col-expand">
        {{ session.gameID || '-' }}
      </div>
      <div class="col-fixed-80">
        {{ session.playerID || '-' }}
      </div>
      <div class="col-fixed-100">
        <Button label="View" icon="pi pi-chart-line" text size="small"
                @click.stop="emit('session-selected', session.sessionId)" />
      </div>
    </div>
  </SessionListPanel>
</template>
