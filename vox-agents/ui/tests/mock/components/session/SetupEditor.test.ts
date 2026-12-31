import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import SetupEditor from '@/components/session/SetupEditor.vue';
import { defaultLeaderOptions, newSetup } from '@/utils/setup-form';
import { gameOptionsState } from '@/stores/game-options';
import type { AgentInfo, GameOptionsState, StrategistSessionConfig } from '@/utils/types';
import { deferred } from '../../../helpers/async.js';
import { gameOptions } from '../../../helpers/game-options.js';
import { ButtonStub, InputNumberStub, InputTextStub } from '../../../helpers/stubs.js';

const { api, confirm } = vi.hoisted(() => ({
  api: { getGameOptions: vi.fn(), saveSessionConfig: vi.fn(), getConfigModels: vi.fn(), getCurrentConfig: vi.fn(), updateCurrentConfig: vi.fn() },
  confirm: { require: vi.fn() },
}));
vi.mock('@/api/client', () => ({ api }));
vi.mock('primevue/useconfirm', () => ({ useConfirm: () => confirm }));

const DialogStub = {
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div v-if="visible"><slot name="header" /><slot /><slot name="footer" /><button class="close" @click="$emit(\'update:visible\', false)" /></div>',
};
/** A native select with the same options, groups and disabled choices. */
const SelectStub = {
  props: ['modelValue', 'options', 'optionDisabled', 'optionGroupChildren', 'ariaLabel', 'labelId'],
  emits: ['update:modelValue'],
  template: `<select :id="labelId" :aria-label="ariaLabel" :value="modelValue" @change="$emit('update:modelValue', $event.target.value)">
    <option v-for="option in options.flatMap(entry => entry[optionGroupChildren] ?? [entry])" :key="option.value" :value="option.value" :disabled="optionDisabled && option[optionDisabled]">{{ option.label }}</option>
  </select>`,
};
const CheckboxStub = {
  props: { modelValue: null, value: null, binary: Boolean, inputId: String },
  emits: ['update:modelValue'],
  template: '<input type="checkbox" :id="inputId" :checked="binary ? modelValue : modelValue.includes(value)" @change="$emit(\'update:modelValue\', binary ? $event.target.checked : $event.target.checked ? [...modelValue, value] : modelValue.filter(entry => entry !== value))">',
};

/** Build an agent of the catalogue. */
const agent = (name: string, displayName: string, offeredInSetup: boolean): AgentInfo => ({
  name, displayName, offeredInSetup, description: `${displayName} help`, tags: [], modelSize: 'default',
});
const choices = {
  strategists: [
    agent('simple-strategist', 'Simple LLM Strategist', true),
    agent('simple-strategist-staffed', 'Staffed LLM Strategist', true),
    agent('simple-strategist-briefed', 'Briefed LLM Strategist', false),
  ],
  problem: '',
};

const catalog = {
  defaultModel: { id: 'openai/a', name: 'Model A', provider: 'openai' },
  models: [{ id: 'openai/a', name: 'Model A', provider: 'openai' }, { id: 'openai/b', name: 'Model B', provider: 'openai' }],
  connected: ['openai'], loading: [], failures: [],
};

/** Open the editor on a setup. */
async function open(setup: StrategistSessionConfig, props: { editing?: boolean; fresh?: boolean; playing?: boolean; inUse?: boolean; otherNames?: string[] } = {}): Promise<VueWrapper> {
  const wrapper = mount(SetupEditor, {
    props: { visible: true, setup, editing: false, fresh: !props.editing, otherNames: [], choices, ...props },
    attachTo: document.body,
    global: {
      stubs: { Dialog: DialogStub, Button: ButtonStub, Select: SelectStub, Checkbox: CheckboxStub, InputNumber: InputNumberStub, InputText: InputTextStub },
    },
  });
  await flushPromises();
  return wrapper;
}

/** A new setup with two LLM leaders. */
const setup = () => newSetup('mine', 2, { ...defaultLeaderOptions });
/** Find a control by its accessible name. */
const labelled = (wrapper: VueWrapper, label: string) => wrapper.get(`[aria-label="${label}"]`);
/** Find a control by the text of its visible label. */
function field(wrapper: VueWrapper, label: string) {
  return wrapper.get(`[id="${wrapper.findAll('label').find(candidate => candidate.text() === label)!.attributes('for')}"]`);
}
const button = (wrapper: VueWrapper, label: string) => wrapper.findAll('button').find(candidate => candidate.text() === label)!;
/** Save and read what was sent. */
async function save(wrapper: VueWrapper, label = 'Save') {
  await button(wrapper, label).trigger('click');
  await flushPromises();
  return api.saveSessionConfig.mock.calls[0] as [string, StrategistSessionConfig, { previousName?: string }];
}

