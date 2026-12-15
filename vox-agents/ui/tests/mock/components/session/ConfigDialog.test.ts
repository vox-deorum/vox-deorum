import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import ConfigDialog from '@/components/session/ConfigDialog.vue';
import type { StrategistSessionConfig } from '@/utils/types';
import { ButtonStub, InputTextStub } from '../../../helpers/stubs.js';

const { api } = vi.hoisted(() => ({
  api: { getAgents: vi.fn(), getPacingInterruptions: vi.fn() },
}));

vi.mock('@/api/client', async importOriginal => ({ ...(await importOriginal<typeof import('@/api/client')>()), api }));

const DialogStub = defineComponent({
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div><slot /><slot name="footer" /></div>',
});

const configWithMetadata: StrategistSessionConfig & { filename: string; updatedAt: string } = {
  name: 'starter',
  filename: 'starter.json',
  updatedAt: '2026-08-01T12:00:00.000Z',
  type: 'strategist',
  autoPlay: true,
  description: 'Diplomacy experiment',
  repetition: 2,
  randomizeSeating: 7,
  llmPlayers: {
    1: { strategist: 'simple-strategist', pacing: { everyTurns: 5 } },
    2: { strategist: 'simple-strategist' },
  },
};

/** Mounts the advanced editor with its child controls replaced by simple slots. */
function mountDialog() {
  return mount(ConfigDialog, {
    props: { visible: false, mode: 'edit', config: structuredClone(configWithMetadata) },
    global: {
      stubs: {
        Dialog: DialogStub,
        Button: ButtonStub,
        Card: { template: '<div><slot name="content" /></div>' },
        InputText: true,
        Textarea: InputTextStub,
        Checkbox: true,
        SessionRunControls: true,
        PlayerConfigEditor: true,
      },
    },
  });
}

describe('ConfigDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getPacingInterruptions.mockResolvedValue({ interruptions: [] });
  });

  it('saves a description edit without list metadata and keeps every other session field', async () => {
    const wrapper = mountDialog();
    await wrapper.setProps({ visible: true });
    await flushPromises();
    await wrapper.get('#configDescription').setValue('Trade experiment');

    const saveButton = wrapper.findAll('button').find(button => button.text() === 'Save');
    if (!saveButton) throw new Error('Missing Save button.');
    await saveButton.trigger('click');

    const [name, saved] = wrapper.emitted('save')?.[0] as [string, StrategistSessionConfig];
    expect(name).toBe('starter');
    expect(saved).toEqual({
      name: 'starter', type: 'strategist', autoPlay: true, description: 'Trade experiment', repetition: 2, randomizeSeating: 7,
      llmPlayers: {
        1: { strategist: 'simple-strategist', pacing: { everyTurns: 5 } },
        2: { strategist: 'simple-strategist' },
      },
    });
  });
});
