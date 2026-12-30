<script setup lang="ts">
/** The Play page: the running game, and the saved setups with the ways to play each one. */

import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Button from 'primevue/button';
import Message from 'primevue/message';
import { useConfirm } from 'primevue/useconfirm';
import { useToast } from 'primevue/usetoast';
import ActiveSessionPanel from '../components/session/ActiveSessionPanel.vue';
import LaunchDialog, { type LaunchStep } from '../components/session/LaunchDialog.vue';
import OpenGameDialog from '../components/session/OpenGameDialog.vue';
import OpeningDialog from '../components/session/OpeningDialog.vue';
import PlayersSummaryDialog from '../components/session/PlayersSummaryDialog.vue';
import SetupEditor from '../components/session/SetupEditor.vue';
import SetupList from '../components/session/SetupList.vue';
import { api, RequestError } from '../api/client';
import { optionName } from '../presentation/game-options';
import { gameOptions } from '../stores/game-options';
import { useLeaderChoices } from '../stores/leader-choices';
import {
  sessionStatus,
  loading as sessionLoading,
  error as sessionError,
  fetchFreshSessionStatus,
  fetchStatusAfterStart,
  stopSession,
  pauseSession,
  resumeSession,
  startSessionPolling
} from '../stores/session';
import { errorMessage } from '../utils/errors';
import {
  isPlayStyle, lastLlmLeaders, lastPlayStyle, lastTacticalDifficulty, launchSetup,
  rememberLlmLeaders, rememberPlayStyle, rememberTacticalDifficulty, type PlayStyle, type PlayWay
} from '../utils/play-style';
import { countLlmLeaders, plainConfig, usesLlm } from '../utils/session-summary';
import type {
  OpenGameAnswer, OpenGameReason, SessionConfigEntry, SessionStatus, SessionStatusResponse, StartSessionRefusal, StartSessionResponse, StrategistSessionConfig
} from '../utils/types';

const setups = ref<SessionConfigEntry[]>([]);
const loadingSetups = ref(false);
const setupsError = ref<string | null>(null);
/** The first load of the setups, so a choice made at launch can wait for it. */
let setupsLoaded: Promise<void>;

// New setup dialog state
const showLaunchDialog = ref(false);
const launchStep = ref<LaunchStep>('about');
const previousPlayStyle = ref<PlayStyle | null>(null);
const llmLeaders = ref(lastLlmLeaders());
const tacticalDifficulty = ref(lastTacticalDifficulty());
watch(llmLeaders, rememberLlmLeaders);
watch(tacticalDifficulty, rememberTacticalDifficulty);
/** What the dialog is carrying out, or null while the player chooses. */
const launching = ref<PlayWay | 'save' | null>(null);
const { choices, loadChoices } = useLeaderChoices();

/** The setup in the editor, and what saving it does. */
const edited = ref<{ setup: StrategistSessionConfig; editing?: boolean; fresh?: boolean } | null>(null);
const showEditor = ref(false);

const showPlayersDialog = ref(false);
const starting = ref(false);
/** The session as it was when it began to reconnect to the open game, so the panel stays meanwhile. */
const applying = ref<SessionStatus | null>(null);
/** Whether a switch is on its way, so that another one cannot overtake it. */
const switching = ref(false);
/** The running session, or the one that is reconnecting. */
const shownSession = computed(() => applying.value ?? (sessionStatus.value?.active ? sessionStatus.value.session : undefined));
/** The setup of the running session. The portal only runs strategist sessions. */
const usedSetup = computed(() => shownSession.value?.config as StrategistSessionConfig | undefined);
/** Whether a game runs or is on its way, so no other can start. */
const playing = computed(() => !!sessionStatus.value?.active || !!sessionStatus.value?.starting || !!applying.value);
/** What the player is told while Civ V starts. */
const opening = ref<{ visible: boolean; setup: StrategistSessionConfig; way: PlayWay; ready: boolean; needsMods: boolean } | null>(null);
/** What the player is asked when a start finds Civ V open. */
const question = ref<{ visible: boolean; reason: OpenGameReason; waiting: OpenGameAnswer | null; problem: string }>(
  { visible: false, reason: 'open', waiting: null, problem: '' });
