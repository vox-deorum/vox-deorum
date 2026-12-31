<script setup lang="ts">
/** The Play page: the setup to play or the running game at the top, and the saved setups below. */

import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Message from 'primevue/message';
import { useConfirm } from 'primevue/useconfirm';
import { useToast } from 'primevue/usetoast';
import LaunchDialog, { type LaunchStep } from '../components/session/LaunchDialog.vue';
import OpenGameDialog from '../components/session/OpenGameDialog.vue';
import PlayHeader, { type Launch } from '../components/session/PlayHeader.vue';
import PlayersSummaryDialog from '../components/session/PlayersSummaryDialog.vue';
import SetupEditor from '../components/session/SetupEditor.vue';
import SetupList from '../components/session/SetupList.vue';
import { api, RequestError } from '../api/client';
import { optionName } from '../presentation/game-options';
import { hasGame } from '../presentation/running-game';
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
import { countLlmLeaders, plainConfig, usesMainAi } from '../utils/session-summary';
import type {
  Model, OpenGameAnswer, OpenGameReason, SessionConfigEntry, SessionStatus, SessionStatusResponse, StartSessionRefusal, StartSessionResponse, StrategistSessionConfig
} from '../utils/types';

const setups = ref<SessionConfigEntry[]>([]);
/** The models in the settings, which name the models of the LLM leaders. */
const llms = ref<Record<string, Model | string>>({});
const loadingSetups = ref(false);
/** Whether the setups loaded at least once. */
const setupsReady = ref(false);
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
/** The way of a start that is on its way, from the test of the AI until the server took it. */
const busy = ref<PlayWay | null>(null);
/** The session as it was when it began to reconnect to the open game, so the panel stays meanwhile. */
const applying = ref<SessionStatus | null>(null);
/** Whether a switch is on its way, so that another one cannot overtake it. */
const switching = ref(false);
/** The running session, or the one that is reconnecting. */
const shownSession = computed(() => applying.value ?? (sessionStatus.value?.active ? sessionStatus.value.session : undefined));
/** The setup of the running session. The portal only runs strategist sessions. */
const usedSetup = computed(() => shownSession.value?.config as StrategistSessionConfig | undefined);
/** The start this page made, until no game runs or is on its way. */
const launch = ref<Launch | null>(null);
/** Whether a game runs or is on its way, so no other can start. */
const playing = computed(() => !!sessionStatus.value?.active || !!sessionStatus.value?.starting || !!applying.value || !!launch.value);
/** Whether that game is loaded. */
const loaded = computed(() => !!shownSession.value && hasGame(shownSession.value));
/** Whether the running game can get another setup. One that only watches keeps its own. */
const canSwitch = computed(() => loaded.value && shownSession.value?.state === 'running' && !applying.value && !usedSetup.value?.autoPlay);
/** The setup of the last session, which the next one of several games uses again while it has no session yet. */
const lastUsed = ref<StrategistSessionConfig | null>(null);

/** Setups in the order they were last played or changed. */
const sortedSetups = computed(() => {
  /** When a setup was last of interest. */
  const time = ({ lastPlayed = '', updatedAt }: SessionConfigEntry): string => lastPlayed > updatedAt ? lastPlayed : updatedAt;
  return [...setups.value].sort((left, right) => time(right).localeCompare(time(left)) || left.name.localeCompare(right.name));
});
/** The name of the setup the player brought to the top. */
const chosenName = ref('');
/** The setup to play next: the one the player chose, or the last one played or changed. */
const chosen = computed(() => sortedSetups.value.find(setup => setup.name === chosenName.value) ?? sortedSetups.value[0]);
/** The setup at the top of the page. */
const shownSetup = computed(() => playing.value ? usedSetup.value ?? lastUsed.value ?? launch.value?.setup : chosen.value);
/** Whether the page knows what goes at the top. */
const known = computed(() => (!!sessionStatus.value || !!sessionError.value) && (playing.value || setups.value.length > 0 || setupsReady.value));
const header = ref<InstanceType<typeof PlayHeader> | null>(null);
/** Whether the player left the page. */
let left = false;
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
    const saved = await api.getSessionConfigs();
    setups.value = saved.configs;
    llms.value = saved.globalLlms;
    setupsReady.value = true;
  } catch (caught) {
    setupsError.value = errorMessage(caught, 'Failed to load your setups');
  } finally {
    loadingSetups.value = false;
  }
}

/**
 * Open the page to connect an AI when none is connected, or when the one that is cannot work. Reports whether
 * the player can go on. Carry the setup, play style and launch action through the wizard.
 */
async function requireAi(setup: StrategistSessionConfig, way: PlayWay): Promise<boolean> {
  // An unanswered check must not stop the player. Starting the game reports a missing model.
  const { configured, problem } = await api.checkSetupStatus().catch(() => ({ configured: true, problem: undefined }));
  const connected = configured && !problem;
  // A player who went to another page meanwhile stays there, where nobody could ask them about an open Civ V.
  if (!connected && !left) {
    if (problem) toast.add({ severity: 'warn', summary: 'Your AI cannot be used', detail: problem, life: 10000 });
    const leaders = countLlmLeaders(setup);
    await router.push({ path: '/config', query: {
      ...(leaders ? { setup: 'llm', leaders: String(leaders) } : { setup: 'diplomats' }),
      start: setup.name, way
    } });
  }
  return connected && !left;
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
  try {
    const started = await requestStart(setup.name, way === 'new' ? 'start' : 'wait');
    if (!started) return false;
    const status = await fetchStatusAfterStart();
    // A game that already failed shows its reason on the page.
    if (!status || !isIdle(status)) launch.value = { setup, way, joined: started.joined, inGame: started.inGame, needsMods: started.joined && started.kept };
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
  }
}

