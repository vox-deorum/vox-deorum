<script setup lang="ts">
/** The hex map behind the top of the Play page, with one lit territory for each player. It is decorative. */

import { computed } from 'vue';
import { layOutPlayers, mapLand, mapSize, type MapLead } from '@/presentation/player-map';

const props = defineProps<{
  /** What the map belongs to. The same name always gives the same map. */
  name: string;
  /** Whether a person plays. */
  person: boolean;
  llm: number;
  vp: number;
  /** Whether the players wait, because no game runs yet or it is paused. */
  dimmed?: boolean;
}>();

const territories = computed(() => layOutPlayers(props.name, [
  ...(props.person ? ['you' as const] : []), ...Array<MapLead>(props.llm).fill('llm'), ...Array<MapLead>(props.vp).fill('vp'),
]));
</script>

<template>
  <div class="player-map" :class="{ dimmed }" aria-hidden="true">
    <svg :viewBox="`0 0 ${mapSize.width} ${mapSize.height}`">
      <path v-for="(shade, index) in mapLand.shades" :key="index" class="map-land" :class="`map-land-${index}`" :d="shade" />
      <path class="map-grid" :d="mapLand.grid" />
      <g v-for="(territory, index) in territories" :key="`${name} ${index}`" class="map-player" :class="territory.lead" :style="{ '--order': index }">
        <path class="map-claim" :d="territory.land" />
        <path class="map-border" :d="territory.border" />
        <polygon class="map-seat" :points="territory.seat" />
        <text v-if="territory.lead === 'you'" class="map-person" :x="territory.center[0]" :y="territory.center[1]">&#xe939;</text>
      </g>
    </svg>
  </div>
</template>