/** Takes the player's answer to the question. */
let answerQuestion: (answer: OpenGameAnswer | null) => void = () => undefined;
/** The control that began the start, which gets the focus back after the question. */
let startedFrom: HTMLElement | null = null;
let releaseSessionPolling: (() => void) | null = null;

const confirm = useConfirm();
const toast = useToast();
const route = useRoute();
const router = useRouter();

/** Load the saved setups. */
async function loadSetups(): Promise<void> {
  loadingSetups.value = true;
  setupsError.value = null;
  try {
    setups.value = (await api.getSessionConfigs()).configs;
  } catch (caught) {
    setupsError.value = errorMessage(caught, 'Failed to load your setups');
  } finally {
    loadingSetups.value = false;
  }
}

/**
 * Open the page to connect an AI when none is connected. Reports whether the player can go on.
 * Carry the setup, play style and launch action through the wizard.
 */
async function requireAi(setup: StrategistSessionConfig, way: PlayWay): Promise<boolean> {
  // An unanswered check must not stop the player. Starting the game reports a missing model.
  const connected = await api.checkSetupStatus().then(status => status.configured, () => true);
  if (!connected) {
    const leaders = countLlmLeaders(setup);
    await router.push({ path: '/config', query: {
      ...(leaders ? { setup: 'llm', leaders: String(leaders) } : { setup: 'diplomats' }),
      start: setup.name, way
    } });
  }
  return connected;
}

/**
 * Send a start, asking the player about an open Civ V until it goes on. Returns null when they cancel.
 * Once they were asked, a failure shows in the question, where they can try again.
 */
async function requestStart(name: string, mode: 'start' | 'wait'): Promise<StartSessionResponse & { kept: boolean } | null> {
  let answer: OpenGameAnswer | null = null;
  let pid: number | undefined;
  for (;;) {
    try {
      return { ...await api.startSession(name, mode, answer ?? undefined, pid), kept: answer === 'join' };
    } catch (caught) {
      const refusal = caught instanceof RequestError ? caught.body as StartSessionRefusal | undefined : undefined;
      const reason = refusal?.reason;
      if (reason) pid = refusal.pid;
      if (!reason && !question.value.visible) throw caught;
      question.value = {
        visible: true, reason: reason ?? question.value.reason, waiting: null,
        problem: reason ? '' : errorMessage(caught, 'Failed to start the game')
      };
    }
    answer = await new Promise<OpenGameAnswer | null>(resolve => { answerQuestion = resolve; });
    if (!answer) return null;
    question.value.waiting = answer;
  }
}

/**
 * Start Civ V with a setup: a new game, or for the player to start or load one there. Reports whether the
 * start went on, so a dialog it came from stays open when the player cancels.
 */
async function startGame(setup: StrategistSessionConfig, way: PlayWay): Promise<boolean> {
  if (starting.value) return false;
  startedFrom = document.activeElement as HTMLElement | null;
  starting.value = true;
  try {
    const started = await requestStart(setup.name, way === 'new' ? 'start' : 'wait');
    if (!started) return false;
    // A game that already failed shows its reason on the page, and one that is open shows itself.
    if (!(await fetchStatusAfterStart())?.failure && !started.inGame) {
      opening.value = { visible: true, setup, way, ready: started.joined, needsMods: started.joined && started.kept };
    }
    return true;
  } catch (caught) {
    toast.add({
      severity: 'error',
      summary: 'Failed to start',
      detail: errorMessage(caught, 'Failed to start the game'),
      life: 5000
    });
    return false;
  } finally {
    question.value.visible = false;
    question.value.waiting = null;
    starting.value = false;
  }
}

/** Play a setup, connecting an AI first when it has LLM leaders or diplomats. Reports whether the player is done here. */
async function playSetup(setup: StrategistSessionConfig, way: PlayWay): Promise<boolean> {
  if (usesLlm(setup) && !await requireAi(setup, way)) return true;
  return startGame(setup, way);
}

