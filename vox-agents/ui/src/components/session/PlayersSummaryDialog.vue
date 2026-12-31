<script setup lang="ts">
/**
 * PlayersSummaryDialog component - modal dialog for viewing all major players' in-game state
 * Polls the MCP server every 60 seconds while open
 * A civilization the person has not met stays blurred until they click its row
 */

import { ref, computed, watch, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import ProgressSpinner from 'primevue/progressspinner';
import { api } from '@/api/client';
import { activeSessions, startActiveSessionPolling } from '@/stores/telemetry';
import type { TelemetrySession } from '@/utils/types';
import { errorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';

// Props interface
interface Props {
  visible: boolean;
}

// Emits interface
interface Emits {
  (e: 'update:visible', value: boolean): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

const router = useRouter();

// State
const loading = ref(false);
const error = ref<string | null>(null);
const playersData = ref<Record<string, any>>({});
const assignments = ref<Record<number, { strategist: string; model?: string; configSlot: number }>>({});
const lastUpdated = ref<Date | null>(null);
/** Players the person has not met. Empty when they only watch. */
const unmet = ref<number[]>([]);
/** Unmet players the person chose to see. Kept only while the dialog is open. */
const revealed = ref(new Set<string>());
let gameID: string | undefined;
let loadCount = 0;
let pollInterval: number | null = null;
let releaseSessionPolling: (() => void) | null = null;

// Computed properties
const dialogVisible = computed({
  get: () => props.visible,
  set: (value: boolean) => emit('update:visible', value)
});

// Players by ID. A hidden one carries no data, so the page source does not give it away.
const sortedPlayers = computed(() => {
  const hidden = unmet.value.map(String);
  return [...new Set([...Object.keys(playersData.value), ...hidden])]
    .map(playerId => {
      const isUnmet = hidden.includes(playerId);
      const shown = !isUnmet || revealed.value.has(playerId);
      return { playerId, unmet: isUnmet, data: shown ? playersData.value[playerId] : undefined };
    })
    .sort((a, b) => parseInt(a.playerId) - parseInt(b.playerId));
});

/** What stands blurred in the columns of a hidden civilization. */
const hiddenColumns = [
  ['col-fixed-80', '000'], ['col-fixed-150', 'SOME ERA'], ['col-fixed-100', '0 / 00'], ['col-fixed-120', '000 (+00)'],
  ['col-fixed-150', '0000 (00/00)'], ['col-fixed-80', '00'], ['col-expand', 'Some policies: 0'],
] as const;

// Methods
/** Read the players, with the unmet ones only once the person chose to see one. Only the latest answer counts. */
async function loadPlayers() {
  const count = ++loadCount;
  loading.value = true;
  error.value = null;

  try {
    const response = await api.getPlayersSummary(revealed.value.size > 0);
    if (count !== loadCount) return;
    // In another game the same player IDs are other civilizations.
    if (response.gameID !== gameID) revealed.value.clear();
    gameID = response.gameID;
    unmet.value = response.unmet;
    playersData.value = response.players;
    assignments.value = response.assignments ?? {};
    lastUpdated.value = new Date();
  } catch (err) {
    if (count !== loadCount) return;
    logger.error('Error loading players:', err);
    error.value = errorMessage(err, 'Failed to load players');
  } finally {
    if (count === loadCount) loading.value = false;
  }
}

/** Show or hide an unmet civilization. */
function togglePlayer(playerId: string): void {
  if (revealed.value.delete(playerId)) return;
  revealed.value.add(playerId);
  if (!playersData.value[playerId]) void loadPlayers();
}

function closeDialog() {
  error.value = null;
}

function formatGold(gold: number | undefined, goldPerTurn: number | undefined): string {
  if (gold === undefined) return 'N/A';
  if (goldPerTurn === undefined) return gold.toString();
  const sign = goldPerTurn >= 0 ? '+' : '';
  return `${gold} (${sign}${goldPerTurn})`;
}

function formatMilitary(strength: number | undefined, units: number | undefined, supply: number | undefined): string {
  if (strength === undefined) return 'N/A';
  if (units === undefined || supply === undefined) return strength.toString();
  return `${strength} (${units}/${supply})`;
}

function formatPolicies(policyBranches: Record<string, string[]> | undefined): string {
  if (!policyBranches || Object.keys(policyBranches).length === 0) return 'None';

  return Object.entries(policyBranches)
    .map(([branch, policies]) => `${branch}: ${policies.length}`)
    .join(', ');
}

function formatEra(era: string | undefined): string {
  if (!era) return 'N/A';
  // Remove ERA_ prefix if present
  return era.replace(/^ERA_/, '');
}

// Precomputed tooltip map keyed by player ID string
const assignmentTooltips = computed(() => {
  const map: Record<string, string> = {};
  for (const [pid, assignment] of Object.entries(assignments.value)) {
    const model = assignment.model?.split('/').pop() ?? '';
    const label = model ? `${model} / ${assignment.strategist}` : assignment.strategist;
    map[pid] = `Slot ${assignment.configSlot}: ${label}`;
  }
  return map;
});

const sessionsByPlayer = computed(() => {
  const sessions: Record<string, TelemetrySession[]> = {};
  for (const session of activeSessions.value) {
    if (session.playerID) {
      (sessions[session.playerID] ??= []).push(session);
    }
  }
  return sessions;
});

function getPrimarySession(playerId: string): TelemetrySession | undefined {
  return sessionsByPlayer.value[playerId]?.[0];
}

function navigateToSession(sessionId: string) {
  dialogVisible.value = false;
  router.push({ name: 'telemetry-session', params: { sessionId } });
}

function formatLastUpdated(): string {
  if (!lastUpdated.value) return '';
  const now = new Date();
  const diff = Math.floor((now.getTime() - lastUpdated.value.getTime()) / 1000);
  if (diff < 5) return 'Just now';
  if (diff < 60) return `${diff}s ago`;
  const minutes = Math.floor(diff / 60);
  return `${minutes}m ago`;
}

/** Stop the dialog's refresh interval and the shared telemetry polling. */
function stopPolling(): void {
  releaseSessionPolling?.();
  releaseSessionPolling = null;
  if (pollInterval !== null) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

// Start polling when dialog opens
watch(dialogVisible, (visible) => {
  if (visible) {
    loadPlayers();
    releaseSessionPolling = startActiveSessionPolling();

    // Poll every 60 seconds
    pollInterval = window.setInterval(() => {
      loadPlayers();
    }, 60000);
  } else {
    stopPolling();
    revealed.value.clear();
  }
});

// Cleanup on unmount
onUnmounted(stopPolling);
</script>

<template>
  <Dialog
    v-model:visible="dialogVisible"
    modal
    :closable="true"
    :dismissableMask="true"
    :style="{ width: 'min(80rem, 95vw)' }"
    @hide="closeDialog"
  >
    <template #header>
      <div class="header-content">
        <h2>Players Summary</h2>
        <span v-if="lastUpdated" class="last-updated">{{ formatLastUpdated() }}</span>
      </div>
    </template>

    <!-- Loading State -->
    <div v-if="loading && sortedPlayers.length === 0" class="loading-container">
      <ProgressSpinner />
      <p>Loading players...</p>
    </div>

    <!-- Error State -->
    <div v-else-if="error" class="error-container">
      <i class="pi pi-exclamation-triangle"></i>
      <p>{{ error }}</p>
      <Button label="Retry" severity="secondary" @click="loadPlayers" />
    </div>

    <!-- Players Table -->
    <div v-else class="table-scroll"><div class="data-table players-table">
      <!-- Header row -->
      <div class="table-header">
        <div class="col-fixed-150">Civilization</div>
        <div class="col-fixed-80">Score</div>
        <div class="col-fixed-150">Era</div>
        <div class="col-fixed-100">Cities / Pop</div>
        <div class="col-fixed-120">Gold</div>
        <div class="col-fixed-150">Military</div>
        <div class="col-fixed-80">Techs</div>
        <div class="col-expand">Policies</div>
      </div>

      <!-- Table body -->
      <div class="table-body">
        <div v-if="sortedPlayers.length === 0" class="table-empty">
          <i class="pi pi-inbox"></i>
          <p>No players found</p>
        </div>
        <div
          v-for="{ playerId, unmet: isUnmet, data } in sortedPlayers"
          :key="playerId"
          class="table-row"
          :class="{ clickable: !data }"
          @click="data || togglePlayer(playerId)"
        >
          <div class="col-fixed-150" v-tooltip.top="data && assignmentTooltips[playerId]">
            <div class="player-heading">
              <span>{{ playerId }}: <template v-if="data">{{ data.Civilization || 'Unknown' }}</template><span v-else class="player-hidden" aria-hidden="true">Somewhere</span></span>
              <a
                v-if="data && getPrimarySession(playerId)"
                class="telemetry-link"
                @click.prevent="navigateToSession(getPrimarySession(playerId)!.sessionId)"
                href="#"
              ><i class="pi pi-chart-line"></i></a>
              <button
                v-if="isUnmet"
                type="button"
                class="player-toggle"
                :aria-label="data ? `Hide ${data.Civilization}` : `Player ${playerId}, not met yet. Show who it is.`"
                @click.stop="togglePlayer(playerId)"
              ><i :class="data ? 'pi pi-eye-slash' : revealed.has(playerId) ? 'pi pi-spin pi-spinner' : 'pi pi-eye'" aria-hidden="true"></i></button>
            </div>
          </div>
          <template v-if="data">
            <div class="col-fixed-80">{{ data.Score ?? 'N/A' }}</div>
            <div class="col-fixed-150">{{ formatEra(data.Era) }}</div>
            <div class="col-fixed-100">{{ data.Cities ?? 0 }} / {{ data.Population ?? 0 }}</div>
            <div class="col-fixed-120">{{ formatGold(data.Gold, data.GoldPerTurn) }}</div>
            <div class="col-fixed-150">{{ formatMilitary(data.MilitaryStrength, data.MilitaryUnits, data.MilitarySupply) }}</div>
            <div class="col-fixed-80">{{ data.Technologies ?? 0 }}</div>
            <div class="col-expand">{{ formatPolicies(data.PolicyBranches) }}</div>
          </template>
          <!-- The same placeholders for everyone -->
          <template v-else>
            <div v-for="[column, text] in hiddenColumns" :key="column + text" :class="column" aria-hidden="true"><span class="player-hidden">{{ text }}</span></div>
          </template>
        </div>
      </div>
    </div></div>
  </Dialog>
</template>

<style scoped>
.header-content {
  display: flex;
  align-items: center;
  gap: 1rem;
  width: 100%;
}

.header-content h2 {
  margin: 0;
  flex: 1;
}

.last-updated {
  margin-right: 0.75rem;
  font-size: 0.875rem;
  color: var(--p-text-muted-color);
  font-weight: normal;
}

.table-scroll .players-table {
  min-width: 68rem;
}

.player-heading {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.telemetry-link {
  font-size: 0.875rem;
  color: var(--p-text-muted-color);
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}

.telemetry-link:hover,
.player-toggle:hover {
  color: var(--p-primary-color);
}

.player-hidden {
  filter: blur(6px);
  user-select: none;
}

.player-toggle {
  display: inline-flex;
  padding: 0.25rem;
  border: 0;
  background: transparent;
  color: var(--p-text-muted-color);
  cursor: pointer;
}

.player-toggle:focus-visible {
  outline: 2px solid var(--p-primary-color);
}
</style>
