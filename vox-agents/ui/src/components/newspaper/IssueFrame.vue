<!--
Component: IssueFrame
Purpose: One issue, drawn by the newspaper's own reader page. The reader tells when it is ready or wants to close.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import Button from 'primevue/button';
import { issuePageUrl, type PaperRef } from '@/api/client';

const props = defineProps<{ paper: PaperRef; issueId: string }>();
const emit = defineEmits<{ close: [] }>();

const frame = ref<HTMLIFrameElement | null>(null);
const error = ref('');
const url = computed(() => issuePageUrl(props.paper, props.issueId));

/** Follow the messages of this frame and of no other window. */
function hear({ origin, source, data }: MessageEvent): void {
  if (origin !== window.location.origin || !frame.value || source !== frame.value.contentWindow) return;
  if (data?.type === 'newspaper-close') emit('close');
  else if (data?.type === 'newspaper-ready') frame.value.focus();
  else if (data?.type === 'newspaper-error') error.value = String(data.message);
}

onMounted(() => window.addEventListener('message', hear));
onUnmounted(() => window.removeEventListener('message', hear));
</script>

<template>
  <div v-if="error" class="error-container" role="alert">
    <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
    <p>{{ error }}</p>
    <Button label="Try again" severity="secondary" @click="error = ''" />
  </div>
  <iframe v-else ref="frame" class="paper-frame" :src="url" title="Newspaper issue"></iframe>
</template>