/** Give the focus back to the control that began the start, once the question has closed. */
function returnFocus(): void {
  startedFrom?.focus();
}

/** Open the New setup dialog at one of its steps, on a kind of leaders. */
function openLaunch(step: LaunchStep, style: PlayStyle | null): void {
  previousPlayStyle.value = style;
  launchStep.value = step;
  showLaunchDialog.value = true;
}

/** Turn the dialog's answers into a setup, then play it, only save it or show all its options. */
async function handleChoice(style: PlayStyle, then: PlayWay | 'save' | 'options'): Promise<void> {
  rememberPlayStyle(style);
  const key = tacticalDifficulty.value;
  const setup = launchSetup(style, llmLeaders.value, key ? { key, name: optionName(gameOptions.value?.difficulties, key) } : undefined);
  if (then === 'options') {
    showLaunchDialog.value = false;
    openEditor({ ...setup, name: freeName(setup.name) }, { fresh: true });
    return;
  }
  launching.value = then;
  try {
    const { name } = await api.saveChoices(setup);
    if (!setups.value.some(entry => entry.name === name)) {
      toast.add({ severity: 'success', summary: `Saved as “${name}”`, life: 4000 });
    }
    await loadSetups();
    if (then === 'save' || await playSetup({ ...setup, name }, then)) showLaunchDialog.value = false;
  } catch (caught) {
    toast.add({ severity: 'error', summary: 'Failed to save', detail: errorMessage(caught, 'Failed to save the setup'), life: 5000 });
  } finally {
    launching.value = null;
  }
}

/** Find a name no other setup has. */
function freeName(base: string): string {
  const taken = new Set(setups.value.map(setup => setup.name.toLowerCase()));
  let name = base;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix++) name = `${base} ${suffix}`;
  return name;
}

/** Open the editor: `editing` changes a saved setup, and `fresh` starts one from the game's defaults. */
function openEditor(setup: StrategistSessionConfig, how: { editing?: boolean; fresh?: boolean } = {}): void {
  edited.value = { setup, ...how };
  showEditor.value = true;
  void loadChoices();
}

/** Create a setup from a copy of another one. Its saved games stay with the first. */
function duplicateSetup(entry: SessionConfigEntry): void {
  openEditor({ ...plainConfig(entry), name: freeName(`${entry.name} copy`) });
}

/** Show a saved setup in the list, and play it when the player asked to. */
async function handleSaved(setup: StrategistSessionConfig, way?: PlayWay): Promise<void> {
  await loadSetups();
  if (way) await playSetup(setup, way);
}

/** Give the running game another setup, which waits until the player applies it. */
async function switchSetup(setup: SessionConfigEntry): Promise<void> {
  const gameID = sessionStatus.value?.session?.gameID;
  if (!gameID || switching.value) return;
  switching.value = true;
  try {
    await api.switchSetup(gameID, setup.name);
    // The server gives a setup from before IDs one now. A failed refresh is made up for by the next one.
    await Promise.all([loadSetups(), fetchFreshSessionStatus().catch(() => null)]);
  } catch (caught) {
    toast.add({ severity: 'error', summary: 'Failed to switch', detail: errorMessage(caught, 'Failed to switch the setup'), life: 5000 });
  } finally {
    switching.value = false;
  }
}

/** Ask for the session's status every second until it is as wanted, or the time is up. */
async function waitForStatus(wanted: (status: SessionStatusResponse) => boolean, seconds: number): Promise<boolean> {
  for (let second = 0; second < seconds; second++) {
    if (second) await new Promise(resolve => setTimeout(resolve, 1000));
    const status = await fetchFreshSessionStatus().catch(() => null);
    if (status && wanted(status)) return true;
  }
  return false;
}

/** Whether no session runs or is on its way. */
const isIdle = (status: SessionStatusResponse): boolean => !status.active && !status.starting;

