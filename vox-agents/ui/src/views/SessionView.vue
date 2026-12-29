<script setup lang="ts">
/** The Play page: the running game, the ways to start one, and the saved setups. */

import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Button from 'primevue/button';
import Message from 'primevue/message';
import { useConfirm } from 'primevue/useconfirm';
import { useToast } from 'primevue/usetoast';
import ActiveSessionPanel from '../components/session/ActiveSessionPanel.vue';
import LaunchDialog, { type LaunchStep } from '../components/session/LaunchDialog.vue';
import OpenGameDialog from '../components/session/OpenGameDialog.vue';
import PlayersSummaryDialog from '../components/session/PlayersSummaryDialog.vue';
import SetupEditor from '../components/session/SetupEditor.vue';
import SetupList from '../components/session/SetupList.vue';
import { api, RequestError } from '../api/client';
import { useLeaderChoices } from '../stores/leader-choices';
import {
  sessionStatus,
  loading as sessionLoading,
  error as sessionError,
  fetchStatusAfterStart,
  stopSession,
  pauseSession,
  resumeSession,
  startSessionPolling
} from '../stores/session';
import { errorMessage } from '../utils/errors';
import {
  isPlayStyle, jumpInConfig, lastLeaders, lastPlayStyle, lastTacticalDifficulty,
  rememberLeaders, rememberPlayStyle, rememberTacticalDifficulty, tacticsGame,
  type JumpInLeaders, type PlayStyle
} from '../utils/play-style';
import { countLlmLeaders, describeLeaders, plainConfig } from '../utils/session-summary';
import { newSetup } from '../utils/setup-form';
import type {
  OpenGameAnswer, OpenGameReason, SessionConfigEntry, StartSessionRefusal, StartSessionResponse, StrategistSessionConfig
} from '../utils/types';

const setups = ref<SessionConfigEntry[]>([]);
const loadingSetups = ref(false);
const setupsError = ref<string | null>(null);
/** The first load of the setups, so a choice made at launch can wait for it. */
let setupsLoaded: Promise<void>;
const setupList = ref<InstanceType<typeof SetupList> | null>(null);

// Launch dialog state
const showLaunchDialog = ref(false);
const launchStep = ref<LaunchStep>('about');
const previousPlayStyle = ref<PlayStyle | null>(null);
const leaders = ref<JumpInLeaders>(lastLeaders());
/** The Tactical Difficulty of games without a setup, which new setups start from. */
const tacticalDifficulty = ref(lastTacticalDifficulty());
watch(tacticalDifficulty, rememberTacticalDifficulty);
const { choices, loadChoices } = useLeaderChoices();

/** The setup in the editor, and what saving it does. */
const edited = ref<{ setup: StrategistSessionConfig; editing?: boolean; fresh?: boolean } | null>(null);
const showEditor = ref(false);

const showPlayersDialog = ref(false);
const starting = ref(false);
/** Whether a game runs or is on its way, so no other can start. */
const playing = computed(() => !!sessionStatus.value?.active || !!sessionStatus.value?.starting);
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
 * `start` is what to go on with afterwards: a setup's name, or '' to load a game.
 */
async function requireAi(style: PlayStyle, start?: string): Promise<boolean> {
  // An unanswered check must not stop the player. Starting the game reports a missing model.
  const connected = await api.checkSetupStatus().then(status => status.configured, () => true);
  if (!connected) await router.push(`/config?setup=${style}${start === undefined ? '' : `&start=${encodeURIComponent(start)}`}`);
  return connected;
}

/**
 * Send a start, asking the player about an open Civ V until it goes on. Returns null when they cancel.
 * Once they were asked, a failure shows in the question, where they can try again.
 */
