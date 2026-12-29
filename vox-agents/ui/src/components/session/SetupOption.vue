<script setup lang="ts">
/** One entry in the list of a setup's select, with what to know about it. */

import type { SelectOption } from '@/utils/types';

defineProps<{ option: SelectOption }>();
</script>

<template>
  <span>{{ option.label }}<span v-if="option.description" class="setup-note setup-note-inline">{{ option.description }}</span></span>
</template>
