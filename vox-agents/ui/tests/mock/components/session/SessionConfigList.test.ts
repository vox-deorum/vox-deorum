import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import type { DirectiveBinding } from 'vue';
import SessionConfigList from '@/components/session/SessionConfigList.vue';
import type { AgentInfo, SessionConfigEntry, StrategistSessionConfig, VoxAgentsConfig } from '@/utils/types';
import { ButtonStub, TagStub, ToolbarStub } from '../../../helpers/stubs.js';

const agents: AgentInfo[] = [
  { name: 'simple-strategist', displayName: 'Simple LLM Strategist', description: 'A direct strategist', tags: ['strategist'], modelSize: 'default' },
  { name: 'none-strategist', displayName: 'Vox Populi AI', description: 'The Civ V AI', tags: ['strategist'], modelSize: 'default' },
];

const globalLlms: VoxAgentsConfig['llms'] = {
  default: 'openai/gpt-5-mini',
};

/** Exposes tooltip bindings as DOM attributes so the compact pace copy is testable. */
const tooltipDirective = {
  mounted(element: HTMLElement, binding: DirectiveBinding<string>) {
    element.setAttribute('data-tooltip', binding.value);
  },
};

const stubs = {
  Toolbar: ToolbarStub,
  Tag: TagStub,
  Button: ButtonStub,
  InputText: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template: '<input class="search-input" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  Select: {
    props: ['modelValue', 'options'],
    emits: ['update:modelValue'],
    template: '<select class="sort-select" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option></select>',
  },
  Menu: {
    props: ['model'],
    methods: { toggle: () => undefined },
    template: '<div class="action-menu"><template v-for="item in model" :key="item.label"><button v-if="!item.separator" @click="item.command">{{ item.label }}</button></template></div>',
  },
  Message: {
    template: '<div class="p-message"><slot /></div>',
  },
  ProgressSpinner: {
    template: '<div class="p-spinner" />',
  },
};

/** The saved session fields of the standard fixture, without list metadata. */
const standardSession: StrategistSessionConfig = {
  name: 'standard-game',
  type: 'strategist',
  autoPlay: false,
  llmPlayers: {
    1: { strategist: 'simple-strategist', pacing: { everyTurns: 5, interruption: 'importantEvents' } },
    2: { strategist: 'simple-strategist', pacing: { everyTurns: 5, interruption: 'importantEvents' } },
    3: { strategist: 'none-strategist' },
  },
};

/** Build a config fixture with complete session-list metadata. */
function makeConfig(name = 'standard-game'): SessionConfigEntry {
  return { ...structuredClone(standardSession), name, filename: `${name}.json`, updatedAt: '2026-08-01T12:00:00.000Z' };
}

/** Mount the list with defaults for non-rendering state props. */
function mountList(configs: readonly SessionConfigEntry[]) {
  return mount(SessionConfigList, {
    props: {
      configs,
      agents,
      globalLlms,
      loading: false,
      error: null,
      sessionActive: false,
      startingSession: false,
      highlightedConfigName: null,
    },
    global: {
      stubs,
      directives: { tooltip: tooltipDirective },
    },
  });
}

/** Clicks the first button with a visible label. */
async function clickLabel(wrapper: ReturnType<typeof mount>, label: string): Promise<void> {
  const button = wrapper.findAll('button').find(candidate => candidate.text() === label);
  if (!button) throw new Error(`Missing ${label} button.`);
  await button.trigger('click');
}

/** Expands one configuration row and returns the details row it controls. */
async function expand(wrapper: ReturnType<typeof mount>, name: string) {
  const expander = wrapper.get(`button[aria-label="Show details for ${name}"]`);
  await expander.trigger('click');
  return wrapper.get(`[id="${expander.attributes('aria-controls')}"]`);
}

