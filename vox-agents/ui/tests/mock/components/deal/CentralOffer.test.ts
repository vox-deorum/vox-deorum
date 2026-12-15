import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import type { DirectiveBinding } from 'vue';

import CentralOffer from '@/components/deal/CentralOffer.vue';
import { range, carthageTarget, dealStubs } from '../../../../../tests/helpers/ui-deal.js';

const inspected = (over: Record<string, unknown> = {}) => ({
  fromPlayerID: 0, toPlayerID: 1, itemType: 'OPEN_BORDERS',
  legality: true, reasons: [], valueIfIGive: 99, valueIfIReceive: 88, ...over,
});

/** Records each tooltip's text on its element so tests can read the reason a row explains. */
const recordTooltip = (el: HTMLElement, binding: DirectiveBinding<string>) => {
  el.dataset.tooltip = binding.value ?? '';
};

function mountOffer(props: Record<string, unknown> = {}) {
  return mount(CentralOffer, {
    props: {
      items: [{ fromPlayerID: 0, toPlayerID: 1, itemType: 'OPEN_BORDERS' }],
      promises: [],
      inspectedItems: [inspected()],
      inspectedPromises: [],
      youID: 0,
      counterpartID: 1,
      youLabel: 'You',
      counterpartLabel: 'Them',
      ranges: { '0': range(), '1': range() },
      promiseTargets: [],
      locked: false,
      busy: false,
      ...props,
    },
    global: { stubs: dealStubs, directives: { tooltip: { mounted: recordTooltip, updated: recordTooltip } } },
  });
}

/** The offer row whose label includes `label`. */
const offerRow = (wrapper: ReturnType<typeof mountOffer>, label: string) =>
  wrapper.findAll('.deal-offer-row').find((row) => row.text().includes(label))!;

describe('CentralOffer', () => {
  it('edits and removes the right term in the giver column', async () => {
    const wrapper = mountOffer({
      items: [
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'GOLD', amount: 50 },
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'OPEN_BORDERS' },
      ],
      inspectedItems: [inspected({ itemType: 'GOLD' }), inspected()],
    });
    const [youColumn, themColumn] = wrapper.findAll('.deal-offer-col');
    expect(youColumn!.find('.deal-offer-col-title').text()).toContain('You give');
    expect(youColumn!.text()).toContain('Open Borders');
    expect(themColumn!.text()).not.toContain('Open Borders');

    const amount = wrapper.find('.number-stub');
    (amount.element as HTMLInputElement).value = '120';
    await amount.trigger('input');
    await offerRow(wrapper, 'Open Borders').find('.deal-offer-x').trigger('click');

    expect(wrapper.emitted('update-item')).toEqual([[0, { amount: 120 }]]);
    expect(wrapper.emitted('remove-item')).toEqual([[1]]);
  });

  it('limits each amount editor to what the giver can offer', () => {
    const wrapper = mountOffer({
      items: [
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'GOLD', amount: 50 },
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'GOLD_PER_TURN', amount: 10, duration: 30 },
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'RESOURCES', resourceID: 7, quantity: 1, duration: 30 },
      ],
      inspectedItems: [inspected({ itemType: 'GOLD' }), inspected({ itemType: 'GOLD_PER_TURN' }), inspected({ itemType: 'RESOURCES' })],
      ranges: {
        '0': range({
          gold: { available: true, max: 700, reasons: [] },
          netGoldPerTurn: 37,
          resources: [{ resourceID: 7, name: 'Iron', category: 'strategic', quantityAvailable: 6, legal: true, reasons: [] }],
        }),
        '1': range(),
      },
    });
    const bounds = wrapper.findAll('.number-stub').map((input) => [input.attributes('min'), input.attributes('max')]);
    expect(bounds).toEqual([['0', '700'], ['1', '37'], ['1', '6']]);
    expect(offerRow(wrapper, 'Iron').text()).toContain('30 turns');
  });

  it('removes a promise by its working draft index', async () => {
    const wrapper = mountOffer({
      items: [],
      inspectedItems: [],
      promises: [{ promiserID: 0, recipientID: 1, promiseType: 'COOP_WAR', targetPlayerID: 3 }],
      inspectedPromises: [{ promiserID: 0, recipientID: 1, promiseType: 'COOP_WAR' }],
      promiseTargets: [carthageTarget],
    });
    await wrapper.find('.deal-offer-x').trigger('click');
    expect(wrapper.emitted('remove-promise')).toEqual([[0]]);
  });

  it('explains why a structurally impossible term cannot be traded', () => {
    const wrapper = mountOffer({
      inspectedItems: [inspected({ legality: false, reasons: ['Borders already open'], valueIfIGive: 0, valueIfIReceive: 0 })],
    });
    expect(offerRow(wrapper, 'Open Borders').attributes('data-tooltip')).toBe('Borders already open');
  });

  it('shows the value balance for both sides, telling a genuine zero from an unavailable estimate', async () => {
    const wrapper = mountOffer({ inspectedItems: [inspected({ valueIfIGive: 73, valueIfIReceive: 64 })] });
    const balances = () => wrapper.findAll('.deal-balance-item').map((b) => b.text());
    // You give the term (lose 73); the counterpart receives it (gains 64).
    expect(balances()).toEqual(['Value to You: -73', 'Value to Them: +64']);

    // Giving Open Borders is worth exactly 0 to You; the Maps You receive are also worth 0 to You,
    // but the game has no usable estimate of what giving them costs the counterpart.
    await wrapper.setProps({
      items: [
        { fromPlayerID: 0, toPlayerID: 1, itemType: 'OPEN_BORDERS' },
        { fromPlayerID: 1, toPlayerID: 0, itemType: 'MAPS' },
      ],
      inspectedItems: [
        inspected({ valueIfIGive: 0, valueIfIReceive: 64 }),
        inspected({ fromPlayerID: 1, toPlayerID: 0, itemType: 'MAPS', valueIfIGive: 2147483647, valueIfIReceive: 0 }),
      ],
    });
    const [you, them] = balances();
    expect(you).toBe('Value to You: 0');
    expect(them!.startsWith('Value to Them: +64')).toBe(true);
    expect(them).not.toBe('Value to Them: +64');
    expect(them).not.toContain('2147483647');
  });

  it('locks every edit while locked and accepts a new message once unlocked', async () => {
    const wrapper = mountOffer({
      items: [{ fromPlayerID: 0, toPlayerID: 1, itemType: 'GOLD', amount: 50 }],
      inspectedItems: [inspected({ itemType: 'GOLD' })],
      message: 'Initial note.',
      locked: true,
    });
    const message = () => wrapper.find('.deal-message .text-stub');
    expect(wrapper.find('.deal-offer-x').attributes('disabled')).toBeDefined();
    expect(wrapper.find('.number-stub').attributes('disabled')).toBeDefined();
    expect(message().attributes('disabled')).toBeDefined();
    await wrapper.find('.deal-offer-x').trigger('click');
    expect(wrapper.emitted('remove-item')).toBeUndefined();

    await wrapper.setProps({ locked: false });
    expect((message().element as HTMLInputElement).value).toBe('Initial note.');
    (message().element as HTMLInputElement).value = 'A revised line.';
    await message().trigger('input');
    expect(wrapper.emitted('update:message')).toEqual([['A revised line.']]);
  });
});
