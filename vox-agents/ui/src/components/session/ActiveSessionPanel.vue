<script setup lang="ts">
/** The running game: the setup it really uses, and what the player can do with it. */

import { computed, ref } from 'vue';
import Button from 'primevue/button';
import Menu from 'primevue/menu';
import Message from 'primevue/message';
import Tag from 'primevue/tag';
import { optionName, settingKey } from '@/presentation/game-options';
import { gameOptions } from '@/stores/game-options';
import type { LeaderChoices } from '@/stores/leader-choices';
import { countLlmLeaders, countVpLeaders, describeLeaders, describePlayers, isWatchOnly, leadOf, plural, usesLlm } from '@/utils/session-summary';
import { customModel, readSetup } from '@/utils/setup-form';
import type { SessionConfigEntry, SessionStatus, StrategistSessionConfig } from '@/utils/types';

const props = defineProps<{
  session: SessionStatus;
  loading: boolean;
  /** The saved setups. */
  setups: readonly SessionConfigEntry[];
  choices: LeaderChoices;
  /** Whether the session is reconnecting to the open game with its setup as it is now. */
  applying?: boolean;
}>();

const emit = defineEmits<{
  viewPlayers: [];
  togglePause: [];
  stop: [];
  edit: [setup: SessionConfigEntry];
  /** Give this game another setup. The one in use takes an earlier switch back. */
  switch: [setup: SessionConfigEntry];
  /** Reconnect to the open game, so that it gets its setup as it is now. */
  apply: [];
}>();

/** The setup as this game uses it. The dashboard only runs strategist sessions. */
const used = computed(() => props.session.config as StrategistSessionConfig);

/** How the player left the game, while the session waits for the next one. Quitting Civ V ends the session instead. */
const waitingAfter = computed(() => {
  const { state, playerLeft } = props.session;
  const waits = state === 'starting' || state === 'running' || state === 'recovering';
  return waits && playerLeft !== 'quit' ? playerLeft : undefined;
});

/** Whether the player has to start or load a game in Civ V. */
const needsGame = computed(() => waitingAfter.value === 'menu' ||
  (props.session.state === 'starting' && !props.session.gameID && used.value.gameMode === 'wait'));

/** Whether a game is loaded, so its turn and its setup are known. */
const hasGame = computed(() => !!props.session.gameID && !waitingAfter.value);

/** Whether the game runs, so its setup can be switched or applied again. */
const live = computed(() => hasGame.value && props.session.state === 'running' && !props.applying);

/** Whether pause or resume is available for the current session state. */
const canTogglePause = computed(() => !props.applying && ['running', 'recovering'].includes(props.session.state));

/** Map the session state to a PrimeVue severity. */
const stateSeverity = computed(() => {
  if (props.applying || waitingAfter.value) return 'info';
  switch (props.session.state) {
    case 'starting': return 'info';
    case 'running': return 'success';
    case 'recovering':
    case 'stopping': return 'warn';
    case 'error': return 'danger';
    default: return undefined;
  }
});

/** Show the state in words, such as Running, or that Civ V has no game yet. */
const stateLabel = computed(() => {
  if (props.applying) return 'Applying';
  if (needsGame.value) return 'Waiting for your game';
  if (waitingAfter.value) return 'Loading a game';
  return props.session.state.charAt(0).toUpperCase() + props.session.state.slice(1);
});

