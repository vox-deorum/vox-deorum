<script setup lang="ts">
/** Creates or changes a saved setup: the players, how LLM leaders think, the game and its streaming options. */

import { computed, nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import Dialog from 'primevue/dialog';
import InputNumber from 'primevue/inputnumber';
import InputText from 'primevue/inputtext';
import Select from 'primevue/select';
import { useConfirm } from 'primevue/useconfirm';
import { civilizationNames } from '@vox/game/civilizations';
import { mapName, maxCityStates, maxMajors, namedGameSettings, type NamedGameSetting } from '@vox/game/game-settings';
import LeaderOptions from './LeaderOptions.vue';
import SetupSelect from './SetupSelect.vue';
import { api } from '@/api/client';
import type { LeaderChoices } from '@/stores/leader-choices';
import { errorMessage } from '@/utils/errors';
import { plural, type PlayerLead } from '@/utils/session-summary';
import {
  customModel, mapKey, optionKeys, readSetup, seedProblem, victoryNames, writeSetup,
  type LeaderOptions as Options, type PlayerRow, type SetupForm,
} from '@/utils/setup-form';
import type { MapOption, StrategistSessionConfig } from '@/utils/types';

const props = defineProps<{
  visible: boolean;
  /** The setup to start from. */
  setup: StrategistSessionConfig;
  /** Whether this changes a saved setup. Otherwise it saves a new one. */
  editing: boolean;
  /** Names of the other setups. */
  otherNames: readonly string[];
  choices: LeaderChoices;
}>();
const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
  (event: 'saved', setup: StrategistSessionConfig, start: boolean): void;
}>();

const confirm = useConfirm();
const form = ref<SetupForm>(readSetup(props.setup));
/** The setup as it would be saved before any change, to notice changes on closing. */
const original = ref('');
const openRows = ref(new Set<number>());
const maps = ref<MapOption[]>([]);
const mapProblem = ref('');
const saving = ref(false);
const saveError = ref('');
const table = ref<HTMLElement | null>(null);

/** Options that use the same text as label and value. */
const named = (setting: NamedGameSetting) => Object.keys(namedGameSettings[setting].names).map(name => ({ label: name, value: name }));
const lastUsed = { label: 'Last used in Civ V', value: '' };
const productions = [
  { label: 'Default', value: 'none' }, { label: 'Test', value: 'test' },
  { label: 'Livestream', value: 'livestream' }, { label: 'Recording', value: 'recording' },
];

/** The installed maps, plus the setup's own when it is not among them. */
const mapOptions = computed(() => {
  const options = maps.value.map(({ name, script }) => ({ label: name, value: script }));
  const current = form.value.game.map;
  if (current && !options.some(option => option.value === current)) options.push({ label: mapName(current), value: current });
  return [lastUsed, ...options.sort((left, right) => left.label.localeCompare(right.label))];
});

/** Load the installed maps once, and use the listed path for the setup's map so it shows as chosen. */
async function loadMaps(): Promise<void> {
  if (!maps.value.length) {
    mapProblem.value = '';
    try {
      maps.value = (await api.getMaps()).maps;
    } catch (caught) {
      mapProblem.value = errorMessage(caught, 'Could not load the list of maps.');
    }
  }
  const listed = maps.value.find(({ script }) => mapKey(script) === mapKey(form.value.game.map));
  if (!listed || listed.script === form.value.game.map) return;
  const unchanged = snapshot() === original.value;
  form.value.game.map = listed.script;
  if (unchanged) original.value = snapshot();
}

/** The setup as it would be saved now. */
function snapshot(): string {
  return JSON.stringify(writeSetup(form.value, props.setup));
}

watch(() => props.visible, visible => {
  if (!visible) return;
  form.value = readSetup(props.setup);
  original.value = snapshot();
  openRows.value = new Set();
  saveError.value = '';
  void loadMaps();
}, { immediate: true });

/* ---- Players ---- */

/** Who can lead a row. Only the first player can be a person, unless the setup file already says otherwise. */
function leads(row: PlayerRow, index: number): Array<{ label: string; value: PlayerLead }> {
  return [
    ...(index === 0 ? [{ label: 'You', value: 'you' as const }] : []),
    ...(index === 0 || row.lead === 'direct' ? [{ label: 'You set strategy', value: 'direct' as const }] : []),
    { label: 'LLM', value: 'llm' }, { label: 'Vox Populi', value: 'vp' },
  ];
}

