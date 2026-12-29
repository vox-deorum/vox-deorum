import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import GameSetupWizard from '@/components/session/GameSetupWizard.vue';
import type { LLMConfig, StrategistSessionConfig } from '@/utils/types';
import type { SetupAgent } from '@/utils/session-summary';
import { ButtonStub, InputNumberStub, InputTextStub } from '../../../helpers/stubs.js';

const { api, confirm } = vi.hoisted(() => ({
  api: { getPacingInterruptions: vi.fn(), getConfigModels: vi.fn(), saveSessionConfig: vi.fn() },
  confirm: { require: vi.fn() },
}));

vi.mock('@/api/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/api/client')>()), api }));
vi.mock('primevue/useconfirm', () => ({ useConfirm: () => confirm }));

const DialogStub = defineComponent({
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div><header class="dialog-header"><slot name="header" /></header><main class="dialog-content"><slot /></main><footer><slot name="footer" /></footer></div>',
});
const SelectStub = defineComponent({
  props: ['modelValue', 'options', 'optionLabel', 'optionValue', 'optionGroupLabel', 'optionGroupChildren'], emits: ['update:modelValue'],
  template: '<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><template v-for="option in options" :key="option[optionValue] ?? option[optionGroupLabel]"><optgroup v-if="optionGroupChildren && option[optionGroupChildren]" :label="option[optionGroupLabel]"><option v-for="child in option[optionGroupChildren]" :key="child[optionValue]" :value="child[optionValue]">{{ child[optionLabel] }}</option></optgroup><option v-else :value="option[optionValue]">{{ option[optionLabel] }}</option></template></select>',
});
const SliderStub = defineComponent({
  props: ['modelValue', 'min', 'max', 'step', 'ariaLabelledby'], emits: ['update:modelValue'],
  template: '<input type="range" :value="modelValue" :min="min" :max="max" :step="step" :aria-labelledby="ariaLabelledby" @input="$emit(\'update:modelValue\', Number($event.target.value))">',
});

const agents: SetupAgent[] = [
  { name: 'simple-strategist', displayName: 'Simple LLM Strategist', description: '', tags: ['strategist'], modelSize: 'default', offeredInSetup: true },
  { name: 'hidden-strategist', displayName: 'Hidden', description: '', tags: ['strategist'], modelSize: 'default', offeredInSetup: false },
  { name: 'simple-strategist-staffed', displayName: 'Staffed LLM Strategist', description: '', tags: ['strategist'], modelSize: 'small', offeredInSetup: true },
];

/** Mounts the visible setup wizard with shared test stubs and optional prop overrides. */
function mountWizard(overrides: { agents?: SetupAgent[]; agentsError?: string | null; existingConfigNames?: string[] } = {}) {
  return mount(GameSetupWizard, {
    props: {
      visible: true,
      agents,
      agentsLoading: false,
      agentsError: null,
      globalLlms: {} as Record<string, LLMConfig | string>,
      existingConfigNames: [],
      ...overrides,
    },
    global: { stubs: { Dialog: DialogStub, Button: ButtonStub, InputNumber: InputNumberStub, InputText: InputTextStub, Select: SelectStub, Slider: SliderStub } },
  });
}

/** Clicks a wizard button by its label. */
async function click(wrapper: ReturnType<typeof mount>, label: string): Promise<void> {
  const button = wrapper.findAll('.p-btn').find(candidate => candidate.text() === label);
  if (!button) throw new Error(`Missing ${label} button.`);
  await button.trigger('click');
}

/** Opens the minds step from the default role and world choices. */
async function openMinds(wrapper: ReturnType<typeof mount>): Promise<void> {
  await click(wrapper, 'Next');
  await click(wrapper, 'Next');
  await flushPromises();
}

/** Finds a slider through the visible label that names it. */
function slider(wrapper: ReturnType<typeof mount>, labelText: string) {
  const label = wrapper.findAll('label').find(candidate => candidate.text().startsWith(labelText));
  if (!label) throw new Error(`Missing ${labelText} label.`);
  return wrapper.get(`input[type="range"][aria-labelledby="${label.attributes('id')}"]`);
}

