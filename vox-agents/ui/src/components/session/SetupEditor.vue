<script setup lang="ts">
/** Creates or changes a saved setup: the players, how LLM leaders think, the game and its streaming options. */

import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import Dialog from 'primevue/dialog';
import InputNumber from 'primevue/inputnumber';
import InputText from 'primevue/inputtext';
import Select from 'primevue/select';
import { useConfirm } from 'primevue/useconfirm';
import { maxCityStates, maxMajors } from '@vox/game/game-settings';
import LeaderOptions from './LeaderOptions.vue';
import SetupOption from './SetupOption.vue';
import SetupSelect from './SetupSelect.vue';
import { api } from '@/api/client';
import { choicesOf, mapChoices, mapOf, tacticalDifficulties } from '@/presentation/game-options';
import { gameOptions, gameOptionsState, watchGameOptions } from '@/stores/game-options';
import type { LeaderChoices } from '@/stores/leader-choices';
import { adoptMainAi, modelCatalog, serviceSetupRequest, watchModelCatalog } from '@/stores/model-catalog';
import { errorMessage } from '@/utils/errors';
import type { PlayWay } from '@/utils/play-style';
import { plural, type PlayerLead } from '@/utils/session-summary';
import {
  applyDefaults, changeLead, customModel, optionKeys, readSetup, seedProblem, writeSetup,
  type LeaderOptions as Options, type PlayerRow, type SetupForm,
} from '@/utils/setup-form';
import type { SelectOption, StrategistSessionConfig } from '@/utils/types';

const props = defineProps<{
  visible: boolean;
  /** The setup to start from. */
  setup: StrategistSessionConfig;
  /** Whether this changes a saved setup. Otherwise it saves a new one. */
  editing: boolean;
  /** Whether the setup starts from scratch, so its rules are the defaults of the player's game. */
  fresh?: boolean;
  /** Whether a game runs, so the setup can only be saved. */
  playing?: boolean;
  /** Whether the running game uses this setup, so it keeps its name. */
  inUse?: boolean;
  /** Names of the other setups. */
  otherNames: readonly string[];
  choices: LeaderChoices;
}>();
const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
  /** The setup is saved, and the player may want to play it. */
  (event: 'saved', setup: StrategistSessionConfig, way?: PlayWay): void;
}>();

const confirm = useConfirm();
const form = ref<SetupForm>(readSetup(props.setup));
/** The setup the form started from. A fresh one gets the defaults of the player's game once they are known. */
const loaded = shallowRef(props.setup);
/** The form as it opened. The values it had stay among the choices. */
const first = shallowRef(readSetup(props.setup));
/** The setup as it would be saved before any change, to notice changes on closing. */
const original = ref('');
const openRows = ref(new Set<number>());
const saving = ref(false);
const saveError = ref('');
const table = ref<HTMLElement | null>(null);

const lastUsed = { label: 'Last used in Civ V', value: '' };
const productions = [
  { label: 'Default', value: 'none' }, { label: 'Test', value: 'test' },
  { label: 'Livestream', value: 'livestream' }, { label: 'Recording', value: 'recording' },
];

/** The list of the player's game that each rule chooses from. */
const ruleLists = { size: 'sizes', difficulty: 'difficulties', speed: 'speeds', era: 'eras', climate: 'climates', seaLevel: 'seaLevels' } as const;

/** The choices of a rule. */
function ruleChoices(rule: keyof typeof ruleLists): SelectOption[] {
  return choicesOf(gameOptions.value?.[ruleLists[rule]], [first.value.game[rule], form.value.game[rule]]);
}
const tactics = computed(() => tacticalDifficulties(gameOptions.value, [first.value.game.tacticalDifficulty, form.value.game.tacticalDifficulty]));
const maps = computed(() => [lastUsed, ...mapChoices(gameOptions.value, [first.value.game.map, form.value.game.map])]);
const victories = computed(() => choicesOf(gameOptions.value?.victories, [...first.value.game.victories, ...form.value.game.victories]));
/** The chosen map as the list has it. The form keeps the path as the setup wrote it until another map is chosen. */
const map = computed({
  get: () => (gameOptions.value && mapOf(gameOptions.value, form.value.game.map)?.key) ?? form.value.game.map,
  set: script => { form.value.game.map = script; },
});

/** Fill a fresh setup with the defaults of the player's game, again when newer ones arrive. The player's own choices stay. */
function fillDefaults(): void {
  if (!props.fresh || !gameOptions.value) return;
  loaded.value = applyDefaults(form.value, loaded.value, gameOptions.value);
  first.value = readSetup(loaded.value);
  original.value = snapshot(first.value);
}

/** The setup as it would be saved from a form. */
function snapshot(from: SetupForm): string {
  return JSON.stringify(writeSetup(from, loaded.value));
}

