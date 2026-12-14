import { afterEach, describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import Dialog from 'primevue/dialog';
import VueJsonPretty from 'vue-json-pretty';
import DetailDialog from '@/components/shared/DetailDialog.vue';
import MarkdownText from '@/components/shared/MarkdownText.vue';

let wrapper: VueWrapper | undefined;

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
});

describe('library defaults the UI relies on', () => {
  it('keeps Escape closing and the JSON display settings of the detail dialog', () => {
    wrapper = mount(DetailDialog, {
      attachTo: document.body,
      props: { visible: true, header: 'Tool call', entries: [{ label: 'Arguments', value: { city: 'Rome', nested: { size: 3 } } }] },
      global: { plugins: [PrimeVue] },
    });

    expect(wrapper.findComponent(Dialog).props('closeOnEscape')).toBe(true);
    wrapper.unmount();

    // jsdom does not render the dialog body, so mount the viewer with the props DetailDialog passes.
    wrapper = mount(VueJsonPretty, {
      props: { data: { city: 'Rome', nested: { size: 3 } }, showIcon: true, deep: 3, highlightSelectedNode: false },
    });
    expect(wrapper.props()).toMatchObject({
      showLineNumber: false,
      collapsedOnClickBrackets: true,
      showDoubleQuotes: true,
      virtual: false,
      showIcon: true,
      deep: 3,
      highlightSelectedNode: false,
    });
    expect(wrapper.text()).toContain('"city"');
    expect(wrapper.text()).toContain('"Rome"');
  });

  it('renders GitHub-flavoured Markdown tables and strikethrough in messages', () => {
    wrapper = mount(MarkdownText, {
      props: { content: '| City | Size |\n| --- | --- |\n| Rome | 3 |\n\n~~old plan~~\nnew line' },
    });

    expect(wrapper.find('table').exists()).toBe(true);
    expect(wrapper.findAll('td').map(cell => cell.text())).toEqual(['Rome', '3']);
    expect(wrapper.find('del').text()).toBe('old plan');
    expect(wrapper.find('br').exists()).toBe(true);
  });
});
