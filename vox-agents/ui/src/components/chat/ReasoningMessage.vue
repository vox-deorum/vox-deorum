<template>
  <div class="collapsible">
    <button type="button" class="collapsible-header" :aria-expanded="isExpanded" @click="isExpanded = !isExpanded">
      <i :class="isExpanded ? 'pi pi-chevron-down' : 'pi pi-chevron-right'"></i>
      <span>Reasoning</span>
    </button>
    <div v-if="isExpanded" class="collapsible-content whitespace-pre">
      {{ content }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';

defineProps<{ content: string }>();

const isExpanded = ref(false);
</script>
