import { describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import AgentModelMappings from '@/components/config/AgentModelMappings.vue';
import ModelSelect from '@/components/shared/ModelSelect.vue';
import type { AgentMapping, SelectOption } from '@/utils/types';

const DropdownStub = defineComponent({
  props: ['modelValue', 'options'],
  emits: ['update:modelValue'],
  template: '<select><option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option></select>'
});

const ButtonStub = defineComponent({
  props: ['disabled', 'label'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')">{{ label }}<slot /></button>'
});

const mappings: AgentMapping[] = [{ agent: 'Strategist', model: 'openrouter/chat' }, { agent: 'Strategist.evaluator', model: 'openai/judge' }];
const agentTypes: SelectOption[] = [{ label: 'Strategist', value: 'Strategist' }];

/** Mount mappings with PrimeVue controls replaced by event-focused stubs. */
function mountMappings(types = agentTypes): VueWrapper {
  return mount(AgentModelMappings, {
    props: {
      mappings,
      agentTypes: types,
      definitions: [],
      apiKeys: {},
      embedderModel: 'openai/embedder',
      evaluatorModel: null,
      tierModels: { default: 'openrouter/chat', small: null, large: null }
    },
    global: {
      stubs: {
        Dropdown: DropdownStub,
        ModelSelect: true,
        Button: ButtonStub,
        Card: { template: '<section><slot name="title" /><slot name="subtitle" /><slot name="content" /></section>' }
      }
    }
  });
}

/** Find the model list in the row labeled by a tier name or by its agent assignment. */
function modelControl(wrapper: VueWrapper, name: string) {
  const row = wrapper.findAll('.field-row').find(candidate =>
    candidate.find('.mapping-label').exists()
      ? candidate.get('.mapping-label').text() === name
      : candidate.findComponent(DropdownStub).props('modelValue') === name);
  if (!row) throw new Error(`No model row for ${name}`);
  return row.findComponent(ModelSelect);
}

describe('AgentModelMappings', () => {
  it('adds a blank visible row without writing a tier with or without agent types', async () => {
    for (const [types, agent] of [[agentTypes, 'Strategist'], [[], '']] as const) {
      const wrapper = mountMappings([...types]);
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
    expect(main.attributes('showclear')).toBe('false');
    for (const tier of ['Quick AI', 'Deep AI']) {
      expect(modelControl(wrapper, tier).props('modelValue')).toBeNull();
      expect(modelControl(wrapper, tier).attributes('showclear')).toBe('true');
    }
  });

  it('asks each list for the models its job needs', () => {
    const wrapper = mountMappings();
    const roles = Object.fromEntries(['Main AI', 'Strategist', 'Strategist.evaluator', 'Embedder', 'Judge AI']
      .map(name => [name, modelControl(wrapper, name).props('modelRole') ?? 'chat']));
    expect(roles).toEqual({ 'Main AI': 'chat', Strategist: 'chat', 'Strategist.evaluator': 'judge', Embedder: 'embedding', 'Judge AI': 'judge' });
  });

  it('emits the choice of every list, with the model it named and the keys that came with it', async () => {
    const wrapper = mountMappings();
    /** Choose or clear a value in the named list. */
    const pick = (name: string, value: string | null) => modelControl(wrapper, name).vm.$emit('update:modelValue', value);
    pick('Quick AI', 'openai/gpt-5');
    pick('Deep AI', null);
    pick('Strategist', 'openai/gpt-5');
    pick('Embedder', null);
    pick('Judge AI', 'openai/judge');
    const chosen = { id: 'openai/gpt-5', provider: 'openai', name: 'gpt-5' };
    modelControl(wrapper, 'Quick AI').vm.$emit('choose', chosen, { OPENAI_API_KEY: 'key' });

    expect(wrapper.emitted('update:tierModel')).toEqual([['small', 'openai/gpt-5'], ['large', null]]);
    expect(wrapper.emitted('update:mappings')).toEqual([[[{ agent: 'Strategist', model: 'openai/gpt-5' }, mappings[1]]]]);
    expect(wrapper.emitted('update:embedderModel')).toEqual([[null]]);
    expect(wrapper.emitted('update:evaluatorModel')).toEqual([['openai/judge']]);
    expect(wrapper.emitted('choose')).toEqual([[chosen, { OPENAI_API_KEY: 'key' }]]);
  });
});
