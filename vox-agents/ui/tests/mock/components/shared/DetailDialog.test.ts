import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import DetailDialog from '@/components/shared/DetailDialog.vue';

describe('DetailDialog', () => {
  it('shows labelled plain and structured values and closes on Escape', async () => {
    const wrapper = mount(DetailDialog, {
      attachTo: document.body,
      props: {
        visible: true,
        // A parent's v-model: the emitted update flows back into the prop.
        'onUpdate:visible': (visible: boolean) => wrapper.setProps({ visible }),
        header: 'get-city',
        entries: [
          { label: 'Turn', value: 87 },
          { label: 'Output', value: { city: 'Rome', nested: { size: 3 } }, dividerBefore: true },
        ],
      },
      // The real transition runs PrimeVue's enter hook, which binds Escape.
      global: { plugins: [PrimeVue], stubs: { transition: false } },
    });
    await flushPromises();

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('get-city');
    const rows = [...dialog.querySelectorAll('.detail-row')].map(row => row.textContent ?? '');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/Turn:\s*87/);
    for (const shown of ['Output:', 'city', 'Rome', 'size', '3']) expect(rows[1]).toContain(shown);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
    await flushPromises();
    await vi.waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeNull());
  });
});
