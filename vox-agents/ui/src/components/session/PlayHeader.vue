<script setup lang="ts">
/**
 * The top of the Play page, in every state: the setup to play or the running game, where it stands, who
 * plays, and what the player can do. Vox Deorum hears from Civ V only once a game loads, so a start shows no progress.
 */

import { computed, nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import PlayerMap from './PlayerMap.vue';
import { majorSeats } from '@vox/game/game-settings';
import { hasGame, leftGame } from '@/presentation/running-game';
import { gameOptions } from '@/stores/game-options';
import type { PlayWay } from '@/utils/play-style';
import { countLlmLeaders, countVpLeaders, describeChoices, isWatchOnly, leadOf, modelName, plural, usesLlm } from '@/utils/session-summary';
import { customModel, readSetup } from '@/utils/setup-form';
import type { Model, SessionConfigEntry, SessionStatus, StrategistSessionConfig } from '@/utils/types';

/** How this page started Civ V. */
export interface Launch {
  setup: StrategistSessionConfig;
  way: PlayWay;
  /** Whether Civ V was already open. */
  joined: boolean;
  /** Whether a game was already loaded there. */
  inGame: boolean;
  /** Whether the player kept a Civ V open that may lack the mods. */
  needsMods: boolean;
}

const props = defineProps<{
  /** The running game's setup as it uses it, or the one to play next. Absent without setups, or while it is unknown. */
  setup?: StrategistSessionConfig;
  /** Whether a game runs or is on its way. */
  playing: boolean;
  /** The running session. It is absent until the session of a start is there. */
  session?: SessionStatus;
  /** The start this page made, if any. */
  launch?: Launch | null;
  /** Why the last game ended on its own. */
  failure?: string;
  /** The saved setups. */
  setups: readonly SessionConfigEntry[];
  /** The models in the settings, by ID or name. */
  llms: Record<string, Model | string>;
  /** The way of a start that is being prepared. */
  busy: PlayWay | null;
  /** Whether an action on the running game is being carried out. */
  loading: boolean;
  /** Whether the session is reconnecting to the open game with its setup as it is now. */
  applying?: boolean;
}>();

const emit = defineEmits<{
  play: [way: PlayWay];
  newSetup: [];
  viewPlayers: [];
  togglePause: [];
  stop: [];
  /** Take a switch to another setup back, by giving the game the one it uses. */
  undo: [setup: SessionConfigEntry];
  /** Reconnect to the open game, so that it gets its setup as it is now. */
  apply: [];
  logs: [];
}>();

/* ---- Where the game stands ---- */

/** Whether a game is loaded, so its turn is known and it can be paused. */
const loaded = computed(() => !!props.session && hasGame(props.session));
/** Whether the game runs, so its setup can be applied again. */
const live = computed(() => loaded.value && props.session?.state === 'running' && !props.applying);
/** Whether pause or resume is available for the current session state. */
const canTogglePause = computed(() => !props.applying && ['running', 'recovering'].includes(props.session?.state ?? ''));

const title = computed(() => props.setup?.name ?? (props.playing ? 'Your game' : 'Start your first game'));

/** What the player waits for or has to do until a game is loaded. */
const waiting = computed(() => {
  const { session, launch } = props;
  const left = session && leftGame(session);
  if (left === 'menu') return { text: 'Load or set up a game in Civ V.', busy: false };
  if (left || launch?.inGame || (session && session.state !== 'starting')) return { text: 'Loading a game', busy: true };
  const opened = session ? (session.config as StrategistSessionConfig).gameMode === 'wait' : launch?.way === 'open';
  if (opened && launch?.joined) return { text: 'Load or set up a game in Civ V.', busy: false };
  return { text: opened ? 'Waiting for Civ V to start. Load or set up a game there.' : 'Waiting for Civ V to start', busy: true };
});

/** The line under the title, except for the turn of a running game. */
const state = computed((): { text: string; icon?: string; problem?: boolean } | null => {
  const { session } = props;
  if (props.applying) return { text: 'Applying', icon: 'pi pi-spinner pi-spin' };
  if (session?.error || session?.state === 'error') return { text: session.error ?? 'The game stopped.', problem: true };
  if (session?.state === 'stopping') return { text: 'Stopping', icon: 'pi pi-spinner pi-spin' };
  if (loaded.value) return null;
  if (props.playing) return { text: waiting.value.text, icon: waiting.value.busy ? 'pi pi-spinner pi-spin' : 'pi pi-info-circle' };
  if (props.failure) return { text: `Game stopped: ${props.failure}`, problem: true };
  const text = props.setup && describeChoices(props.setup, gameOptions.value);
  return text ? { text } : null;
});

/* ---- Who plays ---- */

/** The names of the LLM leaders' models, or what they are while no name is known. */
function modelNames(setup: StrategistSessionConfig, leaders: number): string {
  const { llms } = props, main = 'simple-strategist' in llms ? 'simple-strategist' : 'default';
  const { players, shared } = readSetup(setup);
  const names = players.filter(row => row.lead === 'llm').map(row => {
    const { model, style } = { ...shared, ...row.own };
    if (model === customModel) return 'Models from the setup file';
    if (model) return modelName(model, llms);
    // The settings can give each thinking style its own default.
    return style === 'simple-strategist' && llms[main] !== undefined ? modelName(main, llms) : undefined;
  });
  const known = [...new Set(names.filter(name => name !== undefined))];
  if (!known.length) return leaders === 1 ? 'LLM leader' : 'LLM leaders';
  return [...known, ...(names.includes(undefined) ? ['Default model'] : [])].join(', ');
}

/** The players of the setup, by who leads them. */
const players = computed(() => {
  const { setup, session, launch, playing } = props;
  if (!setup) return null;
  const llm = countLlmLeaders(setup), vp = countVpLeaders(setup), person = !isWatchOnly(setup);
  // A game the player opened lists every computer player, unless it has no LLM at all. Then only the game knows.
  const opened = !!session?.gameID && setup.gameMode === 'wait';
  const listed = Object.values(setup.llmPlayers).filter(player => leadOf(player) === 'vp').length;
  // Until then, only a new game is sure to have the setup's number of players.
  const startsNew = setup.autoPlay || (playing && (session ? setup.gameMode !== 'wait' : launch?.way === 'new'));
  const shownVp = opened ? (usesLlm(setup) ? listed : undefined) : startsNew || !vp ? vp : undefined;
  const vpLabel = llm ? (shownVp === undefined ? 'Vox Populi leads the rest' : 'Vox Populi') : usesLlm(setup) ? 'Vox Populi with LLM diplomats' : 'Vox Populi';
  return {
    llm, vp: shownVp ?? vp, person,
    lines: [
      ...(person ? [{ lead: 'you', count: undefined, says: '', label: setup.autoPlay ? 'You set strategy' : 'You' }] : []),
      ...(llm ? [{ lead: 'llm', count: llm, says: `${plural(llm, 'LLM leader')}:`, label: modelNames(setup, llm) }] : []),
      ...(shownVp === 0 ? [] : [{ lead: 'vp', count: shownVp, says: shownVp ? String(shownVp) : '', label: vpLabel }]),
    ],
  };
});

/* ---- Changing the setup of the running game ---- */

/** The setup in use as it is saved now. */
const saved = computed(() => props.setups.find(setup => setup.id !== undefined && setup.id === props.setup?.id));
/** The setup this game gets the next time it is opened, after a switch. */
const next = computed(() => props.setups.find(setup => setup.id !== undefined && setup.id === props.session?.nextSetup));

/**
 * Whether the setup can be applied to the open game. Reconnecting would end a run of several games, and a
 * setup that only watches would take over the player's civilization.
 */
const canApply = computed(() => !!props.setup && !props.setup.autoPlay && !(props.setup.repetition && props.setup.repetition !== 1) &&
  !(next.value ?? saved.value)?.autoPlay);

/** What waits to be applied, or ''. A list that has not loaded the version in use yet is older than it. */
const pending = computed(() => {
  if (!live.value) return '';
  if (next.value) return `${next.value.name} is next`;
  if (!saved.value || saved.value.updatedAt <= ((props.setup as Partial<SessionConfigEntry>).updatedAt ?? '')) return '';
  return canApply.value ? 'Changes saved' : 'Changes saved for your next game';
});

/* ---- Keyboard focus ---- */

const heading = ref<HTMLElement | null>(null);
/** Whether the player last acted here, so the focus belongs here when the buttons change. */
let acted = false;

/** Note whether the focus is here, or was here when its button went away. */
function followFocus({ type, relatedTarget }: FocusEvent): void {
  acted = type === 'focusin' || !relatedTarget;
}

/** Move the focus to the title when the button the player used is gone. */
watch([() => props.playing, loaded, pending], async () => {
  await nextTick();
  if (acted && (!document.activeElement || document.activeElement === document.body)) heading.value?.focus({ preventScroll: true });
});

/** Bring the top of the page into view and give it the focus. */
function focus(): void {
  heading.value?.focus();
}
defineExpose({ focus });

/** Send a start, and keep the focus here afterwards. */
function play(way: PlayWay): void {
  acted = true;
  emit('play', way);
}
</script>

<template>
  <section class="play-header" aria-labelledby="play-title" @focusin="followFocus" @focusout="followFocus">
    <div class="play-text">
      <h1 id="play-title" ref="heading" tabindex="-1">{{ title }}</h1>

      <div v-if="state" class="play-state">
        <i v-if="state.problem || state.icon" :class="state.problem ? 'pi pi-exclamation-triangle' : state.icon" aria-hidden="true" />
        <span :class="{ 'text-muted': !state.problem }" :role="state.problem ? 'alert' : playing ? 'status' : undefined">{{ state.text }}</span>
        <Button v-if="state.problem" label="Logs" severity="secondary" @click="$emit('logs')" />
      </div>
      <div v-else-if="playing" class="play-state">
        <span v-if="session?.turn !== undefined" class="play-turn">Turn {{ session.turn }}</span>
        <Tag v-if="session?.state === 'recovering'" role="status" severity="warn" icon="pi pi-spinner pi-spin" value="Recovering" />
        <Tag v-if="session?.paused" role="status" severity="warn" icon="pi pi-pause" value="Paused" />
      </div>

      <ul v-if="players" class="play-players">
        <li v-for="line in players.lines" :key="line.lead">
          <svg viewBox="-21 -23 42 46" :class="line.lead" aria-hidden="true">
            <polygon class="map-seat" points="19.1,-11 19.1,11 0,22 -19.1,11 -19.1,-11 0,-22" />
            <text v-if="line.lead === 'you'" class="map-person">&#xe939;</text>
            <text v-else>{{ line.count }}</text>
          </svg>
          <span><span v-if="line.says" class="play-says">{{ line.says }} </span>{{ line.label }}</span>
        </li>
      </ul>

      <div v-if="playing && launch?.needsMods && !loaded" class="play-notice">
        <span>If the mods are off, choose <strong>Mods</strong> in Civ V’s main menu and turn on (1) Community Patch, (2) Vox Populi, (3a) VP - EUI Compatibility Files and (5) Vox Deorum. Then choose <strong>Next</strong> and <strong>Single Player</strong>.</span>
      </div>
      <div v-if="pending" class="play-notice" role="status">
        <span>{{ pending }}</span>
        <Button v-if="canApply" label="Apply now" :loading="loading" @click="$emit('apply')" />
        <Button v-if="next && saved && !saved.autoPlay" label="Undo" severity="secondary" text :disabled="loading" @click="$emit('undo', saved)" />
      </div>

      <div v-if="playing" class="play-actions">
        <template v-if="loaded">
          <Button
            :label="session?.paused ? 'Resume' : 'Pause'" :icon="session?.paused ? 'pi pi-play' : 'pi pi-pause'" :severity="session?.paused && !pending ? undefined : 'secondary'"
            :disabled="!canTogglePause" :loading="loading" @click="$emit('togglePause')"
          />
          <Button label="Players" icon="pi pi-users" severity="secondary" :disabled="loading || applying" @click="$emit('viewPlayers')" />
        </template>
        <Button label="Stop" icon="pi pi-stop" severity="danger" outlined :disabled="applying" :loading="loading" @click="$emit('stop')" />
      </div>
      <div v-else-if="setup" class="play-actions play-ways">
        <Button :label="isWatchOnly(setup) ? 'Watch a new game' : `Quick start (${majorSeats(setup)} players)`" icon="pi pi-play" :disabled="!!busy" :loading="busy === 'new'" @click="play('new')" />
        <Button v-if="!setup.autoPlay" label="Open Civ V" icon="pi pi-external-link" severity="secondary" :disabled="!!busy" :loading="busy === 'open'" @click="play('open')" />
      </div>
      <div v-else class="play-actions play-ways">
        <Button label="New setup" icon="pi pi-plus" @click="$emit('newSetup')" />
      </div>
    </div>

    <PlayerMap
      :name="setup?.id ?? setup?.name ?? ''" :person="!!players?.person" :llm="players?.llm ?? 0" :vp="players?.vp ?? 0"
      :dimmed="playing && (!loaded || !!session?.paused || !!applying)"
    />
  </section>
</template>
