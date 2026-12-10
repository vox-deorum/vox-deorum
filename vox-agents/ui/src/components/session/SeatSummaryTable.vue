<script setup lang="ts">
/** Read-only seat summary shared by guided setup and saved configurations. */

import { computed } from 'vue';
import type { SeatRow } from '@/utils/session-summary';

const props = defineProps<{
  seatRows: readonly SeatRow[];
  ariaLabel: string;
}>();

/** Style and model only apply when an agentic civilization is present. */
const showAgentColumns = computed(() => props.seatRows.some(row => row.role === 'Agentic AI'));
</script>

<template>
  <div class="table-seat-summary-scroll">
    <div class="table-seat-summary" :class="{ 'table-seat-summary-basic': !showAgentColumns }" role="table" :aria-label="ariaLabel">
      <div class="table-seat-summary-header" role="row">
        <span role="columnheader">Seat</span>
        <span role="columnheader">Plays as</span>
        <template v-if="showAgentColumns">
          <span role="columnheader">Style</span>
          <span role="columnheader">Thinks with</span>
        </template>
      </div>
      <div v-for="seatRow in seatRows" :key="seatRow.seats" class="table-seat-summary-row" role="row">
        <span role="cell">{{ seatRow.seats }}</span>
        <span role="cell">{{ seatRow.role }}</span>
        <template v-if="showAgentColumns">
          <span role="cell">{{ seatRow.style }}</span>
          <span role="cell">{{ seatRow.model }}</span>
        </template>
      </div>
    </div>
  </div>
</template>
