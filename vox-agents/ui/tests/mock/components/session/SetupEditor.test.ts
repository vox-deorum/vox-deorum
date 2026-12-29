import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import SetupEditor from '@/components/session/SetupEditor.vue';
import { defaultLeaderOptions, newSetup } from '@/utils/setup-form';
import type { AgentInfo, StrategistSessionConfig } from '@/utils/types';
import { ButtonStub, InputNumberStub, InputTextStub } from '../../../helpers/stubs.js';

const { api, confirm } = vi.hoisted(() => ({
  api: { getMaps: vi.fn(), saveSessionConfig: vi.fn() },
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
  models: [{ id: 'openai/a', name: 'Model A', provider: 'openai' }, { id: 'openai/b', name: 'Model B', provider: 'openai' }],
  strategists: [
    agent('simple-strategist', 'Simple LLM Strategist', true),
    agent('simple-strategist-staffed', 'Staffed LLM Strategist', true),
    agent('simple-strategist-briefed', 'Briefed LLM Strategist', false),
  ],
  problem: '',
};

/** Open the editor on a setup. */
async function open(setup: StrategistSessionConfig, props: { editing?: boolean; otherNames?: string[] } = {}): Promise<VueWrapper> {
  const wrapper = mount(SetupEditor, {
    props: { visible: true, setup, editing: false, otherNames: [], choices, ...props },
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
  return api.saveSessionConfig.mock.calls[0] as [string, StrategistSessionConfig, string | undefined];
}

describe('SetupEditor', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    document.body.innerHTML = '';
    api.getMaps.mockResolvedValue({ maps: [
      { script: 'Assets\\Maps\\Communitu_79a.lua', name: 'Communitu 79a' }, { script: 'Assets\\Maps\\Lakes.lua', name: 'Lakes' },
    ] });
    api.saveSessionConfig.mockImplementation(async (name: string) => ({ success: true, filename: `${name.replace(/[?]/g, '_')}.json`, path: '' }));
  });

  it('saves the chosen players, civilizations and game, and starts it when asked', async () => {
    const wrapper = await open(setup());
    await labelled(wrapper, 'Who leads player 4').setValue('llm');
    await labelled(wrapper, 'Civilization of player 2').setValue('CIVILIZATION_ROME');
    await field(wrapper, 'Map').setValue('Assets\\Maps\\Lakes.lua');
    await field(wrapper, 'Size').setValue('Huge');
    await labelled(wrapper, 'Setup name').setValue('Rome?');
    const [name, saved, previousName] = await save(wrapper, 'Save and start');

    expect(name).toBe('Rome?');
    expect(previousName).toBeUndefined();
    expect(Object.values(saved.llmPlayers).filter(player => player.strategist === 'simple-strategist')).toHaveLength(3);
    expect(saved.game).toMatchObject({ mapScript: 'Assets\\Maps\\Lakes.lua', mapSize: 'Huge', civilizations: { 1: 'CIVILIZATION_ROME' } });
    // The Play page starts the setup under the name its file got.
    expect(wrapper.emitted('saved')![0]).toMatchObject([{ name: 'Rome_' }, true]);
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });

  it('offers a size but never an automatic one', async () => {
    const wrapper = await open(setup());
    expect(field(wrapper, 'Size').findAll('option').map(option => option.text())).toEqual(['Duel', 'Tiny', 'Small', 'Standard', 'Large', 'Huge']);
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
    for (const label of ['Save', 'Save and start']) expect(button(wrapper, label).attributes('disabled')).toBeDefined();
  });

  it('leaves the victories to Civ V when none is chosen', async () => {
    const wrapper = await open(setup());
    for (const victory of ['Time', 'Science', 'Domination', 'Culture', 'Diplomatic']) await field(wrapper, victory).setValue(false);
    expect((await save(wrapper))[1].game).not.toHaveProperty('victories');
  });

  it('says whether it changes a saved setup or adds one, so a new one never replaces another', async () => {
    expect((await save(await open(setup(), { editing: true })))[2]).toBe('mine');
    api.saveSessionConfig.mockClear();
    expect((await save(await open(setup())))[2]).toBeUndefined();
  });

  it('renames a saved setup and warns when its games will change', async () => {
    const wrapper = await open(setup(), { editing: true });
    expect(wrapper.get('#setup-editor-note').text()).not.toBe('');
    await labelled(wrapper, 'Setup name').setValue('renamed');
    expect(await save(wrapper)).toMatchObject(['renamed', { name: 'renamed' }, 'mine']);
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
    const untouched = await open({ ...setup(), game: { mapScript: 'assets/maps/lakes.lua' } });
    await untouched.get('.close').trigger('click');
    expect(untouched.emitted('update:visible')).toEqual([[false]]);
    expect(confirm.require).not.toHaveBeenCalled();
    untouched.unmount();

    const changed = await open(setup());
    await field(changed, 'Speed').setValue('Epic');
    await changed.get('.close').trigger('click');
    expect(changed.emitted('update:visible')).toBeUndefined();
    confirm.require.mock.calls[0]![0].accept();
    expect(changed.emitted('update:visible')).toEqual([[false]]);
  });

  it('keeps the map of a setup when the list of maps cannot load', async () => {
    api.getMaps.mockRejectedValue(new Error('offline'));
    const wrapper = await open(setup());
    expect(wrapper.text()).toContain('offline');
    expect((await save(wrapper))[1].game!.mapScript).toBe('Assets\\Maps\\Communitu_79a.lua');
  });
});
