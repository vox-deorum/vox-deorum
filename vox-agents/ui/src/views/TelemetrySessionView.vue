<script setup lang="ts">
/**
 * TelemetrySessionView - View spans from a telemetry session
 * Shows session spans with support for streaming and auto-scrolling
 */

import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import NewChatDialog from '@/components/chat/launch/NewChatDialog.vue';
import TelemetrySpanPage from '@/components/telemetry/TelemetrySpanPage.vue';
import { useTelemetrySpanPage } from '@/composables/useTelemetrySpanPage';
import { api } from '@/api/client';

const route = useRoute();
const router = useRouter();

const streamCleanup = ref<(() => void) | null>(null);
const isStreaming = computed(() => !!streamCleanup.value);

const showNewChat = ref(false);

const sessionId = computed(() => route.params.sessionId as string);

const { loading, error, spans, rootSpan, load, mergeSpans } = useTelemetrySpanPage(
  async () => (await api.getSessionSpans(sessionId.value)).spans,
  (loadedSpans) => loadedSpans[loadedSpans.length - 1] ?? null,
  'Failed to load session spans',
  { preserveExistingOnLoad: true }
);

/**
 * Load spans for the session
 */
async function loadSessionSpans() {
  if (await load()) startStreaming();
}

/**
 * Start streaming new spans via SSE
 */
function startStreaming() {
  if (streamCleanup.value) return;

  streamCleanup.value = api.streamSessionSpans(
    sessionId.value,
    mergeSpans,
    stopStreaming
  );
}

/**
 * Stop streaming spans
 */
function stopStreaming() {
  streamCleanup.value?.();
  streamCleanup.value = null;
}

onMounted(loadSessionSpans);
onUnmounted(stopStreaming);
</script>

<template>
  <div class="telemetry-session-view page-dense">
    <TelemetrySpanPage
      :title="`Session ${sessionId}`"
      :loading="loading"
      loading-message="Loading session spans..."
      :error="error"
      :spans="spans"
      :root-span="rootSpan"
      empty-message="No spans found for this session"
      show-empty-state
      retain-content-while-loading
      :is-streaming="isStreaming"
      @back="router.push({ name: 'telemetry' })"
    >
      <template #status>
        <Tag v-if="isStreaming" severity="info" class="streaming-tag">
          <i class="pi pi-spin pi-spinner mr-1"></i>
          Streaming
        </Tag>
      </template>
      <template #controls>
        <Button
          icon="pi pi-comment"
          @click="showNewChat = true"
          label="Chat"
          size="small"
          class="mr-1"
        />
        <Button
          :icon="isStreaming ? 'pi pi-pause' : 'pi pi-play'"
          @click="isStreaming ? stopStreaming() : startStreaming()"
          :label="isStreaming ? 'Pause' : 'Resume'"
          severity="secondary"
          size="small"
          class="mr-1"
        />
        <Button
          icon="pi pi-refresh"
          @click="loadSessionSpans"
          label="Refresh"
          severity="secondary"
          size="small"
          :loading="loading"
        />
      </template>
    </TelemetrySpanPage>

    <NewChatDialog v-model:visible="showNewChat" :context-id="sessionId" />
  </div>
</template>

<style scoped>
.streaming-tag {
  animation: pulse 2s infinite;
}
</style>