async function requestStart(config: StrategistSessionConfig, mode: 'start' | 'wait'): Promise<StartSessionResponse & { kept: boolean } | null> {
  let answer: OpenGameAnswer | null = null;
  let pid: number | undefined;
  for (;;) {
    try {
      return { ...await api.startSession(config, mode, answer ?? undefined, pid), kept: answer === 'join' };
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
 * Start Civ V: `start` begins a new game from a setup, and `wait` lets the player start or load one there.
 * Reports whether the start went on, so a dialog it came from stays open when the player cancels.
 */
async function startGame(config: StrategistSessionConfig, mode: 'start' | 'wait'): Promise<boolean> {
  if (starting.value) return false;
  startedFrom = document.activeElement as HTMLElement | null;
  starting.value = true;
  try {
    const started = await requestStart(config, mode);
    if (!started) return false;
    // A game that already failed shows its reason on the page.
    if ((await fetchStatusAfterStart())?.failure) return true;
    const needsMods = started.joined && started.kept;
    toast.add({
      severity: 'success',
      summary: started.joined ? 'Connected to your open Civ V' : 'Civ V is opening',
      detail: mode === 'start' ? `Your new game starts from “${config.name}”.`
        : needsMods ? 'If the mods are off, choose Mods in its main menu and turn on (1) Community Patch, (2) Vox Populi, (3a) VP - EUI Compatibility Files and (5) Vox Deorum. Then choose Next and Single Player.'
        : started.joined ? 'Play on there, start a new game or load a save. A save brings back the setup it was played with.'
        : 'Start a new game or load a save there. A save brings back the setup it was played with.',
      // The steps for the mods stay until the player closes them.
      life: needsMods ? undefined : 8000
    });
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

/** Give the focus back to the control that began the start, once the question has closed. */
function returnFocus(): void {
  startedFrom?.focus();
}

/** Open Civ V with the leaders and tactics the player chose for games without a setup. */
function openCiv(style: PlayStyle): Promise<boolean> {
  return startGame(jumpInConfig(style, leaders.value, tacticalDifficulty.value), 'wait');
}

/** Open the launch dialog at one of its steps. */
function openLaunch(step: LaunchStep): void {
  previousPlayStyle.value = lastPlayStyle();
  launchStep.value = step;
  showLaunchDialog.value = true;
  if (step === 'leaders') void loadChoices();
}

/** Open Civ V from the launch dialog, which stays open until the start goes on. */
async function openCivFromLaunch(style: PlayStyle): Promise<void> {
  if (await openCiv(style)) showLaunchDialog.value = false;
}

/** Continue from "How would you like to play?". LLM leaders have one more step, and the others open Civ V. */
async function handlePlayStyle(style: PlayStyle): Promise<void> {
  rememberPlayStyle(style);
  if (style !== 'vp' && !await requireAi(style)) {
    showLaunchDialog.value = false;
    return;
  }
  if (style === 'llm') {
    openLaunch('leaders');
    return;
  }
  await openCivFromLaunch(style);
}

/** Continue from the LLM leaders to Civ V, or to the setups. */
async function handleSetUp(place: 'civ' | 'vd', chosen: JumpInLeaders): Promise<void> {
  leaders.value = chosen;
  rememberLeaders(chosen);
  if (place === 'civ') {
    await openCivFromLaunch('llm');
    return;
  }
  showLaunchDialog.value = false;
  await setupsLoaded;
  if (setups.value.length === 0) {
    createSetup();
    return;
  }
  await nextTick();
  setupList.value?.focusCreate();
}

/** Open Civ V for a player who wants to load a game. The save brings its own setup. */
async function loadGame(): Promise<void> {
  const style = lastPlayStyle() ?? 'vp';
  if (style === 'vp' || await requireAi(style, '')) await openCiv(style);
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

/** Create a setup with the kind of leaders and the tactics the player chose last. */
function createSetup(): void {
  const { count, options } = leaders.value;
  const llmLeaders = (lastPlayStyle() ?? 'llm') === 'llm' ? count : 0;
  const setup = newSetup(freeName(describeLeaders(llmLeaders)), llmLeaders, options);
  openEditor({ ...setup, game: { ...setup.game, ...tacticsGame(tacticalDifficulty.value) } }, { fresh: true });
}

/** Create a setup from a copy of another one. Its saved games stay with the first. */
function duplicateSetup(entry: SessionConfigEntry): void {
  const { formerNames: _formerNames, ...setup } = plainConfig(entry);
  openEditor({ ...setup, name: freeName(`${entry.name} copy`) });
}

/** Show a saved setup in the list, and start it when the player asked to. */
async function handleSaved(setup: StrategistSessionConfig, start: boolean): Promise<void> {
  await loadSetups();
  if (start) await startSetup(setup);
}

/** Start a new game from a setup. LLM leaders need a connected AI first. */
async function startSetup(setup: StrategistSessionConfig): Promise<void> {
  if (countLlmLeaders(setup) > 0 && !await requireAi('llm', setup.name)) return;
  await startGame(plainConfig(setup), 'start');
}

/** Delete a setup after the player confirms. */
function confirmDelete(setup: SessionConfigEntry): void {
  confirm.require({
    header: `Delete “${setup.name}”?`,
    message: 'Your saved games stay. The next time you load one made with this setup, it gets the leaders you chose last.',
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
      summary: wasPaused ? 'Session Resumed' : 'Session Paused',
      detail: wasPaused
        ? 'Game session resumed'
        : 'Game session paused: no new agent runs will start',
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
    message: 'Are you sure you want to stop the current session?',
    header: 'Stop Session',
    icon: 'pi pi-exclamation-triangle',
    acceptClass: 'p-button-danger',
    accept: async () => {
      try {
        await stopSession();
        toast.add({
          severity: 'success',
          summary: 'Session Stopped',
          detail: 'Game session stopped successfully',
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

/** Go on with what the player was starting before they connected an AI. */
async function resumeStart(style: PlayStyle, name: string): Promise<void> {
  if (!name) {
    await openCiv(style);
    return;
  }
  await setupsLoaded;
  const setup = setups.value.find(entry => entry.name === name);
  if (setup) await startSetup(setup);
}

/** Continue once from the address: at launch, or after connecting an AI. Then remove the trigger query. */
function openRequested(): void {
  const { setup, start, ...query } = route.query;
  if (setup === 'launch') openLaunch(lastPlayStyle() ? 'choice' : 'about');
  else if (isPlayStyle(setup)) {
    if (typeof start === 'string') void resumeStart(setup, start);
    else {
      rememberPlayStyle(setup);
      if (setup === 'llm') openLaunch('leaders');
      else void openCiv(setup);
    }
  } else return;
  void router.replace({ query });
}

setupsLoaded = loadSetups();
watch(() => route.query.setup, openRequested, { immediate: true });

// A game that ended may have changed when its setup was last played.
watch(playing, (now, before) => {
  if (before && !now) void loadSetups();
});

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
        <Button label="Load a game" icon="pi pi-folder-open" severity="secondary" :disabled="playing || starting" @click="loadGame" />
        <Button label="Start a game" icon="pi pi-play" :disabled="playing || starting" @click="openLaunch('choice')" />
      </div>
    </div>

    <ActiveSessionPanel
      v-if="sessionStatus?.active && sessionStatus.session"
      :session="sessionStatus.session"
      :loading="sessionLoading"
      @view-players="showPlayersDialog = true"
      @toggle-pause="togglePause"
      @stop="confirmStopSession"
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
      ref="setupList"
      :setups="setups"
      :loading="loadingSetups"
      :error="setupsError"
      :busy="playing || starting"
      @create="createSetup"
      @start="startSetup"
      @edit="openEditor(plainConfig($event), { editing: true })"
      @duplicate="duplicateSetup"
      @delete="confirmDelete"
    />

    <LaunchDialog
      v-model:visible="showLaunchDialog"
      v-model:step="launchStep"
      v-model:tactical-difficulty="tacticalDifficulty"
      :last-style="previousPlayStyle"
      :leaders="leaders"
      :choices="choices"
      :busy="starting"
      @choose="handlePlayStyle"
      @set-up="handleSetUp"
    />

    <SetupEditor
      v-if="edited"
      v-model:visible="showEditor"
      :setup="edited.setup"
      :editing="!!edited.editing"
      :fresh="edited.fresh"
      :other-names="setups.map(setup => setup.name).filter(name => !edited!.editing || name !== edited!.setup.name)"
      :choices="choices"
      @saved="handleSaved"
    />

    <OpenGameDialog v-bind="question" @answer="answerQuestion($event)" @hidden="returnFocus" />

    <PlayersSummaryDialog v-model:visible="showPlayersDialog" />
  </div>
</template>
