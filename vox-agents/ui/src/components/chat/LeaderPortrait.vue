<!--
Component: LeaderPortrait
Purpose: A leader's round portrait. The portal has no leader art, so the civilization's initial stands in.
-->
<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  /** Civilization name, for example "The Huns". */
  name?: string;
  /** Shows an icon instead of the initial, for example "pi-eye". */
  icon?: string;
}>();

/** First letter of the civilization, without a leading article. */
const initial = computed(() => props.name?.replace(/^The /, '').charAt(0) ?? '');
</script>

<template>
  <span class="leader-portrait" aria-hidden="true">
    <i v-if="icon" :class="['pi', icon]"></i>
    <template v-else>{{ initial }}</template>
  </span>
</template>

<style scoped>
.leader-portrait {
  flex: none;
  display: grid;
  place-items: center;
  width: var(--portrait-size, 2.5rem);
  height: var(--portrait-size, 2.5rem);
  border: 2px solid var(--p-primary-color);
  border-radius: 50%;
  background: color-mix(in srgb, var(--p-primary-color) 14%, var(--p-content-background));
  font: 600 calc(var(--portrait-size, 2.5rem) * 0.5) / 1 var(--vd-font-title);
}

.leader-portrait .pi {
  font-size: calc(var(--portrait-size, 2.5rem) * 0.42);
}
</style>
