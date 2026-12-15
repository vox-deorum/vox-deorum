import { describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import AgentModelMappings from '@/components/config/AgentModelMappings.vue';
import type { AgentMapping, SelectOption } from '@/utils/types';

const DropdownStub = defineComponent({
  props: ['modelValue', 'options', 'placeholder', 'showClear'],
  emits: ['update:modelValue'],
  template: '<select><option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option></select>'
});

const ButtonStub = defineComponent({
  props: ['disabled', 'label'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')">{{ label }}<slot /></button>'
});

const mappings: AgentMapping[] = [{ agent: 'Strategist', model: 'openrouter/chat' }];
const agentTypes: SelectOption[] = [{ label: 'Strategist', value: 'Strategist' }];
const availableModels: SelectOption[] = [{ label: 'Chat', value: 'openrouter/chat' }, { label: 'GPT', value: 'openai/gpt-5' }];

/** Mount mappings with PrimeVue controls replaced by event-focused stubs. */
function mountMappings(modelOptions = availableModels, types = agentTypes): VueWrapper {
  return mount(AgentModelMappings, {
    props: {
      mappings,
      agentTypes: types,
      availableModels: modelOptions,
      embeddingModels: [{ label: 'Embedder', value: 'openai/embedder' }, { label: 'New embedder', value: 'openai/new-embedder' }],
      embedderModel: 'openai/embedder',
      evaluationModels: [{ label: 'Judge', value: 'openai/judge' }],
      evaluatorModel: null,
      tierModels: { default: 'openrouter/chat', small: null, large: null }
    },
    global: {
      stubs: {
        Dropdown: DropdownStub,
        Button: ButtonStub,
        Card: { template: '<section><slot name="title" /><slot name="subtitle" /><slot name="content" /></section>' }
      }
    }
  });
}

/** Find the model dropdown in the row labeled by a tier name or by its agent assignment. */
function modelControl(wrapper: VueWrapper, name: string) {
  const row = wrapper.findAll('.field-row').find(candidate =>
    candidate.find('.mapping-label').exists()
      ? candidate.get('.mapping-label').text() === name
      : candidate.findComponent(DropdownStub).props('modelValue') === name);
  if (!row) throw new Error(`No model row for ${name}`);
  const dropdowns = row.findAllComponents(DropdownStub);
  return dropdowns[dropdowns.length - 1]!;
}

/** Pick a value the named control offers, or clear it with null, as a player would. */
async function pick(wrapper: VueWrapper, name: string, value: string | null): Promise<void> {
  const control = modelControl(wrapper, name);
  if (value !== null) expect((control.props('options') as SelectOption[]).map(option => option.value)).toContain(value);
  await control.vm.$emit('update:modelValue', value);
}

/** Return the discovery choice the dropdown offers next to its models. */
function moreValue(control: ReturnType<typeof modelControl>): string {
  const options = control.props('options') as SelectOption[];
  return options.find(option => /more/i.test(option.label))!.value;
}

describe('AgentModelMappings', () => {
  it('adds a blank visible row without writing a tier when there are no models or agent types', async () => {
    for (const [types, agent] of [[agentTypes, 'Strategist'], [[], '']] as const) {
      const wrapper = mountMappings([], [...types]);
      const add = wrapper.findAll('button').find(button => button.text() === 'Add Mapping')!;
      expect(add.attributes('disabled')).toBeUndefined();
      await add.trigger('click');

      expect(wrapper.emitted('update:mappings')).toEqual([[[...mappings, { agent, model: '' }]]]);
      expect(wrapper.emitted('update:tierModel')).toBeUndefined();
    }
  });

  it('requires a Main AI model and lets Quick and Deep AI fall back to it', () => {
    const wrapper = mountMappings();
    const main = modelControl(wrapper, 'Main AI');

    expect(main.props('modelValue')).toBe('openrouter/chat');
    expect(main.props('showClear')).toBe(false);
    for (const tier of ['Quick AI', 'Deep AI']) {
      expect(modelControl(wrapper, tier).props('modelValue')).toBeNull();
      expect(modelControl(wrapper, tier).props('showClear')).toBe(true);
    }
  });

  it('emits offered tier, mapping, embedder and judge choices and clears the optional ones', async () => {
    const wrapper = mountMappings();
    await pick(wrapper, 'Quick AI', 'openai/gpt-5');
    await pick(wrapper, 'Deep AI', null);
    await pick(wrapper, 'Strategist', 'openai/gpt-5');
    await pick(wrapper, 'Embedder', 'openai/new-embedder');
    await pick(wrapper, 'Embedder', null);
    await pick(wrapper, 'Judge AI', 'openai/judge');

    expect(wrapper.emitted('update:tierModel')).toEqual([['small', 'openai/gpt-5'], ['large', null]]);
    expect(wrapper.emitted('update:mappings')).toEqual([[[{ agent: 'Strategist', model: 'openai/gpt-5' }]]]);
    expect(wrapper.emitted('update:embedderModel')).toEqual([['openai/new-embedder'], [null]]);
    expect(wrapper.emitted('update:evaluatorModel')).toEqual([['openai/judge']]);
    expect(wrapper.emitted('discover-tier')).toBeUndefined();
  });

  it('opens the matching discovery flow from More without replacing any assignment', async () => {
    const wrapper = mountMappings();
    for (const name of ['Deep AI', 'Strategist', 'Embedder', 'Judge AI']) {
      const control = modelControl(wrapper, name);
      await control.vm.$emit('update:modelValue', moreValue(control));
    }

    expect(wrapper.emitted('discover-tier')).toEqual([['large']]);
    expect(wrapper.emitted('discover-model')).toEqual([[0]]);
    expect(wrapper.emitted('discover-embedder')).toEqual([[]]);
    expect(wrapper.emitted('discover-evaluator')).toEqual([[]]);
    for (const event of ['update:tierModel', 'update:mappings', 'update:embedderModel', 'update:evaluatorModel']) {
      expect(wrapper.emitted(event)).toBeUndefined();
    }
  });
});
