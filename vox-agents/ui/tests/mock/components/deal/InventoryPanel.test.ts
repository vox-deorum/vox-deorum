import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';

import InventoryPanel from '@/components/deal/InventoryPanel.vue';
import { buildSideCatalog } from '@/utils/deal/deal-catalog';
import type { NormalizedSideRange, PromiseTargetInfo } from '@/utils/types';
import { range, carthageTarget } from '../../../../../tests/helpers/ui-deal.js';

/** Build this side's categories the way DealScreen does, owner=0 (you), other=1 (counterpart). */
const cats = (over: Partial<NormalizedSideRange> = {}, promiseTargets: PromiseTargetInfo[] = []) =>
  buildSideCatalog({
    ownerID: 0,
    otherID: 1,
    range: range(over),
    currentItems: [],
    currentPromises: [],
    durations: { defaultDuration: 30, peaceDuration: 10, relationshipDuration: 25 },
    promiseTargets,
  });

function mountPanel(categories: ReturnType<typeof cats>, props: Record<string, unknown> = {}) {
  return mount(InventoryPanel, {
    props: { side: 'left', label: 'You, Rome', categories, locked: false, busy: false, ...props },
    global: { directives: { tooltip: {} } },
  });
}

const row = (wrapper: ReturnType<typeof mountPanel>, label: string) =>
  wrapper.findAll('button.deal-row').find((b) => b.text().includes(label));

describe('InventoryPanel', () => {
  it('renders the side label and emits add-term with the item when a legal row is clicked', async () => {
    const wrapper = mountPanel(cats());
    expect(wrapper.find('.deal-panel-left .deal-panel-title').text()).toContain('You, Rome');

    await row(wrapper, 'Open Borders')!.trigger('click');

    expect(wrapper.emitted('add-term')).toHaveLength(1);
    expect(wrapper.emitted('add-term')![0]![0]).toMatchObject({
      kind: 'item',
      item: { itemType: 'OPEN_BORDERS', fromPlayerID: 0, toPlayerID: 1 },
    });
  });

  it('marks a structurally impossible row aria-disabled and never adds it', async () => {
    const wrapper = mountPanel(cats({ defensivePact: { legal: false, reasons: ['No embassy'] } }));
    const pact = row(wrapper, 'Defensive Pact')!;
    expect(pact.attributes('aria-disabled')).toBe('true');

    await pact.trigger('click');
    expect(wrapper.emitted('add-term')).toBeUndefined();
  });

  it('adds nothing while locked or busy, from regular rows or promise targets', async () => {
    for (const state of ['locked', 'busy']) {
      const wrapper = mountPanel(cats({}, [carthageTarget]), { [state]: true });
      const borders = row(wrapper, 'Open Borders')!;
      expect(borders.attributes('aria-disabled'), state).toBe('true');
      await borders.trigger('click');
      await row(wrapper, 'cooperative war')!.trigger('click');
      expect(row(wrapper, 'Carthage'), state).toBeUndefined();

      // A target list opened before the panel became blocked cannot add either.
      await wrapper.setProps({ [state]: false });
      await row(wrapper, 'cooperative war')!.trigger('click');
      await wrapper.setProps({ [state]: true });
      await row(wrapper, 'Carthage')!.trigger('click');

      expect(wrapper.emitted('add-term'), state).toBeUndefined();
      wrapper.unmount();
    }
  });

  it('expands a targeted promise row and emits the already-targeted term when a target is chosen', async () => {
    const wrapper = mountPanel(cats({}, [carthageTarget]));
    await row(wrapper, 'cooperative war')!.trigger('click');
    await row(wrapper, 'Carthage')!.trigger('click');

    expect(wrapper.emitted('add-term')).toHaveLength(1);
    expect(wrapper.emitted('add-term')![0]![0]).toMatchObject({
      kind: 'promise',
      promise: { promiseType: 'COOP_WAR', promiserID: 0, recipientID: 1, targetPlayerID: 3 },
    });
  });
});