/** Reads the seat and role columns of the visible seat table. */
function seatTable(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.get('[role="table"]').findAll('[role="row"]').slice(1)
    .map(row => row.findAll('[role="cell"]').slice(0, 2).map(cell => cell.text()).join(':'));
}

/** Returns the configuration written by the nth save request. */
function savedConfig(call = 0): StrategistSessionConfig {
  return api.saveSessionConfig.mock.calls[call]?.[1] as StrategistSessionConfig;
}

describe('GameSetupWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getPacingInterruptions.mockResolvedValue({ interruptions: [{ name: 'importantEvents', label: 'Important events' }, { name: 'none', label: 'None' }] });
    api.getConfigModels.mockResolvedValue({ defaultModel: { id: 'openai/gpt-5-mini', provider: 'openai', name: 'gpt-5-mini' }, models: [{ id: 'openai/gpt-5', provider: 'openai', name: 'gpt-5' }, { id: 'openrouter/gpt-5', provider: 'openrouter', name: 'gpt-5' }], failures: [] });
    api.saveSessionConfig.mockResolvedValue({ filename: 'my-first-game.json' });
  });

  it('offers only setup styles and provider-grouped models, and keeps the pacing default after reopening', async () => {
    const wrapper = mountWizard();
    await openMinds(wrapper);

    expect(wrapper.get('#wizard-style').text()).toContain('Simple LLM Strategist');
    expect(wrapper.get('#wizard-style').text()).not.toContain('Hidden');
    expect(wrapper.get('#wizard-model').findAll('optgroup').map(group => group.attributes('label'))).toEqual(['My default', 'openai', 'openrouter']);
    expect((wrapper.get('#wizard-interruption').element as HTMLSelectElement).value).toBe('importantEvents');

    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await openMinds(wrapper);
    expect((wrapper.get('#wizard-interruption').element as HTMLSelectElement).value).toBe('importantEvents');
  });

  it('keeps each choice list usable when the other one fails to load', async () => {
    api.getPacingInterruptions.mockRejectedValueOnce(new Error('Pacing registry is unavailable.'));
    const noPacing = mountWizard();
    await openMinds(noPacing);
    expect(noPacing.get('#wizard-model').text()).toContain('gpt-5');
    expect(noPacing.text()).toContain('Pacing registry is unavailable.');

    api.getConfigModels.mockRejectedValueOnce(new Error('Model catalogue is unavailable.'));
    const noModels = mountWizard();
    await openMinds(noModels);
    expect(noModels.get('#wizard-interruption').text()).toContain('Important events');
    expect(noModels.get('#wizard-model').text()).toContain('My default');
    expect(noModels.text()).toContain('Model catalogue is unavailable.');
    await click(noModels, 'Next');
    await click(noModels, 'Save only');
    await flushPromises();
    expect(savedConfig().llmPlayers[1]?.pacing?.interruption).toBe('importantEvents');
  });

  it('groups role radios and offers recovery when setup styles are unavailable', async () => {
    const wrapper = mountWizard({ agents: [], agentsError: 'The agent catalogue is unavailable.' });

    expect(wrapper.get('fieldset legend').text()).toBe('Choose your role');
    expect(wrapper.findAll('input[type="radio"]').every(input => input.attributes('name') === 'wizard-role')).toBe(true);
    await click(wrapper, 'Next');
    await click(wrapper, 'Next');
    expect(wrapper.text()).toContain('Game setup styles could not be loaded.');
    await click(wrapper, 'Retry styles');
    await click(wrapper, 'Open Advanced Configuration');
    expect(wrapper.emitted('retryAgents')).toHaveLength(1);
    expect(wrapper.emitted('advanced')).toHaveLength(1);

    await wrapper.setProps({ agents, agentsError: null });
    expect(wrapper.findAll('.p-btn').find(button => button.text() === 'Next')?.attributes('disabled')).toBeUndefined();
  });

  it('limits labelled civilization sliders and keeps the last seat for a directing player', async () => {
    const wrapper = mountWizard();
    await wrapper.get('input[value="direct"]').setValue(true);
    await click(wrapper, 'Next');
    const civs = slider(wrapper, 'Civilizations in the game');
    expect([civs.attributes('min'), civs.attributes('max'), civs.attributes('step')]).toEqual(['2', '12', '2']);

    await civs.setValue('4');
    const agentic = slider(wrapper, 'Agentic AI civilizations');
    expect([agentic.attributes('min'), agentic.attributes('max'), agentic.attributes('step')]).toEqual(['0', '3', '1']);
    await agentic.setValue('3');
    await click(wrapper, 'Next');
    await flushPromises();
    await click(wrapper, 'Next');
    await click(wrapper, 'Save only');
    await flushPromises();

    const pacing = { everyTurns: 5, interruption: 'importantEvents' };
    expect(savedConfig().llmPlayers).toEqual({
      0: { strategist: 'simple-strategist', pacing },
      1: { strategist: 'simple-strategist', pacing },
      2: { strategist: 'simple-strategist', pacing },
      3: { strategist: 'human-strategist', mode: 'Flavor', pacing },
    });
  });

  it('saves the chosen decision interval and reaction on agentic seats', async () => {
    const wrapper = mountWizard();
    await openMinds(wrapper);
    await wrapper.get('#wizard-pace').setValue('3');
    await wrapper.get('#wizard-interruption').setValue('none');
    await click(wrapper, 'Next');
    await click(wrapper, 'Save only');
    await flushPromises();

    expect(savedConfig().llmPlayers[1]?.pacing).toEqual({ everyTurns: 3, interruption: 'none' });
    expect(savedConfig().llmPlayers[3]?.pacing).toEqual({ everyTurns: 3, interruption: 'none' });
  });

  it.each(['0', '2.5'])('blocks a decision interval of %s before confirmation or save', async everyTurns => {
    const wrapper = mountWizard();
    await openMinds(wrapper);
    await wrapper.get('#wizard-pace').setValue(everyTurns);

    expect(wrapper.findAll('.p-btn').find(button => button.text() === 'Next')?.attributes('disabled')).toBeDefined();
    await click(wrapper, 'Next');
    expect(wrapper.find('#wizard-pace').exists()).toBe(true);
    expect(wrapper.find('#wizard-name').exists()).toBe(false);
    expect(api.saveSessionConfig).not.toHaveBeenCalled();
  });

  it('writes no model override for My default and only llms.default for an explicit model', async () => {
    const wrapper = mountWizard();
    await openMinds(wrapper);
    await click(wrapper, 'Next');
    await click(wrapper, 'Save only');
    await flushPromises();
    expect(savedConfig(0).llmPlayers[1]?.llms).toBeUndefined();

    const explicit = mountWizard();
    await openMinds(explicit);
    await explicit.get('#wizard-model').setValue('openai/gpt-5');
    await click(explicit, 'Next');
    await click(explicit, 'Save only');
    await flushPromises();
    expect(savedConfig(1).llmPlayers[1]?.llms).toEqual({ default: 'openai/gpt-5' });
  });

  const vp = { strategist: 'none-strategist' };
  it.each([
    ['play', false, { 1: vp, 2: vp, 3: vp, 4: vp, 5: vp, 6: vp, 7: vp }],
    ['watch', true, { 0: vp, 1: vp, 2: vp, 3: vp, 4: vp, 5: vp, 6: vp, 7: vp }],
    ['direct', true, { 0: vp, 1: vp, 2: vp, 3: vp, 4: vp, 5: vp, 6: vp, 7: { strategist: 'human-strategist', mode: 'Flavor' } }],
  ] as const)('saves a %s game with zero agentic seats without loading AI choices', async (role, autoPlay, seats) => {
    const wrapper = mountWizard({ agents: [], agentsError: 'Unavailable' });
    await wrapper.get(`input[value="${role}"]`).setValue(true);
    await click(wrapper, 'Next');
    await slider(wrapper, 'Agentic AI civilizations').setValue('0');
    await click(wrapper, 'Next');

    expect(wrapper.get('[aria-current="step"]').text()).toContain('Confirm');
    await click(wrapper, 'Save & Play');
    await flushPromises();

    const config = savedConfig();
    expect(config.autoPlay).toBe(autoPlay);
    expect(config.llmPlayers).toEqual(seats);
    expect(api.getConfigModels).not.toHaveBeenCalled();
    expect(api.getPacingInterruptions).not.toHaveBeenCalled();
  });

  it.each(['diplomats', 'vp'] as const)('skips the agentic questions for the %s play style', async playStyle => {
    const wrapper = mountWizard();
    await wrapper.setProps({ visible: false, playStyle });
    await wrapper.setProps({ visible: true });
    await click(wrapper, 'Next');
    expect(wrapper.find('#wizard-agentic').exists()).toBe(false);
    await click(wrapper, 'Next');
    await click(wrapper, 'Save only');
    await flushPromises();

    expect(Object.values(savedConfig().llmPlayers)).toEqual(Array(7).fill({ strategist: 'none-strategist' }));
  });

  it('restores the minds step when a player goes back and adds an agentic seat', async () => {
    const wrapper = mountWizard();
    await click(wrapper, 'Next');
    await slider(wrapper, 'Agentic AI civilizations').setValue('0');
    await click(wrapper, 'Next');
    expect(wrapper.find('#wizard-name').exists()).toBe(true);
    await click(wrapper, 'Back');
    await wrapper.get('#wizard-agentic').setValue('1');
    await click(wrapper, 'Next');
    expect(wrapper.find('#wizard-model').exists()).toBe(true);
  });

  it('emits the server-canonical saved configuration and the play request, then closes', async () => {
    api.saveSessionConfig.mockResolvedValue({ filename: 'my_first_game.json' });
    const wrapper = mountWizard();
    await openMinds(wrapper);
    await click(wrapper, 'Next');
    await click(wrapper, 'Save & Play');
    await flushPromises();

    expect(wrapper.emitted('saved')?.[0]).toEqual([expect.objectContaining({ name: 'my_first_game' }), true]);
    expect(wrapper.emitted('update:visible')).toContainEqual([false]);
  });

  it('shows the same seats in the preview and confirmation, and the file it will save', async () => {
    const wrapper = mountWizard();
    await click(wrapper, 'Next');
    const expectedSeats = ['0:You', '1-3:Agentic AI', '4-7:Vox Populi AI'];
    expect(seatTable(wrapper)).toEqual(expectedSeats);

    await click(wrapper, 'Next');
    await flushPromises();
    await click(wrapper, 'Next');
    expect(seatTable(wrapper)).toEqual(expectedSeats);
    const shownFile = JSON.parse(wrapper.get('details pre').text()) as StrategistSessionConfig;

    await click(wrapper, 'Save only');
    await flushPromises();
    expect(savedConfig()).toEqual(shownFile);
  });

  it('requires confirmation before replacing an existing configuration', async () => {
    const wrapper = mountWizard({ existingConfigNames: ['MY-FIRST-GAME'] });
    await openMinds(wrapper);
    await click(wrapper, 'Next');
    await click(wrapper, 'Save only');

    expect(api.saveSessionConfig).not.toHaveBeenCalled();
    expect(confirm.require).toHaveBeenCalledWith(expect.objectContaining({
      header: 'Replace Configuration',
      acceptLabel: 'Replace',
    }));

    const confirmation = confirm.require.mock.calls[0]?.[0];
    confirmation.accept();
    await flushPromises();
    expect(api.saveSessionConfig).toHaveBeenCalledOnce();
  });

  it('blocks a fractional count before it can preview or save a different configuration', async () => {
    const wrapper = mountWizard();
    await click(wrapper, 'Next');
    await wrapper.find('#wizard-agentic').setValue('2.5');

    expect(wrapper.text()).toContain('Agentic AI must be a whole number');
    expect(wrapper.findAll('.p-btn').find(button => button.text() === 'Next')?.attributes('disabled')).toBeDefined();
    await click(wrapper, 'Next');
    expect(wrapper.text()).toContain('Who is in the game?');
    expect(api.saveSessionConfig).not.toHaveBeenCalled();
  });
});
