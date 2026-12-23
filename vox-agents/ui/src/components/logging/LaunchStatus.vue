<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import Dialog from 'primevue/dialog';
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
const confirming = ref(false);
const alsoClose = ref(true);
const problem = ref('');
const outcome = ref('');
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

/** Refresh file listings on a new failure. Never carry a confirmation into a different game. */
function update(next: DebugLaunch) {
  if (launch.value?.target !== next.target || next.exiting) confirming.value = false;
  if (next.failure && launch.value && next.failure.reason !== launch.value.failure?.reason) emit('refresh');
  if (next.exiting) emit('exiting');
  launch.value = next;
  offline.value = false;
}

/** Discard a read started before a retry or exit took effect. */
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

/** Start each desktop confirmation with the default checked. */
function askExit() {
  problem.value = '';
  alsoClose.value = true;
  if (launch.value?.game === 'none') void exit();
  else confirming.value = true;
}

/** Acknowledge the request without claiming that Windows closed the game. */
async function exit() {
  const current = launch.value;
  if (!current || busy.value) return;
  busy.value = true;
  problem.value = '';
  const closeDesktop = current.game === 'desktop' && alsoClose.value;
  try {
    await api.exitLaunch({ target: current.target, confirmed: confirming.value, closeDesktop });
    outcome.value = closeDesktop ? 'Close requested for Civilization V. Check the game window.'
      : current.game === 'desktop' ? 'Civilization V was left running.'
      : current.game === 'headless' ? 'The headless game closes with this launch.' : '';
    update({ ...current, exiting: true });
  } catch (error) {
    problem.value = errorMessage(error);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="launch?.exiting" class="panel-container h-auto p-3" role="status">
    <h2>{{ offline ? 'Dashboard offline' : 'Exiting Vox Deorum…' }}</h2>
    {{ outcome }}
    <p v-if="offline">You can close this tab. Check the console for shutdown details.</p>
  </div>
  <div v-else-if="offline" class="error-container" role="alert">Cannot reach Vox Deorum. Check the console.</div>
  <div v-else-if="!launch" class="loading-container">Reading service status…</div>
  <section v-else class="panel-container h-auto p-3 gap-2">
    <div class="flex align-items-center justify-content-between flex-wrap gap-2">
      <div>
        <h2 class="mb-0">{{ heading }}</h2>
        <span>{{ launch.dashboard }}</span>
      </div>
      <Button label="Exit Vox Deorum" size="small" severity="danger" outlined :disabled="busy" @click="askExit" />
    </div>
    <div class="services" role="status">
      <div><strong>Dashboard</strong> <Tag severity="success" value="Ready" /></div>
      <div><strong>Bridge</strong> <Tag :severity="severity(launch.bridge)" :value="service(launch.bridge)" /></div>
      <div><strong>MCP</strong> <Tag :severity="severity(launch.mcp)" :value="service(launch.mcp)" /></div>
    </div>
    <Message v-if="launch.ownerUrl" severity="info">
      Another dashboard controls Civilization V. Open <a :href="launch.ownerUrl">{{ launch.ownerUrl }}</a> to manage that game.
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
    <Message v-if="problem && !confirming" severity="error">{{ problem }}</Message>
    <span class="text-sm text-color-secondary">Closing this tab leaves Vox Deorum running.</span>
    <Dialog v-model:visible="confirming" modal header="Exit Vox Deorum?" :closable="!busy" :closeOnEscape="!busy"
      :style="{ width: '29rem', maxWidth: '95vw' }">
      <p>{{ heading }}</p>
      <p class="my-2">{{ launch.game === 'headless' ? 'Your headless game will close.' : 'This stops AI control.' }} Other launches keep running.</p>
      <template v-if="launch.game === 'desktop'">
        <div class="flex align-items-center gap-2">
          <Checkbox v-model="alsoClose" inputId="close-game" binary :disabled="busy" />
          <label for="close-game">Also close Civilization V</label>
        </div>
        <p class="mt-2">Save your progress before closing the game.</p>
      </template>
      <Message v-if="problem" severity="error">{{ problem }}</Message>
      <template #footer>
        <Button label="Cancel" severity="secondary" autofocus :disabled="busy" @click="confirming = false" />
        <Button label="Exit Vox Deorum" severity="danger" :loading="busy" @click="exit" />
      </template>
    </Dialog>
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