describe('SetupEditor', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    document.body.innerHTML = '';
    gameOptionsState.value = null;
    api.getGameOptions.mockResolvedValue({ state: 'ready', options: gameOptions() });
    api.getConfigModels.mockResolvedValue(catalog);
    api.saveSessionConfig.mockImplementation(async (name: string) => ({ success: true, name: name.replace(/[?]/g, '_') }));
  });

  it('saves the chosen players, civilizations and game, and starts it when asked', async () => {
    const wrapper = await open(setup());
    await labelled(wrapper, 'Who leads player 4').setValue('llm');
    await labelled(wrapper, 'Civilization of player 2').setValue('CIVILIZATION_ROME');
    await field(wrapper, 'Map').setValue('Assets\\Maps\\Highlands.lua');
    await field(wrapper, 'Size').setValue('WORLDSIZE_GIANT');
    await field(wrapper, 'Tactical Difficulty').setValue('HANDICAP_EMPEROR');
    await labelled(wrapper, 'Setup name').setValue('Rome?');
    const [name, saved, how] = await save(wrapper, 'Save & quick start');

    expect(name).toBe('Rome?');
    expect(how.previousName).toBeUndefined();
    expect(Object.values(saved.llmPlayers).filter(player => player.strategist === 'simple-strategist')).toHaveLength(3);
    expect(saved.game).toMatchObject({ mapScript: 'Assets\\Maps\\Highlands.lua', mapSize: 'WORLDSIZE_GIANT', difficulty: 'HANDICAP_PRINCE', tacticalSearchDifficulty: 'HANDICAP_EMPEROR', civilizations: { 1: 'CIVILIZATION_ROME' } });
    // The Play page starts the setup under the name its file got.
    expect(wrapper.emitted('saved')![0]).toMatchObject([{ name: 'Rome_' }, 'new']);
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });

  it('offers the ways to play that fit the setup, and none while a game runs', async () => {
    /** The labels of the save buttons. */
    const ways = (wrapper: VueWrapper) => wrapper.findAll('button').map(candidate => candidate.text()).filter(label => label.startsWith('Save'));
    const wrapper = await open(setup());
    expect(ways(wrapper)).toEqual(['Save', 'Save & open Civ V', 'Save & quick start']);
    await save(wrapper, 'Save & open Civ V');
    expect(wrapper.emitted('saved')![0]![1]).toBe('open');

    // An LLM in the first row plays the person's civilization.
    await labelled(wrapper, 'Who leads player 1').setValue('llm');
    expect(ways(wrapper)).toEqual(['Save', 'Save & watch a new game']);
    await labelled(wrapper, 'Who leads player 1').setValue('direct');
    expect(ways(wrapper)).toEqual(['Save', 'Save & quick start']);

    const running = await open(setup(), { editing: true, playing: true, inUse: true });
    expect(ways(running)).toEqual(['Save']);
    expect(labelled(running, 'Setup name').attributes('readonly')).toBeDefined();
    await save(running);
    expect(running.emitted('saved')![0]![1]).toBeUndefined();
  });

  it('offers a size but never an automatic one', async () => {
    const wrapper = await open(setup());
    expect(field(wrapper, 'Size').findAll('option').map(option => option.text())).toEqual(['Tiny', 'Standard', 'Giant']);
  });

  it('does not offer a civilization twice', async () => {
    const wrapper = await open(setup());
    await labelled(wrapper, 'Civilization of player 2').setValue('CIVILIZATION_ROME');
    const rome = (player: number) => labelled(wrapper, `Civilization of player ${player}`).get('option[value="CIVILIZATION_ROME"]');
    expect(rome(3).attributes('disabled')).toBeDefined();
    expect(rome(2).attributes('disabled')).toBeUndefined();
  });

  it('offers a person only for the first player, and says what the rows make of the game', async () => {
    const wrapper = await open(setup());
    const leads = (player: number) => labelled(wrapper, `Who leads player ${player}`).findAll('option').map(option => option.attributes('value'));
    expect(leads(1)).toEqual(['you', 'direct', 'llm', 'vp']);
    expect(leads(2)).toEqual(['llm', 'vp']);

    const plays = wrapper.get('.setup-role').text();
    await labelled(wrapper, 'Who leads player 1').setValue('llm');
    expect(wrapper.get('.setup-role').text()).not.toBe(plays);
    expect((await save(wrapper))[1].autoPlay).toBe(true);
  });

  it('lets one LLM leader think differently and shows how', async () => {
    const wrapper = await open(setup());
    await labelled(wrapper, 'How player 2 thinks').trigger('click');
    const own = wrapper.get('.setup-player-own');
    await own.findAll('select')[0]!.setValue('openai/b');
    await own.findAll('select')[1]!.setValue('simple-strategist-staffed');
    expect(own.text()).toContain('Staffed LLM Strategist help');
    await labelled(wrapper, 'How player 2 thinks').trigger('click');
    expect(wrapper.get('.setup-player-difference').text()).toMatch(/Model B.*Staffed/);

    const { llmPlayers } = (await save(wrapper))[1];
    expect(llmPlayers[1]).toMatchObject({ strategist: 'simple-strategist-staffed', llms: { default: 'openai/b' }, pacing: { everyTurns: 5 } });
    expect(llmPlayers[2]!.llms).toBeUndefined();
  });

  it('makes the first model for all leaders the Main AI, and keeps one that exists', async () => {
    api.getConfigModels.mockResolvedValue({ ...catalog, defaultModel: undefined });
    api.getCurrentConfig.mockResolvedValue({ config: { llms: { small: 'openai/a' } }, apiKeys: {} });
    const first = await open(setup());
    // Nothing is chosen for the player, and an empty field says so.
    expect(field(first, 'Model').findAll('option').map(option => option.text())).not.toContain('Default');
    await field(first, 'Model').setValue('openai/b');
    expect(first.text()).toContain('Main AI');
    expect((await save(first))[1].llmPlayers[1]!.llms).toEqual({ default: 'openai/b' });
    expect(api.updateCurrentConfig.mock.calls).toEqual([[{ config: { llms: {
      small: 'openai/a', default: 'openai/b', 'openai/b': { provider: 'openai', name: 'Model B' },
    } } }]]);

    // A model from an old setup that no list offers stays with that setup.
    api.updateCurrentConfig.mockClear();
    document.body.innerHTML = '';
    const old = await open(newSetup('old', 2, { ...defaultLeaderOptions, model: 'openai/gone' }), { editing: true });
    expect(old.text()).not.toContain('Saving also');
    await save(old);
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();

    // A setup that was not saved chooses nothing.
    api.updateCurrentConfig.mockClear();
    api.getCurrentConfig.mockResolvedValue({ config: { llms: {} }, apiKeys: {} });
    api.saveSessionConfig.mockRejectedValueOnce(new Error('This name is taken.'));
    document.body.innerHTML = '';
    const refused = await open(setup());
    await field(refused, 'Model').setValue('openai/b');
    await save(refused);
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();

    api.getCurrentConfig.mockResolvedValue({ config: { llms: { default: 'openai/a' } }, apiKeys: {} });
    document.body.innerHTML = '';
    const later = await open(setup());
    await field(later, 'Model').setValue('openai/b');
    await save(later);
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();
  });

  it('offers only the styles meant for players, plus one the setup already uses', async () => {
    const styles = async (config: StrategistSessionConfig) => field(await open(config), 'Thinking style').findAll('option').map(option => option.text());
    expect(await styles(setup())).toEqual(['Simple', 'Staffed']);
    document.body.innerHTML = '';
    expect(await styles(newSetup('mine', 2, { ...defaultLeaderOptions, style: 'simple-strategist-briefed' }))).toContain('Briefed');
  });

  it('adds and removes players, and shows the one Civ V adds to an odd number', async () => {
    const wrapper = await open(setup());
    const rows = () => wrapper.findAll('.setup-player').length;
    expect(rows()).toBe(8);
    await labelled(wrapper, 'Remove player 8').trigger('click');
    expect(rows()).toBe(8);
    expect(wrapper.find('[aria-label="Remove player 8"]').exists()).toBe(false);
    await labelled(wrapper, 'Remove player 7').trigger('click');
    expect(rows()).toBe(6);
    await button(wrapper, 'Add player').trigger('click');
    expect(wrapper.find('[aria-label="Remove player 7"]').exists()).toBe(true);
  });

  it.each([
    ['no name', async (wrapper: VueWrapper) => labelled(wrapper, 'Setup name').setValue('  ')],
    ['a name that Windows sees as taken', async (wrapper: VueWrapper) => labelled(wrapper, 'Setup name').setValue('TAKEN')],
    ['seeds that are not numbers', async (wrapper: VueWrapper) => field(wrapper, 'Map seeds').setValue('one')],
    ['a taken name and the file ending', async (wrapper: VueWrapper) => labelled(wrapper, 'Setup name').setValue('taken.json')],
  ])('does not save a setup with %s', async (_problem, spoil) => {
    const wrapper = await open(setup(), { otherNames: ['taken'] });
    expect(button(wrapper, 'Save').attributes('disabled')).toBeUndefined();
    await spoil(wrapper);
    for (const label of ['Save', 'Save & quick start']) expect(button(wrapper, label).attributes('disabled')).toBeDefined();
  });

  it('leaves the victories to Civ V when none is chosen', async () => {
    const wrapper = await open(setup());
    for (const victory of ['Time', 'Science']) await field(wrapper, victory).setValue(false);
    expect((await save(wrapper))[1].game).not.toHaveProperty('victories');
  });

  it('says whether it changes a saved setup or adds one, so a new one never replaces another', async () => {
    expect((await save(await open(setup(), { editing: true })))[2].previousName).toBe('mine');
    api.saveSessionConfig.mockClear();
    expect((await save(await open(setup())))[2].previousName).toBeUndefined();
  });

  it('renames a saved setup and warns when its games will change', async () => {
    const wrapper = await open(setup(), { editing: true });
    expect(wrapper.get('#setup-editor-note').text()).not.toBe('');
    await labelled(wrapper, 'Setup name').setValue('renamed');
    expect(await save(wrapper)).toMatchObject(['renamed', { name: 'renamed' }, { previousName: 'mine' }]);
  });

  it('stays open with the reason when saving fails', async () => {
    api.saveSessionConfig.mockRejectedValue(new Error('disk full'));
    const wrapper = await open(setup());
    await save(wrapper);
    expect(wrapper.get('#setup-editor-note').text()).toContain('disk full');
    expect(wrapper.emitted('update:visible')).toBeUndefined();
    expect(button(wrapper, 'Save').attributes('disabled')).toBeUndefined();
  });

  it('asks before it loses changes, and only then', async () => {
    const untouched = await open({ ...setup(), game: { mapScript: 'assets/maps/lakes.lua', difficulty: 'Emperor' } }, { fresh: false });
    await untouched.get('.close').trigger('click');
    expect(untouched.emitted('update:visible')).toEqual([[false]]);
    expect(confirm.require).not.toHaveBeenCalled();
    untouched.unmount();

    const changed = await open(setup());
    await field(changed, 'Speed').setValue('GAMESPEED_EPIC');
    await changed.get('.close').trigger('click');
    expect(changed.emitted('update:visible')).toBeUndefined();
    confirm.require.mock.calls[0]![0].accept();
    expect(changed.emitted('update:visible')).toEqual([[false]]);
  });

  /** The labels a select offers. */
  const offered = (select: { findAll: VueWrapper['findAll'] }) => select.findAll('option').map(option => option.text());
  const value = (wrapper: VueWrapper, label: string) => (field(wrapper, label).element as HTMLSelectElement).value;
  /** A setup made for another game, with short names and values this one lacks. */
  const saved = (): StrategistSessionConfig => ({
    ...newSetup('stream', 2, { ...defaultLeaderOptions }),
    game: {
      mapScript: 'C:/Games/MODS/(2) Vox Populi/Mapscripts/Communitu_79a.lua', mapSize: 'WORLDSIZE_GIANT', difficulty: 'Emperor', speed: 'GAMESPEED_LOST',
      victories: ['Science', 'VICTORY_LOST'], civilizations: { 1: 'CIVILIZATION_LOST', 2: 'CIVILIZATION_ROME' },
    },
  });
  const savedKeys = { ...saved().game, difficulty: 'HANDICAP_EMPEROR', victories: ['VICTORY_SPACE_RACE', 'VICTORY_LOST'] };

  it('shows a saved setup in the game\'s lists and marks what the game lacks', async () => {
    const wrapper = await open(saved(), { editing: true });
    expect(value(wrapper, 'Map')).toBe('Assets\\Maps\\Communitu_79a.lua');
    expect(value(wrapper, 'Difficulty')).toBe('HANDICAP_EMPEROR');
    expect(value(wrapper, 'Speed')).toBe('GAMESPEED_LOST');
    // The speed, a victory and the civilization of player 2.
    expect(wrapper.findAll('.setup-note').map(note => note.text())).toEqual(Array(3).fill('Not in your game'));
    expect(wrapper.findAll('.setup-player')[1]!.find('.setup-note').exists()).toBe(true);
    expect((await save(wrapper))[1].game).toEqual(savedKeys);
  });

  it.each<GameOptionsState>([{ state: 'building' }, { state: 'unavailable', reason: 'ENOENT cache' }])('saves everything a setup had while the options are $state', async state => {
    api.getGameOptions.mockResolvedValue(state);
    const wrapper = await open(saved(), { editing: true });
    expect(wrapper.text()).not.toContain('Not in your game');
    expect((await save(wrapper))[1].game).toEqual(savedKeys);
  });

  it('asks for Civ V when the game cannot be read, and still saves a new setup with random civilizations', async () => {
    api.getGameOptions.mockResolvedValue({ state: 'unavailable', reason: 'ENOENT cache' });
    const wrapper = await open(setup());
    expect(wrapper.get('.setup-notice > div > p').text()).toContain('Open Civ V');
    expect(wrapper.get('.setup-notice > div > p').text()).not.toContain('ENOENT');
    // The empty block also makes every civilization random.
    expect((await save(wrapper))[1].game).toEqual({});
  });

  it('fills a new setup when the options arrive, without touching what the player chose', async () => {
    const answer = deferred<GameOptionsState>();
    api.getGameOptions.mockReturnValue(answer.promise);
    const wrapper = await open(setup());
    expect(wrapper.find('.setup-notice').exists()).toBe(true);
    await labelled(wrapper, 'Setup name').setValue('mine too');
    await wrapper.get('[inputid="setup-city-states"]').setValue('3');
    answer.resolve({ state: 'ready', options: gameOptions() });
    await flushPromises();

    expect(wrapper.find('.setup-notice').exists()).toBe(false);
    expect(value(wrapper, 'Map')).toBe('Assets\\Maps\\Communitu_79a.lua');
    await field(wrapper, 'Speed').setValue('GAMESPEED_EPIC');
    // Options that come again, such as after a game with other mods, do not bring the defaults back.
    gameOptionsState.value = { state: 'ready', options: gameOptions() };
    await flushPromises();
    expect((await save(wrapper))[1]).toMatchObject({
      name: 'mine too', game: { mapScript: 'Assets\\Maps\\Communitu_79a.lua', difficulty: 'HANDICAP_PRINCE', speed: 'GAMESPEED_EPIC', cityStates: 3 },
    });
  });

  it('does not take late defaults for a change, nor give them to a copy of another setup', async () => {
    const answer = deferred<GameOptionsState>();
    api.getGameOptions.mockReturnValue(answer.promise);
    const [fresh, copy] = [await open(setup()), await open({ ...setup(), game: {} }, { fresh: false })];
    await labelled(fresh, 'Setup name').setValue('another');
    answer.resolve({ state: 'ready', options: gameOptions() });
    await flushPromises();
    expect([value(fresh, 'Difficulty'), value(copy, 'Difficulty')]).toEqual(['HANDICAP_PRINCE', '']);
    await labelled(fresh, 'Setup name').setValue('mine');
    for (const wrapper of [fresh, copy]) await wrapper.get('.close').trigger('click');
    expect(confirm.require).not.toHaveBeenCalled();
  });

  it('offers a civilization that only a person can play to the person alone', async () => {
    const wrapper = await open(setup());
    const civilizations = (player: number) => labelled(wrapper, `Civilization of player ${player}`);
    expect(offered(civilizations(1)).join()).toContain('Atlantis');
    expect(offered(civilizations(2)).join()).not.toContain('Atlantis');

    // A choice made as a person stays visible after the seat changes hands.
    await civilizations(1).setValue('CIVILIZATION_ATLANTIS');
    await labelled(wrapper, 'Who leads player 1').setValue('llm');
    expect(offered(civilizations(1))).toContain('Atlantis');
    expect(wrapper.findAll('.setup-note')).toHaveLength(1);
    expect(wrapper.get('.setup-note').text()).not.toContain('Not in your game');

    // Once it is given up, a computer player cannot get it back.
    await civilizations(1).setValue('');
    expect(offered(civilizations(1))).not.toContain('Atlantis');
  });

  it('starts a new setup from the game as it is now, not from an earlier look at it', async () => {
    const before = gameOptions();
    before.victories.push({ key: 'VICTORY_REMOVED', name: 'Removed' });
    gameOptionsState.value = { state: 'ready', options: before };
    const [, saved] = await save(await open(setup()));
    expect(saved.game!.victories).toEqual(['VICTORY_TIME', 'VICTORY_SPACE_RACE']);
  });

  it('does not save more players than the game allows', async () => {
    const wrapper = await open(newSetup('crowded', gameOptions().maxPlayers, { ...defaultLeaderOptions }));
    expect(button(wrapper, 'Save & quick start').attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain(`${gameOptions().maxPlayers} players`);
    // The person, 16 leaders and the rival that makes the count even.
    for (let extra = 0; extra < 2; extra++) await labelled(wrapper, 'Remove player 2').trigger('click');
    expect(button(wrapper, 'Save & quick start').attributes('disabled')).toBeUndefined();
  });
});