/** Format the time elapsed since the session started. */
const elapsedTime = computed(() => {
  const elapsed = Math.max(0, Math.floor((Date.now() - new Date(props.session.startTime).getTime()) / 1000));
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor((elapsed % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return minutes > 0 ? `${minutes}m` : `${elapsed}s`;
});

/* ---- Who leads ---- */

/** The models of the LLM leaders by name, and their pace when they share one. */
const llmDetails = computed(() => {
  const { models, defaultModel } = props.choices;
  const { players, shared } = readSetup(used.value);
  const llm = players.filter(row => row.lead === 'llm').map(row => ({ ...shared, ...row.own }));
  /** A model's name, or its ID when it is not offered. The settings can give each thinking style its own default. */
  const modelName = (id: string, style: string): string => id === customModel ? 'models from the setup file'
    : id ? models.find(model => model.id === id)?.name ?? id
      : (style === 'simple-strategist' && defaultModel?.name) || 'default model';
  const names = [...new Set(llm.map(options => modelName(options.model, options.style)))].join(', ');
  const { everyTurns, interruption } = llm[0] ?? shared;
  if (llm.some(options => options.everyTurns !== everyTurns || options.interruption !== interruption)) return names;
  return `${names}, every ${everyTurns === 1 ? 'turn' : plural(everyTurns, 'turn')}${interruption === 'none' ? '' : ' and after big events'}`;
});

/**
 * How many leaders Vox Populi plays, or undefined when only the game knows. A game the player opened lists
 * every computer player, unless it has no LLM at all.
 */
const vpLeaders = computed(() => {
  if (!props.session.gameID || used.value.gameMode !== 'wait') return countVpLeaders(used.value);
  return usesLlm(used.value) ? Object.entries(used.value.llmPlayers).filter(([, player]) => leadOf(player) === 'vp').length : undefined;
});

/** The lines that say who leads, from the setup the game really uses. */
const lines = computed(() => {
  const llm = countLlmLeaders(used.value);
  const tactics = used.value.game?.tacticalSearchDifficulty;
  return [
    ...(used.value.autoPlay && !isWatchOnly(used.value) ? [{ icon: 'pi pi-user', title: 'You set strategy', detail: '' }] : []),
    ...(llm ? [{ icon: 'pi pi-sparkles', title: describeLeaders(llm), detail: llmDetails.value }] : []),
    ...(vpLeaders.value === 0 ? [] : [{
      icon: 'pi pi-users', title: vpLeaders.value ? plural(vpLeaders.value, 'Vox Populi leader') : 'Vox Populi leaders',
      detail: usesLlm(used.value) ? 'with LLM diplomats' : '',
    }]),
    ...(tactics ? [{ icon: 'pi pi-compass', title: optionName(gameOptions.value?.difficulties, settingKey('difficulty', tactics)), detail: 'tactics' }] : []),
  ];
});

/* ---- Changing the setup ---- */

/** The setup in use as it is saved now. */
const saved = computed(() => props.setups.find(setup => setup.id !== undefined && setup.id === used.value.id));
/** The setup this game gets the next time it is opened, after a switch. */
const next = computed(() => props.setups.find(setup => setup.id !== undefined && setup.id === props.session.nextSetup));

/**
 * Whether the setup can be applied to the open game. Reconnecting would end a run of several games, and a
 * setup that only watches would take over the player's civilization.
 */
const canApply = computed(() => !used.value.autoPlay && !(used.value.repetition && used.value.repetition !== 1) &&
  !(next.value ?? saved.value)?.autoPlay);

/** What waits to be applied, or ''. A list that has not loaded the version in use yet is older than it. */
const pending = computed(() => {
  if (!live.value) return '';
  if (next.value) return `“${next.value.name}” is next.`;
  if (!saved.value || saved.value.updatedAt <= (used.value.updatedAt ?? '')) return '';
  return canApply.value ? 'Changes saved.' : 'Changes saved for your next game.';
});

const menu = ref<InstanceType<typeof Menu> | null>(null);
const menuOpen = ref(false);
/** The setups this game can have. One that only watches would take over the player's civilization. */
const menuItems = computed(() => props.setups.filter(setup => !setup.autoPlay).map(setup => ({
  label: setup.name,
  detail: describePlayers(setup),
  chosen: setup === (next.value ?? saved.value),
  command: () => emit('switch', setup),
})));
</script>

<template>
  <section class="panel-container session-panel" aria-label="Your game">
    <div class="session-head">
      <h3>{{ used.name }}</h3>
      <Tag role="status" :severity="stateSeverity" :icon="applying || (session.state === 'starting' && !needsGame) ? 'pi pi-spinner pi-spin' : undefined" :value="stateLabel" />
      <Tag v-if="session.paused && !applying" severity="warn" icon="pi pi-pause" value="Paused" />
      <span v-if="hasGame" class="session-time">Turn {{ session.turn }} · {{ elapsedTime }}</span>
    </div>

    <p v-if="needsGame && !applying" class="session-hint">Start or load a game in Civ V.</p>
    <p v-else-if="session.state === 'starting' && !applying" class="session-hint">Your new game loads by itself.</p>

    <Message v-if="session.error" severity="error" :closable="false">
      <strong>Error</strong> {{ session.error }}
    </Message>

    <ul class="session-leaders">
      <li v-for="line in lines" :key="line.icon">
        <i :class="line.icon" aria-hidden="true" />
        <span><strong>{{ line.title }}</strong> <span class="text-muted">{{ line.detail }}</span></span>
      </li>
    </ul>

    <div v-if="pending" class="session-pending" role="status">
      <span>{{ pending }}</span>
      <Button v-if="canApply" label="Apply now" :loading="loading" @click="$emit('apply')" />
    </div>

    <div class="session-actions">
      <template v-if="hasGame">
        <Button v-if="saved" label="Edit" icon="pi pi-pencil" severity="secondary" :disabled="applying" @click="$emit('edit', saved)" />
        <template v-if="!used.autoPlay">
          <Button
            label="Switch" icon="pi pi-arrow-right-arrow-left" severity="secondary" :disabled="!live || loading"
            aria-haspopup="true" :aria-expanded="menuOpen" aria-controls="session-setups" @click="menu?.toggle($event)"
          />
          <Menu id="session-setups" ref="menu" popup class="session-setups" :model="menuItems" aria-label="Setup for this game" @show="menuOpen = true" @hide="menuOpen = false">
            <template #item="{ item, props: itemProps }">
              <a v-bind="itemProps.action" :aria-current="item.chosen || undefined">
                <i class="pi pi-check" aria-hidden="true" />
                <span><strong>{{ item.label }}</strong><span class="text-muted text-small">{{ item.detail }}</span></span>
              </a>
            </template>
          </Menu>
        </template>
      </template>
      <span class="session-gap" />
      <template v-if="hasGame">
        <Button label="Players" icon="pi pi-users" severity="secondary" :disabled="loading || applying" @click="$emit('viewPlayers')" />
        <Button
          :label="session.paused ? 'Resume' : 'Pause'" :icon="session.paused ? 'pi pi-play' : 'pi pi-pause'" severity="secondary"
          :disabled="!canTogglePause" :loading="loading" @click="$emit('togglePause')"
        />
      </template>
      <Button label="Stop" icon="pi pi-stop" severity="danger" outlined :disabled="applying" :loading="loading" @click="$emit('stop')" />
    </div>

    <details class="setup-more session-details">
      <summary><i class="pi pi-chevron-right" aria-hidden="true" />Details</summary>
      <dl class="panel-facts">
        <div><dt>Session ID</dt><dd>{{ session.id }}</dd></div>
        <div v-if="session.gameID"><dt>Game ID</dt><dd>{{ session.gameID }}</dd></div>
        <div><dt>You are</dt><dd>{{ isWatchOnly(used) ? 'Watching' : 'Playing' }}</dd></div>
        <div v-if="used.repetition"><dt>Games in a row</dt><dd>{{ used.repetition === 'auto' ? 'Until every seat and seed is played' : used.repetition }}</dd></div>
      </dl>
    </details>
  </section>
</template>