/**
 * Play a setup, connecting an AI first when its LLM leaders or diplomats use the Main AI and that cannot work. Reports
 * whether the player is done here.
 *
 * @param connected Whether the player comes from connecting an AI. They are not sent back there: a setup can
 * name a model of its own that the wizard does not change, and starting the game reports that.
 */
async function playSetup(setup: StrategistSessionConfig, way: PlayWay, connected = false): Promise<boolean> {
  if (busy.value) return false;
  startedFrom = document.activeElement as HTMLElement | null;
  busy.value = way;
  try {
    if (!connected && usesMainAi(setup, llms.value) && !await requireAi(setup, way)) return true;
    return await startGame(setup, way);
  } finally {
    busy.value = null;
  }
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
    chosenName.value = name;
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

/** Bring a setup to the top of the page, and into view when the player scrolled past it. */
function chooseSetup(setup: SessionConfigEntry): void {
  chosenName.value = setup.name;
  showTop();
}

/** Scroll to the top of the page when the player scrolled past it. */
function showTop(): void {
  const top = header.value?.$el as HTMLElement | undefined;
  if (top && top.getBoundingClientRect().top < 0) top.scrollIntoView({ behavior: 'smooth' });
}

/** Show a saved setup, and play it when the player asked to. */
async function handleSaved(setup: StrategistSessionConfig, way?: PlayWay): Promise<void> {
  await loadSetups();
  chosenName.value = setup.name;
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
    // The switch is applied at the top, and the button the player used is gone.
    await nextTick();
    if (!document.activeElement || document.activeElement === document.body) header.value?.focus();
    showTop();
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

/**
 * Reconnect to the open game, so that it gets the setup it was switched to, or the changes to its own.
 *
 * @param connected Whether the player comes from connecting an AI, as in {@link playSetup}
 */
async function applySetup(connected = false): Promise<void> {
  const session = sessionStatus.value?.session;
  const id = session?.nextSetup ?? usedSetup.value?.id;
  const setup = setups.value.find(entry => entry.id !== undefined && entry.id === id);
  if (!session || !setup || applying.value) return;
  startedFrom = document.activeElement as HTMLElement | null;
  applying.value = session;
  try {
    if (!connected && usesMainAi(setup, llms.value) && !await requireAi(setup, 'open')) return;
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
  chosenName.value = name;
  if (!status?.session) await playSetup(setup, way, true);
  // A game that began meanwhile is left alone when the player was starting another one.
  else if (way === 'open' && setup.id !== undefined && setup.id === (status.session.nextSetup ?? usedSetup.value?.id)) await applySetup(true);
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

watch(() => usedSetup.value ?? launch.value?.setup, setup => {
  if (setup) lastUsed.value = setup;
}, { immediate: true });

// A game that ended may have changed when its setup was last played. That setup stays at the top.
watch(playing, (now, before) => {
  if (!before || now) return;
  const used = lastUsed.value;
  chosenName.value = (setups.value.find(setup => setup.id !== undefined && setup.id === used?.id) ?? used)?.name ?? '';
  lastUsed.value = null;
  void loadSetups();
});

// The setup of a loaded game can have been changed elsewhere, and the top of the page compares it with the list.
watch(() => sessionStatus.value?.session?.gameID, gameID => {
  if (gameID) void loadSetups();
});

// A start is over when its game ended or never came.
watch(sessionStatus, status => {
  if (status && isIdle(status)) launch.value = null;
});

onMounted(() => {
  releaseSessionPolling = startSessionPolling();
});

onUnmounted(() => {
  left = true;
  releaseSessionPolling?.();
  releaseSessionPolling = null;
});
</script>

<template>
  <div class="session-view">
    <PlayHeader
      v-if="known && (shownSetup || playing || !setupsError)"
      ref="header"
      :setup="shownSetup"
      :playing="playing"
      :session="shownSession"
      :launch="launch"
      :failure="sessionStatus?.failure"
      :setups="setups"
      :llms="llms"
      :busy="busy"
      :loading="sessionLoading || switching"
      :applying="!!applying"
      @play="chosen && playSetup(plainConfig(chosen), $event)"
      @new-setup="openLaunch('choice', lastPlayStyle() ?? 'llm')"
      @view-players="showPlayersDialog = true"
      @toggle-pause="togglePause"
      @stop="confirmStopSession"
      @undo="switchSetup"
      @apply="applySetup()"
      @logs="router.push('/debug')"
    />
    <div v-else class="play-header" />

    <Message v-if="sessionError" severity="error" :closable="false" class="mb-4">
      {{ sessionError }}
    </Message>

    <SetupList
      v-if="setups.length || !setupsReady || setupsError"
      :setups="sortedSetups"
      :loading="loadingSetups"
      :error="setupsError"
      :busy="!!busy || switching"
      :chosen="chosen"
      :playing="playing"
      :loaded="loaded"
      :can-switch="canSwitch"
      :used="shownSetup?.id"
      :next="shownSession?.nextSetup"
      @create="openLaunch('choice', lastPlayStyle() ?? 'llm')"
      @choose="chooseSetup"
      @use="switchSetup"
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

    <OpenGameDialog v-bind="question" @answer="answerQuestion($event)" @hidden="returnFocus" />

    <PlayersSummaryDialog v-model:visible="showPlayersDialog" />
  </div>
</template>