/** Reconnect to the open game, so that it gets the setup it was switched to, or the changes to its own. */
async function applySetup(): Promise<void> {
  const session = sessionStatus.value?.session;
  const id = session?.nextSetup ?? usedSetup.value?.id;
  const setup = setups.value.find(entry => entry.id !== undefined && entry.id === id);
  if (!session || !setup || applying.value) return;
  applying.value = session;
  try {
    if (usesLlm(setup) && !await requireAi(setup, 'open')) return;
    // The player may have loaded another game since the page last looked.
    await api.stopSession(session.gameID);
    if (!await waitForStatus(isIdle, 60)) throw new Error('The game is still stopping. Try again in a moment.');
    if (await startGame(setup, 'open')) await waitForStatus(status => isIdle(status) || !!status.session?.gameID, 30);
  } catch (caught) {
    toast.add({ severity: 'error', summary: 'Failed to apply', detail: errorMessage(caught, 'Failed to apply the setup'), life: 5000 });
  } finally {
    applying.value = null;
  }
}

/** Delete a setup after the player confirms. */
function confirmDelete(setup: SessionConfigEntry): void {
  confirm.require({
    header: `Delete “${setup.name}”?`,
    message: 'Its saved games will use the setup you open Civ V with.',
    rejectLabel: 'Keep it',
    acceptLabel: 'Delete',
    rejectProps: { severity: 'secondary' },
    acceptProps: { severity: 'danger' },
    defaultFocus: 'reject',
    accept: async () => {
      try {
        await api.deleteSessionConfig(setup.filename);
        await loadSetups();
      } catch (caught) {
        toast.add({
          severity: 'error',
          summary: 'Failed to delete',
          detail: errorMessage(caught, 'Failed to delete the setup'),
          life: 5000
        });
      }
    }
  });
}

/**
 * Toggle pause/resume on the active session. Pause is reversible, so no confirm.
 */
async function togglePause() {
  const wasPaused = !!sessionStatus.value?.session?.paused;
  try {
    if (wasPaused) {
      await resumeSession();
    } else {
      await pauseSession();
    }
    toast.add({
      severity: 'success',
      summary: wasPaused ? 'Resumed' : 'Paused',
      detail: wasPaused ? undefined : 'LLM leaders wait, and so does the game.',
      life: 3000
    });
  } catch (caught) {
    toast.add({
      severity: 'error',
      summary: wasPaused ? 'Failed to Resume' : 'Failed to Pause',
      detail: errorMessage(caught, 'Failed to toggle pause'),
      life: 5000
    });
  }
}

/**
 * Stop the current session with confirmation
 */
function confirmStopSession() {
  confirm.require({
    header: 'Stop playing with Vox Deorum?',
    message: 'Civ V stays open.',
    rejectLabel: 'Keep playing',
    acceptLabel: 'Stop',
    rejectProps: { severity: 'secondary' },
    acceptProps: { severity: 'danger' },
    defaultFocus: 'reject',
    accept: async () => {
      try {
        await stopSession();
        toast.add({
          severity: 'success',
          summary: 'Stopped',
          life: 3000
        });
      } catch (caught) {
        toast.add({
          severity: 'error',
          summary: 'Failed to Stop',
          detail: errorMessage(caught, 'Failed to stop session'),
          life: 5000
        });
      }
    }
  });
}

/** Go on with the setup the player was starting, or applying to the open game, before they connected an AI. */
async function resumeStart(name: string, way: PlayWay): Promise<void> {
  const [status] = await Promise.all([fetchFreshSessionStatus().catch(() => null), setupsLoaded]);
  const setup = setups.value.find(entry => entry.name === name);
  if (!setup) {
    toast.add({ severity: 'warn', summary: 'Could not resume setup', detail: `Choose a setup on Play to continue. “${name}” is unavailable.`, life: 5000 });
    return;
  }
  if (!status?.session) await playSetup(setup, way);
  else if (setup.id !== undefined && setup.id === (status.session.nextSetup ?? usedSetup.value?.id)) await applySetup();
}

/** Continue once from the address: at launch, or after connecting an AI. Then remove the trigger query. */
function openRequested(): void {
  const { setup, start, way, ...query } = route.query;
  if (setup === 'launch') openLaunch(lastPlayStyle() ? 'choice' : 'about', lastPlayStyle());
  else if (!isPlayStyle(setup)) return;
  else if (typeof start === 'string') void resumeStart(start, way === 'open' ? 'open' : 'new');
  else openLaunch('choice', setup);
  void router.replace({ query });
}