/** The civilizations for a row. One that another row has cannot be picked twice. */
function civilizations(row: PlayerRow): Array<{ label: string; value: string; taken: boolean }> {
  const taken = new Set(form.value.players.filter(other => other !== row).map(other => other.civilization));
  const options = Object.entries(civilizationNames).map(([value, label]) => ({ label, value, taken: taken.has(value) }));
  // A mod may add civilizations that only the setup file can name.
  if (row.civilization && !civilizationNames[row.civilization]) options.push({ label: row.civilization, value: row.civilization, taken: false });
  return [{ label: 'Random', value: '', taken: false }, ...options];
}

/** Change who leads a row. Options for the last kind of leader do not carry over. */
function setLead(row: PlayerRow, lead: PlayerLead): void {
  row.lead = lead;
  row.own = {};
}

/** Say what a row does differently from the shared options. */
function difference({ own, lead }: PlayerRow): string {
  const parts: string[] = [];
  const { strategists, models } = props.choices;
  if (own.model !== undefined) {
    parts.push(own.model === customModel ? 'Models set in the setup file'
      : own.model === '' ? 'Default model' : models.find(model => model.id === own.model)?.name ?? own.model);
  }
  if (own.style !== undefined) parts.push((strategists.find(agent => agent.name === own.style)?.displayName ?? own.style).replace(/ LLM Strategist$/, ''));
  if (own.everyTurns !== undefined) parts.push(own.everyTurns === 1 ? 'every turn' : `every ${own.everyTurns} turns`);
  if (own.interruption !== undefined) parts.push(own.interruption === 'none' ? 'not after big events' : 'after big events');
  return optionKeys(lead).length ? parts.join(', ') : '';
}

/** Show or hide a row's own options. */
function toggleOptions(row: PlayerRow): void {
  const open = new Set(openRows.value);
  if (!open.delete(row.id)) open.add(row.id);
  openRows.value = open;
}

/** Add a Vox Populi leader and move to it. */
async function addPlayer(): Promise<void> {
  const { players } = form.value;
  players.push({ id: Math.max(...players.map(row => row.id)) + 1, lead: 'vp', civilization: '', own: {} });
  await focusRow(players.length - 1);
}

/** Remove a row. The next one moves up and keeps its leader, so a person in row 1 leaves an observed game. */
async function removePlayer(index: number): Promise<void> {
  form.value.players.splice(index, 1);
  await focusRow(Math.min(index, form.value.players.length - 1));
}

/** Put the keyboard focus on a row's first choice after the table changed. */
async function focusRow(index: number): Promise<void> {
  await nextTick();
  table.value?.querySelectorAll('.setup-player')[index]?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
}

const total = computed(() => form.value.players.length + form.value.players.length % 2);
const hasLlm = computed(() => form.value.players.some(row => row.lead === 'llm'));
const hasDirect = computed(() => form.value.players.some(row => row.lead === 'direct'));
/** What the rows make of the game. */
const role = computed(() => {
  const seat = form.value.players.findIndex(row => row.lead === 'direct');
  if (form.value.players[0]!.lead === 'you') return `You play against ${plural(total.value - 1, 'rival')}.`;
  if (seat >= 0) return `You set the strategy for player ${seat + 1}, and the game moves its units.`;
  return `You are watching: ${total.value} civilizations play themselves.`;
});

/* ---- Saving ---- */

