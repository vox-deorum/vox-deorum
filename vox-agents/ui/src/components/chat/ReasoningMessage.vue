<template>
  <div class="collapsible">
    <button type="button" class="collapsible-header" :aria-expanded="isExpanded" @click="isExpanded = !isExpanded">
      <i :class="isExpanded ? 'pi pi-chevron-down' : 'pi pi-chevron-right'"></i>
      <span class="font-semibold">Reasoning</span>
      <span v-if="!isExpanded" class="collapsible-preview">
        {{ content.substring(0, 100) }}{{ content.length > 100 ? '...' : '' }}
      </span>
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

<style scoped>
.collapsible-preview {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