setupsLoaded = loadSetups();
watch(() => route.query.setup, openRequested, { immediate: true });

// A game that ended may have changed when its setup was last played.
watch(playing, (now, before) => {
  if (before && !now) void loadSetups();
});

// The setup of a loaded game can have been changed elsewhere, and the panel compares it with the list.
watch(() => sessionStatus.value?.session?.gameID, gameID => {
  if (gameID) void loadSetups();
});

// The overlay has done its job once a game is loaded, or when the start failed.
watch(sessionStatus, status => {
  if (opening.value && status && (status.session?.gameID || isIdle(status))) opening.value.visible = false;
});

// The panel names the models, which take a moment to look up.
watch(() => !!shownSession.value, shown => {
  if (shown) void loadChoices();
}, { immediate: true });

onMounted(() => {
  releaseSessionPolling = startSessionPolling();
});

onUnmounted(() => {
  releaseSessionPolling?.();
  releaseSessionPolling = null;
});
</script>

<template>
  <div class="session-view">
    <div class="page-header">
      <div class="page-header-left">
        <h1>Play</h1>
      </div>
      <div class="page-header-controls">
        <Button label="New setup" icon="pi pi-plus" :disabled="starting" @click="openLaunch('choice', lastPlayStyle() ?? 'llm')" />
      </div>
    </div>

    <ActiveSessionPanel
      v-if="shownSession"
      class="mb-3"
      :session="shownSession"
      :loading="sessionLoading || switching"
      :setups="setups"
      :choices="choices"
      :applying="!!applying"
      @view-players="showPlayersDialog = true"
      @toggle-pause="togglePause"
      @stop="confirmStopSession"
      @edit="openEditor(plainConfig($event), { editing: true })"
      @switch="switchSetup"
      @apply="applySetup"
    />

    <Message v-else-if="sessionStatus?.starting && !starting" severity="info" :closable="false" class="mb-4 starting-game">
      <span role="status">A game is starting.</span>
      <Button label="Stop" severity="secondary" size="small" :loading="sessionLoading" @click="confirmStopSession" />
    </Message>

    <Message v-if="sessionError" severity="error" :closable="false" class="mb-4">
      {{ sessionError }}
    </Message>

    <Message v-if="!playing && sessionStatus?.failure" severity="error" :closable="false" class="mb-4">
      The last game stopped: {{ sessionStatus.failure }}
    </Message>

    <SetupList
      :setups="setups"
      :loading="loadingSetups"
      :error="setupsError"
      :busy="starting"
      :playing="playing"
      :used="usedSetup?.id"
      :next="shownSession?.nextSetup"
      @play="playSetup"
      @edit="openEditor(plainConfig($event), { editing: true })"
      @duplicate="duplicateSetup"
      @delete="confirmDelete"
    />

    <LaunchDialog
      v-model:visible="showLaunchDialog"
      v-model:step="launchStep"
      v-model:count="llmLeaders"
      v-model:tactical-difficulty="tacticalDifficulty"
      :last-style="previousPlayStyle"
      :playing="playing"
      :busy="launching"
      @choose="handleChoice"
    />

    <SetupEditor
      v-if="edited"
      v-model:visible="showEditor"
      :setup="edited.setup"
      :editing="!!edited.editing"
      :fresh="edited.fresh"
      :playing="playing"
      :in-use="playing && !!edited.editing && edited.setup.name === usedSetup?.name"
      :other-names="setups.map(setup => setup.name).filter(name => !edited!.editing || name !== edited!.setup.name)"
      :choices="choices"
      @saved="handleSaved"
    />

    <OpeningDialog v-if="opening" v-bind="opening" @update:visible="opening.visible = $event" />

    <OpenGameDialog v-bind="question" @answer="answerQuestion($event)" @hidden="returnFocus" />

    <PlayersSummaryDialog v-model:visible="showPlayersDialog" />
  </div>
</template>
