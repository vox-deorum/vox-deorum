<script setup lang="ts">
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import Toolbar from 'primevue/toolbar';
import type { TelemetrySession } from '@/utils/types';

/** The live contexts of the running games. */
defineProps<{ sessions: TelemetrySession[] }>();

const emit = defineEmits<{
  'session-selected': [sessionId: string];
}>();
</script>

<template>
  <div class="panel-container">
    <Toolbar>
      <template #start>
        <h3 class="m-0">Active Games</h3>
        <Tag v-if="sessions.length > 0" :value="sessions.length" severity="success" class="ml-2" />
      </template>
    </Toolbar>

    <div v-if="sessions.length === 0" class="table-empty">
      <i class="pi pi-info-circle"></i>
      <p>No active game sessions available</p>
    </div>

    <div v-else class="table-scroll">
      <div class="data-table" style="min-width: 0">
        <div class="table-header">
          <div class="col-expand">Game ID</div>
          <div class="col-fixed-80">Player</div>
          <div class="col-fixed-100">Actions</div>
        </div>
        <div class="table-body">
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
        </div>
      </div>
    </div>
  </div>
</template>