describe('SessionConfigList', () => {
  it('shows setup, pacing and seat rotation for a seed of zero but not when rotation is off', async () => {
    const wrapper = mountList([
      { ...makeConfig('seed-zero'), autoPlay: true, repetition: 3, randomizeSeating: 0 },
      { ...makeConfig('fixed-seats'), randomizeSeating: false },
    ]);
    const cells = wrapper.findAll('[role="row"]').find(row => row.text().includes('seed-zero'))!.findAll('[role="cell"]');
    const [mode, civs, map, agentic, pace] = cells.slice(2, 7);

    expect(mode!.text()).toMatch(/Watch.*3/);
    expect([civs!.text(), map!.text()]).toEqual(['4', 'Tiny']);
    expect(agentic!.text()).toMatch(/2.*Simple LLM Strategist/);
    expect(pace!.text()).toContain('5');
    expect(pace!.attributes('data-tooltip')).toMatch(/5.*important events/i);
    expect((await expand(wrapper, 'seed-zero')).text()).toMatch(/rotating seats/i);
    expect((await expand(wrapper, 'fixed-seats')).text()).not.toMatch(/rotating seats/i);
  });

  it('starts guided or advanced setup from the list, and guided setup from an empty list', async () => {
    const wrapper = mountList([makeConfig()]);
    await clickLabel(wrapper, 'Setup Wizard');
    await clickLabel(wrapper, 'New Configuration');
    expect(wrapper.emitted('create')).toHaveLength(1);
    expect(wrapper.emitted('advancedCreate')).toHaveLength(1);

    const empty = mountList([]);
    await clickLabel(empty, 'Set up a game');
    expect(empty.emitted('create')).toHaveLength(1);
  });

  it('expands the seat summary and runs edit, duplicate and view file without list metadata', async () => {
    const wrapper = mountList([makeConfig()]);
    const details = await expand(wrapper, 'standard-game');
    expect(details.findAll('[role="row"]').map(row => row.findAll('[role="cell"]').slice(0, 2).map(cell => cell.text()).join(':')).slice(1))
      .toEqual(['0:You', '1-2:Agentic AI', '3:Vox Populi AI']);

    for (const action of ['Edit', 'Duplicate', 'View file']) {
      await wrapper.get('button[aria-label="Configuration actions"]').trigger('click');
      await clickLabel(wrapper, action);
    }
    expect(wrapper.emitted('edit')).toEqual([[standardSession]]);
    expect(wrapper.emitted('duplicate')).toEqual([[standardSession]]);
    expect(JSON.parse(wrapper.get('details pre').text())).toEqual(standardSession);
  });

  it('emits the selected configuration when starting a row', async () => {
    const wrapper = mountList([makeConfig()]);

    await wrapper.get('button[aria-label="Start session"]').trigger('click');

    expect(wrapper.emitted('start')).toEqual([[standardSession]]);
  });

  it('exposes named actions and an expandable details row for a filename with spaces and punctuation', async () => {
    const config = { ...makeConfig('My game!'), filename: 'My game!.json' };
    const wrapper = mountList([config]);
    const expander = wrapper.get('button[aria-label="Show details for My game!"]');

    expect(wrapper.get('[role="table"]').attributes('aria-label')).toBe('Game configurations');
    expect(wrapper.find('button[aria-label="Start session"]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label="Configuration actions"]').exists()).toBe(true);
    expect(expander.attributes('aria-expanded')).toBe('false');
    expect(expander.attributes('aria-controls')).not.toMatch(/\s/);

    const details = await expand(wrapper, 'My game!');
    const collapser = wrapper.get('button[aria-label="Hide details for My game!"]');
    expect(collapser.attributes('aria-expanded')).toBe('true');
    expect(details.attributes('role')).toBe('row');
    expect(details.find('[role="table"][aria-label="Seats in My game!"]').exists()).toBe(true);
  });

  it('filters by description after the search input changes', async () => {
    vi.useFakeTimers();
    const matching = { ...makeConfig('cooperative-game'), description: 'A diplomacy experiment' };
    const wrapper = mountList([makeConfig(), matching]);

    await wrapper.get('.search-input').setValue('diplomacy');
    await vi.advanceTimersByTimeAsync(300);

    expect(wrapper.text()).toContain('cooperative-game');
    expect(wrapper.text()).not.toContain('standard-game');
  });
});

afterEach(() => {
  vi.useRealTimers();
});