watch(() => props.visible, (visible, _before, onCleanup) => {
  if (!visible) return;
  loaded.value = props.setup;
  form.value = readSetup(props.setup);
  first.value = readSetup(props.setup);
  original.value = snapshot(first.value);
  openRows.value = new Set();
  saveError.value = '';
  fillDefaults();
  const releases = [watchGameOptions(), watchModelCatalog()];
  onCleanup(() => releases.forEach(release => release()));
}, { immediate: true });
watch(gameOptions, () => { if (props.visible) fillDefaults(); });

/* ---- Players ---- */

/** Who can lead a row. Only the first player can be a person, unless the setup file already says otherwise. */
function leads(row: PlayerRow, index: number): Array<{ label: string; value: PlayerLead }> {
  return [
    ...(index === 0 ? [{ label: 'You', value: 'you' as const }] : []),
    ...(index === 0 || row.lead === 'direct' ? [{ label: 'You set strategy', value: 'direct' as const }] : []),
    { label: 'LLM', value: 'llm' }, { label: 'Vox Populi', value: 'vp' },
  ];
}

/** The civilizations for a row. One that another row has cannot be picked twice, and some only a person can play. */
function civilizations(row: PlayerRow): Array<SelectOption & { taken: boolean }> {
  const taken = new Set(form.value.players.filter(other => other !== row).map(other => other.civilization));
  const all = gameOptions.value?.civilizations;
  const own = [first.value.players.find(({ id }) => id === row.id)?.civilization ?? '', row.civilization];
  /** Whether a computer player cannot have this civilization. */
  const personOnly = (value: string): boolean => row.lead !== 'you' && !!all?.some(({ key, computer }) => key === value && !computer);
  return [{ label: 'Random', value: '' }, ...choicesOf(all, own)]
    // The current choice stays visible with a note until another one is picked.
    .filter(({ value }) => !personOnly(value) || value === row.civilization)
    .map(option => ({
      ...option, ...(personOnly(option.value) ? { description: 'Only you can play it' } : {}),
      taken: !!option.value && taken.has(option.value),
    }));
}

/** What to know about a row's civilization, such as that the player's game lacks it. */
function civilizationNote(row: PlayerRow): string | undefined {
  return civilizations(row).find(({ value }) => value === row.civilization)?.description;
}

