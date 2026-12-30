<script setup lang="ts">
/** The player's saved setups. One goes to the top of the page to be played, or to the running game. */

import { onMounted, onUnmounted, reactive } from 'vue';
import Button from 'primevue/button';
import Menu from 'primevue/menu';
import Message from 'primevue/message';
import ProgressSpinner from 'primevue/progressspinner';
import Tag from 'primevue/tag';
import Toolbar from 'primevue/toolbar';
import { gameOptions, watchGameOptions } from '@/stores/game-options';
import { describeGame, describePlayers, isWatchOnly } from '@/utils/session-summary';
import type { SessionConfigEntry } from '@/utils/types';

const props = defineProps<{
  /** The saved setups, in the order to show them. */
  setups: readonly SessionConfigEntry[];
  loading: boolean;
  error: string | null;
  /** Whether a start or a switch is on its way. */
  busy: boolean;
  /** The setup at the top of the page while no game runs. */
  chosen?: SessionConfigEntry;
  /** Whether a game runs or is on its way. */
  playing: boolean;
  /** Whether that game is loaded. */
  loaded: boolean;
  /** Whether the running game can get another setup. */
  canSwitch: boolean;
  /** The ID of the setup the running game uses. */
  used?: string;
  /** The ID of the setup the running game was switched to. */
  next?: string;
}>();
const emit = defineEmits<{
  create: [];
  /** Bring a setup to the top of the page. */
  choose: [setup: SessionConfigEntry];
  /** Give the running game this setup. */
  use: [setup: SessionConfigEntry];
  edit: [setup: SessionConfigEntry];
  duplicate: [setup: SessionConfigEntry];
  delete: [setup: SessionConfigEntry];
}>();

/** Whether the running game uses this setup. */
const isUsed = ({ id }: SessionConfigEntry): boolean => props.playing && id !== undefined && id === props.used;
/** Whether the running game gets this setup next. */
const isNext = ({ id }: SessionConfigEntry): boolean => props.playing && id !== undefined && id === props.next;
/** Whether this setup is the one at the top of the page. */
const isShown = (setup: SessionConfigEntry): boolean => props.playing ? isUsed(setup) : setup === props.chosen;
/** Whether the running game can get this setup. One that only watches would take over the player's civilization. */
const canUse = (setup: SessionConfigEntry): boolean => props.canSwitch && !setup.autoPlay && !isUsed(setup) && !isNext(setup);

/** The menu of each setup, by file name. */
const menus = new Map<string, InstanceType<typeof Menu>>();
/** Whose menu is open, by file name. */
const open = reactive(new Set<string>());

/** What a setup's menu offers. A setup the running game needs cannot be deleted. */
const menuItems = (setup: SessionConfigEntry) => [
  { label: 'Duplicate', icon: 'pi pi-copy', command: () => emit('duplicate', setup) },
  { label: 'Delete', icon: 'pi pi-trash', class: 'setup-delete', disabled: isUsed(setup) || isNext(setup), command: () => emit('delete', setup) },
];

/** Keep a setup's menu at hand while its row is shown. */
function holdMenu(setup: SessionConfigEntry, menu: unknown): void {
  if (menu) menus.set(setup.filename, menu as InstanceType<typeof Menu>);
  else menus.delete(setup.filename);
}

// The summaries use the names of the player's game.
let releaseOptions: (() => void) | undefined;
onMounted(() => { releaseOptions = watchGameOptions(); });
onUnmounted(() => releaseOptions?.());
</script>

<template>
  <section class="panel-container h-auto setups-panel" aria-labelledby="setups-title">
    <Toolbar>
      <template #start><h3 id="setups-title">Your setups</h3></template>
      <template #end><Button label="New setup" icon="pi pi-plus" severity="secondary" :disabled="busy" @click="$emit('create')" /></template>
    </Toolbar>

    <div v-if="loading && setups.length === 0" class="table-loading"><ProgressSpinner /><span class="ml-2">Loading your setups...</span></div>
    <Message v-else-if="error" severity="error" :closable="false" class="m-3">{{ error }}</Message>
    <ul v-else class="setup-list">
      <li v-for="setup in setups" :key="setup.filename" :class="{ 'setup-shown': isShown(setup), 'setup-usable': canUse(setup) }">
        <component
          :is="playing ? 'div' : 'button'" class="setup-facts" :type="playing ? undefined : 'button'"
          :aria-pressed="playing ? undefined : isShown(setup)" :disabled="!playing && busy ? true : undefined"
          @click="!playing && $emit('choose', setup)"
        >
          <span class="setup-name">
            <span>{{ setup.name }}</span>
            <Tag v-if="isUsed(setup)" :severity="loaded ? 'success' : 'info'" :value="loaded ? 'Playing' : 'Starting'" />
            <Tag v-if="isNext(setup)" severity="info" value="Next" />
            <Tag v-if="isWatchOnly(setup)" severity="secondary" value="Watch only" />
          </span>
          <span>{{ describePlayers(setup) }}</span>
          <span class="text-muted text-small">{{ describeGame(setup, gameOptions) }}</span>
        </component>
        <div class="setup-actions">
          <Button v-if="canUse(setup)" label="Use in this game" severity="secondary" :disabled="busy" :aria-label="`Use in this game: ${setup.name}`" @click="$emit('use', setup)" />
          <Button icon="pi pi-pencil" severity="secondary" text :disabled="!playing && busy" :aria-label="`Edit ${setup.name}`" @click="$emit('edit', setup)" />
          <Button
            icon="pi pi-ellipsis-h" severity="secondary" text :disabled="!playing && busy" :aria-label="`More for ${setup.name}`" aria-haspopup="true"
            :aria-expanded="open.has(setup.filename)" @click="menus.get(setup.filename)?.toggle($event)"
          />
          <Menu
            :ref="menu => holdMenu(setup, menu)" popup :model="menuItems(setup)" :aria-label="`More for ${setup.name}`"
            @show="open.add(setup.filename)" @hide="open.delete(setup.filename)"
          />
        </div>
      </li>
    </ul>
  </section>
</template>
