<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import Button from 'primevue/button';
import Message from 'primevue/message';
import Tag from 'primevue/tag';
import { api } from '@/api/client';
import type { DebugLaunch, DebugService } from '@/utils/types';
import { errorMessage } from '@/utils/errors';
import { createPoller, shareInFlight } from '@/utils/polling';

const emit = defineEmits<{ exiting: []; refresh: [] }>();
const launch = ref<DebugLaunch>();
const offline = ref(false);
const busy = ref(false);
const problem = ref('');
const gameLabels = { desktop: 'Desktop game', headless: 'Headless game', session: 'Active session', none: 'No active game' };
const restarting = computed(() => launch.value?.bridge === 'Restarting' ? 'Bridge'
  : launch.value?.mcp === 'Restarting' ? 'MCP' : undefined);
const heading = computed(() => {
  const value = launch.value;
  if (!value) return '';
  return [gameLabels[value.game], value.name, value.turn != null ? 'Turn ' + value.turn : '',
    value.verifyingGame ? 'AI decisions on hold' : value.paused ? 'Paused' : ''].filter(Boolean).join(' · ');
});

/** Only show ports for initialized listeners. */
function service(value: DebugService) {
  return typeof value === 'number' ? 'Ready · ' + value : value;
}

/** Distinguish failures from automatic recovery and idle services. */
function severity(value: DebugService) {
  if (typeof value === 'number') return 'success';
  if (value === 'Stopped' || value === 'Startup failed') return 'danger';
  if (value === 'Starting' || value === 'Restarting') return 'warn';
  return 'secondary';
}

/** Refresh file listings on a new failure. */
function update(next: DebugLaunch) {
  if (next.failure && launch.value && next.failure.reason !== launch.value.failure?.reason) emit('refresh');
  if (next.exiting) emit('exiting');
  launch.value = next;
  offline.value = false;
}

/** Discard a read started before a retry took effect. */
const poll = shareInFlight(async () => {
  if (busy.value) return;
  const prior = launch.value;
  try {
    const next = await api.getLaunch();
    if (busy.value || prior !== launch.value) return;
    if (prior?.exiting && !next.exiting) offline.value = true;
    else update(next);
  } catch {
    if (!busy.value && prior === launch.value) offline.value = true;
  }
  if (offline.value && launch.value?.exiting) timer.stop();
});
const timer = createPoller(poll, 2000);
let release: (() => void) | undefined;
onMounted(() => { release = timer.acquire(); void poll(); });
onUnmounted(() => release?.());

/** Only offer a manual retry when automatic recovery ran out. */
async function retry() {
  if (!launch.value?.retry || busy.value) return;
  busy.value = true;
  problem.value = '';
  try {
    update(await api.retryService(launch.value));
  } catch (error) {
    problem.value = errorMessage(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="launch?.exiting" class="panel-container h-auto p-3" role="status">
    <h2>{{ offline ? 'Portal offline' : 'Exiting Vox Deorum…' }}</h2>
    <p v-if="offline">You can close this tab. Check the console for shutdown details.</p>
  </div>
  <div v-else-if="offline" class="error-container" role="alert">Cannot reach Vox Deorum. Check the console.</div>
  <div v-else-if="!launch" class="loading-container">Reading service status…</div>
  <section v-else class="panel-container h-auto p-3 gap-2">
    <div>
      <h2 class="mb-0">{{ heading }}</h2>
      <span>{{ launch.portal }}</span>
    </div>
    <div class="services" role="status">
      <div><strong>Portal</strong> <Tag severity="success" value="Ready" /></div>
      <div><strong>Bridge</strong> <Tag :severity="severity(launch.bridge)" :value="service(launch.bridge)" /></div>
      <div><strong>MCP</strong> <Tag :severity="severity(launch.mcp)" :value="service(launch.mcp)" /></div>
    </div>
    <Message v-if="launch.ownerUrl" severity="info">
      Another portal controls Civilization V. Open <a :href="launch.ownerUrl">{{ launch.ownerUrl }}</a> to manage that game.
    </Message>
    <Message v-else-if="launch.failure" severity="warn">
      <div class="flex flex-wrap align-items-center gap-2">
        <div class="flex-auto">
          <strong>{{ launch.failure.reason }}</strong> {{ launch.failure.remedy }} Use Download all for diagnostics.
        </div>
        <Button v-if="launch.retry" :label="'Retry ' + launch.retry" size="small" :loading="busy" @click="retry" />
        <Button label="Report on GitHub" as="a" :href="launch.failure.issue" target="_blank" rel="noopener noreferrer"
          icon="pi pi-external-link" size="small" outlined />
      </div>
    </Message>
    <Message v-else-if="restarting" severity="info">
      Restarting {{ restarting }}. <span v-if="launch.verifyingGame">AI decisions remain on hold.</span>
    </Message>
    <Message v-else-if="launch.verifyingGame" severity="info">Checking the game, turn and player before resuming decisions.</Message>
    <Message v-if="problem" severity="error">{{ problem }}</Message>
    <span class="text-sm text-color-secondary">Closing this tab leaves Vox Deorum running.</span>
  </section>
</template>

<style scoped>
section { overflow-wrap: anywhere; flex-shrink: 0; }
.loading-container, .error-container { min-height: 0; padding: 1rem; }
.services { display: grid; grid-template-columns: repeat(3, 1fr); gap: .5rem; border-top: 1px solid var(--p-content-border-color); padding-top: .5rem; }
.services div { display: flex; align-items: center; }
.services strong { margin-right: .5rem; }
@media (max-width: 640px) {
  .services { grid-template-columns: 1fr; gap: .25rem; }
  .services div { justify-content: space-between; }
}
</style>