/** Compare names as the files they become, with or without .json. Windows ignores their case. */
const fileName = (name: string): string => name.trim().replace(/[/\\:*?"<>|]/g, '_').replace(/\.json$/, '').toLowerCase();
const nameProblem = computed(() => {
  const name = fileName(form.value.name);
  if (!name) return 'Give this setup a name.';
  return props.otherNames.some(other => fileName(other) === name) ? 'Another setup has this name.' : '';
});
const seedsProblem = computed(() => seedProblem(form.value.run));
const canSave = computed(() => !nameProblem.value && !seedsProblem.value && !saving.value);

/** Save the setup, then hand it to the Play page to list and maybe start. */
async function save(start: boolean): Promise<void> {
  if (!canSave.value) return;
  saving.value = true;
  saveError.value = '';
  try {
    const setup = writeSetup(form.value, props.setup);
    const { filename } = await api.saveSessionConfig(setup.name, setup, props.editing ? props.setup.name : undefined);
    // The server may replace characters a file name cannot have.
    setup.name = filename.replace(/\.json$/, '');
    emit('saved', setup, start);
    emit('update:visible', false);
  } catch (caught) {
    saveError.value = errorMessage(caught, 'The setup could not be saved.');
  } finally {
    saving.value = false;
  }
}

/** Close the editor, asking first when changes would be lost. */
function close(): void {
  if (saving.value) return;
  if (snapshot() === original.value) {
    emit('update:visible', false);
    return;
  }
  confirm.require({
    header: 'Discard your changes?',
    message: `“${form.value.name.trim() || 'This setup'}” has changes that are not saved.`,
    rejectLabel: 'Keep editing',
    acceptLabel: 'Discard',
    rejectProps: { severity: 'secondary' },
    acceptProps: { severity: 'danger' },
    defaultFocus: 'reject',
    accept: () => emit('update:visible', false),
  });
}
</script>

<template>
  <Dialog :visible="visible" modal class="setup-editor" :dismissableMask="false" aria-labelledby="setup-editor-title" @update:visible="close">
    <template #header>
      <div class="setup-editor-header">
        <h2 id="setup-editor-title" tabindex="-1" autofocus>{{ editing ? 'Edit setup' : 'New setup' }}</h2>
        <InputText v-model="form.name" aria-label="Setup name" maxlength="60" :invalid="!!nameProblem" aria-describedby="setup-editor-note" />
      </div>
    </template>

    <div class="setup-editor-body">
      <section aria-labelledby="setup-players">
        <div class="setup-section-head">
          <h3 id="setup-players">Players</h3>
          <Button label="Add player" icon="pi pi-plus" severity="secondary" :disabled="form.players.length >= maxMajors" @click="addPlayer" />
        </div>
        <p class="setup-role" role="status">{{ role }}</p>
        <ol ref="table" class="setup-players">
          <li v-for="(row, index) in form.players" :key="row.id" class="setup-player">
            <b>{{ index + 1 }}</b>
            <Select
              :modelValue="row.lead" :options="leads(row, index)" optionLabel="label" optionValue="value"
              :ariaLabel="`Who leads player ${index + 1}`" @update:modelValue="setLead(row, $event)"
            />
            <Select
              v-model="row.civilization" class="setup-player-civ" :options="civilizations(row)" optionLabel="label" optionValue="value" optionDisabled="taken" placeholder="Random"
              :ariaLabel="`Civilization of player ${index + 1}`"
            />
            <Button
              v-if="optionKeys(row.lead).length" icon="pi pi-sliders-h" severity="secondary" text title="How this leader thinks"
              :aria-label="`How player ${index + 1} thinks`" :aria-expanded="openRows.has(row.id)" @click="toggleOptions(row)"
            />
            <span v-else />
            <Button
              icon="pi pi-times" severity="danger" text title="Remove" :aria-label="`Remove player ${index + 1}`"
              :disabled="form.players.length <= 2" @click="removePlayer(index)"
            />
            <div v-if="openRows.has(row.id) && optionKeys(row.lead).length" class="setup-player-own">
              <LeaderOptions v-model="row.own" :choices="choices" :shared="form.shared" :paceOnly="row.lead === 'direct'" />
            </div>
            <span v-else-if="difference(row)" class="setup-player-difference">{{ difference(row) }}</span>
          </li>
          <li v-if="form.players.length % 2" class="setup-player text-muted">
            <b>{{ form.players.length + 1 }}</b>
            <span class="setup-player-difference">Vox Populi. Civ V needs an even number.</span>
          </li>
        </ol>
      </section>

      <div class="setup-editor-side">
        <section v-if="hasLlm || hasDirect" aria-labelledby="setup-leaders">
          <div class="setup-section-head"><h3 id="setup-leaders">{{ hasLlm ? 'LLM leaders' : 'Your strategy' }}</h3></div>
          <LeaderOptions :modelValue="form.shared" :choices="choices" :paceOnly="!hasLlm" @update:modelValue="form.shared = { ...form.shared, ...$event } as Options" />
        </section>
        <section aria-labelledby="setup-game">
          <div class="setup-section-head"><h3 id="setup-game">Game</h3></div>
          <div class="setup-fields">
            <SetupSelect v-model="form.game.map" label="Map" :options="mapOptions" />
            <SetupSelect v-model="form.game.size" label="Size" :options="named('mapSize')" />
            <SetupSelect v-model="form.game.difficulty" label="Difficulty" :options="[lastUsed, ...named('difficulty')]" />
            <SetupSelect v-model="form.game.speed" label="Speed" :options="[lastUsed, ...named('speed')]" />
            <p v-if="mapProblem" class="setup-help setup-field-wide" role="status">{{ mapProblem }}</p>
          </div>
          <details class="setup-more">
            <summary><i class="pi pi-chevron-right" aria-hidden="true" />More rules</summary>
            <div class="setup-fields">
              <SetupSelect v-model="form.game.era" label="Starting era" :options="named('era')" />
              <SetupSelect v-model="form.game.climate" label="Climate" :options="named('climate')" />
              <SetupSelect v-model="form.game.seaLevel" label="Sea level" :options="named('seaLevel')" />
              <div class="setup-field">
                <label for="setup-city-states">City-states</label>
                <InputNumber inputId="setup-city-states" v-model="form.game.cityStates" :min="0" :max="maxCityStates" placeholder="Civ V decides" />
              </div>
              <fieldset class="setup-field setup-field-wide setup-victories">
                <legend>Victories</legend>
                <div v-for="victory in victoryNames" :key="victory" class="setup-check">
                  <Checkbox v-model="form.game.victories" :inputId="`setup-victory-${victory}`" :value="victory" />
                  <label :for="`setup-victory-${victory}`">{{ victory }}</label>
                </div>
                <p v-if="!form.game.victories.length" class="setup-help">With none chosen, the game uses the ones last chosen in Civ V.</p>
              </fieldset>
            </div>
          </details>
        </section>
      </div>

      <details class="setup-more setup-editor-wide">
        <summary><i class="pi pi-chevron-right" aria-hidden="true" />Streaming and repeats</summary>
        <div class="setup-stream">
          <SetupSelect v-model="form.run.production" label="Production" :options="productions" />
          <div class="setup-field">
            <label for="setup-repeats">Games in a row</label>
            <InputNumber :modelValue="form.run.repeats" inputId="setup-repeats" :min="1" :max="100" :disabled="form.run.untilDone" @update:modelValue="form.run.repeats = $event ?? 1" />
            <div class="setup-check">
              <Checkbox v-model="form.run.untilDone" inputId="setup-until-done" binary />
              <label for="setup-until-done">Until every seat and seed is played</label>
            </div>
          </div>
          <div class="setup-field">
            <span class="setup-label">Seats</span>
            <div class="setup-check">
              <Checkbox v-model="form.run.rotate" inputId="setup-rotate" binary />
              <label for="setup-rotate">Rotate between games</label>
            </div>
          </div>
          <div class="setup-field">
            <label for="setup-map-seeds">Map seeds</label>
            <InputText id="setup-map-seeds" v-model="form.run.mapSeeds" placeholder="Random, or 1, 2, 3" :invalid="!!seedsProblem" />
          </div>
          <div class="setup-field">
            <label for="setup-game-seeds">Game seeds</label>
            <InputText id="setup-game-seeds" v-model="form.run.gameSeeds" placeholder="Random, or 1, 2, 3" :invalid="!!seedsProblem" />
          </div>
        </div>
      </details>
    </div>

    <template #footer>
      <div class="setup-editor-footer">
        <p id="setup-editor-note" :class="{ 'setup-problem': saveError || nameProblem || seedsProblem }" role="status">
          {{ saveError || nameProblem || seedsProblem || (editing ? 'Saved games from this setup will change too.' : '') }}
        </p>
        <Button label="Save" severity="secondary" :disabled="!canSave" @click="save(false)" />
        <Button label="Save and start" :disabled="!canSave" :loading="saving" @click="save(true)" />
      </div>
    </template>
  </Dialog>
</template>