/** Say what a row does differently from the shared options. */
function difference({ own, lead }: PlayerRow): string {
  const parts: string[] = [];
  const { strategists } = props.choices;
  if (own.model !== undefined) {
    parts.push(own.model === customModel ? 'Models set in the setup file'
      : own.model === '' ? 'Default model' : modelCatalog.models.find(model => model.id === own.model)?.name ?? own.model);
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

const maxPlayers = computed(() => gameOptions.value?.maxPlayers ?? maxMajors);
const total = computed(() => form.value.players.length + form.value.players.length % 2);
const hasLlm = computed(() => form.value.players.some(row => row.lead === 'llm'));
const hasDirect = computed(() => form.value.players.some(row => row.lead === 'direct'));
/** Whether the person plays the first civilization, so Civ V can be opened with this setup. */
const plays = computed(() => form.value.players[0]!.lead === 'you');
/** What the rows make of the game. */
const role = computed(() => {
  const seat = form.value.players.findIndex(row => row.lead === 'direct');
  if (plays.value) return `You play against ${plural(total.value - 1, 'rival')}.`;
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
const playersProblem = computed(() => total.value > maxPlayers.value ? `Your game allows at most ${maxPlayers.value} players.` : '');
const problem = computed(() => nameProblem.value || playersProblem.value || seedsProblem.value);
const canSave = computed(() => !problem.value && !saving.value);

/** Save the setup, then hand it to the Play page to list and maybe play. */
async function save(way?: PlayWay): Promise<void> {
  if (!canSave.value) return;
  saving.value = true;
  saveError.value = '';
  try {
    const setup = writeSetup(form.value, loaded.value);
    const { name } = await api.saveSessionConfig(setup.name, setup, props.editing ? { previousName: props.setup.name } : {});
    // The server may replace characters a file name cannot have.
    setup.name = name;
    // The first AI a player chooses for their leaders is their Main AI, so the game does not ask for one again.
    // The setup is saved without it too, and Play asks for a Main AI when it needs one.
    const { model } = form.value.shared;
    if (hasLlm.value && model && model !== customModel) await adoptMainAi(model).catch(() => undefined);
    emit('saved', setup, way);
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
  if (snapshot(form.value) === original.value) {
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
  <Dialog :visible="visible" modal class="setup-editor" :dismissableMask="false" :closeOnEscape="!serviceSetupRequest" aria-labelledby="setup-editor-title" @update:visible="close">
    <template #header>
      <div class="setup-editor-header">
        <h2 id="setup-editor-title" tabindex="-1" autofocus>{{ editing ? 'Edit setup' : 'New setup' }}</h2>
        <InputText v-model="form.name" aria-label="Setup name" maxlength="60" :readonly="inUse" :title="inUse ? 'You can rename it after this game.' : undefined" :invalid="!!nameProblem" aria-describedby="setup-editor-note" />
      </div>
    </template>

    <div class="setup-editor-body">
      <div v-if="!gameOptions" class="setup-notice" role="status">
        <template v-if="gameOptionsState?.state === 'unavailable'">
          <i class="pi pi-info-circle" aria-hidden="true" />
          <div>
            <p>Open Civ V once from the Play page, so Vox Deorum can read its maps and civilizations. You can still save this setup: what you leave open is random or as last used in Civ V.</p>
            <details class="setup-more">
              <summary><i class="pi pi-chevron-right" aria-hidden="true" />Details</summary>
              <p class="setup-help">{{ gameOptionsState.reason }}</p>
            </details>
          </div>
        </template>
        <template v-else>
          <i class="pi pi-spinner pi-spin" aria-hidden="true" />
          <p>Reading your game's maps and civilizations.</p>
        </template>
      </div>

      <section aria-labelledby="setup-players">
        <div class="setup-section-head">
          <h3 id="setup-players">Players</h3>
          <Button label="Add player" icon="pi pi-plus" severity="secondary" :disabled="form.players.length >= maxPlayers" @click="addPlayer" />
        </div>
        <p class="setup-role" role="status">{{ role }}</p>
        <ol ref="table" class="setup-players">
          <li v-for="(row, index) in form.players" :key="row.id" class="setup-player">
            <b>{{ index + 1 }}</b>
            <Select
              :modelValue="row.lead" :options="leads(row, index)" optionLabel="label" optionValue="value"
              :ariaLabel="`Who leads player ${index + 1}`" @update:modelValue="changeLead(row, $event)"
            />
            <Select
              v-model="row.civilization" class="setup-player-civ" :options="civilizations(row)" optionLabel="label" optionValue="value" optionDisabled="taken" placeholder="Random"
              :ariaLabel="`Civilization of player ${index + 1}`"
            >
              <template #option="{ option }"><SetupOption :option="option" /></template>
            </Select>
            <Button
              v-if="optionKeys(row.lead).length" icon="pi pi-sliders-h" severity="secondary" text title="How this leader thinks"
              :aria-label="`How player ${index + 1} thinks`" :aria-expanded="openRows.has(row.id)" @click="toggleOptions(row)"
            />
            <span v-else />
            <Button
              icon="pi pi-times" severity="danger" text title="Remove" :aria-label="`Remove player ${index + 1}`"
              :disabled="form.players.length <= 2" @click="removePlayer(index)"
            />
            <span v-if="civilizationNote(row)" class="setup-note setup-player-note">{{ civilizationNote(row) }}</span>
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
            <SetupSelect v-model="map" class="setup-field-wide" label="Map" :options="maps" />
            <SetupSelect v-model="form.game.size" label="Size" :options="ruleChoices('size')" />
            <SetupSelect v-model="form.game.speed" label="Speed" :options="[lastUsed, ...ruleChoices('speed')]" />
            <SetupSelect v-model="form.game.difficulty" label="Difficulty" :options="[lastUsed, ...ruleChoices('difficulty')]" />
            <SetupSelect v-model="form.game.tacticalDifficulty" label="Tactical Difficulty" :options="tactics" />
          </div>
          <details class="setup-more">
            <summary><i class="pi pi-chevron-right" aria-hidden="true" />More rules</summary>
            <div class="setup-fields">
              <SetupSelect v-model="form.game.era" label="Starting era" :options="ruleChoices('era')" />
              <SetupSelect v-model="form.game.climate" label="Climate" :options="ruleChoices('climate')" />
              <SetupSelect v-model="form.game.seaLevel" label="Sea level" :options="ruleChoices('seaLevel')" />
              <div class="setup-field">
                <label for="setup-city-states">City-states</label>
                <InputNumber inputId="setup-city-states" v-model="form.game.cityStates" :min="0" :max="gameOptions?.maxCityStates ?? maxCityStates" placeholder="Civ V decides" />
              </div>
              <fieldset class="setup-field setup-field-wide setup-victories">
                <legend>Victories</legend>
                <div v-for="{ label, value, description } in victories" :key="value" class="setup-check">
                  <Checkbox v-model="form.game.victories" :inputId="`setup-victory-${value}`" :value="value" />
                  <label :for="`setup-victory-${value}`"><SetupOption :option="{ label, value, description }" /></label>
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
        <p id="setup-editor-note" :class="{ 'setup-problem': saveError || problem }" role="status">
          {{ saveError || problem || (editing ? 'Saved games from this setup will change too.' : '') }}
        </p>
        <Button label="Save" :severity="playing ? undefined : 'secondary'" :disabled="!canSave" @click="save()" />
        <template v-if="!playing">
          <Button v-if="plays" label="Save & open Civ V" severity="secondary" :disabled="!canSave" @click="save('open')" />
          <Button :label="plays || hasDirect ? 'Save & quick start' : 'Save & watch a new game'" :disabled="!canSave" :loading="saving" @click="save('new')" />
        </template>
      </div>
    </template>
  </Dialog>
</template>
