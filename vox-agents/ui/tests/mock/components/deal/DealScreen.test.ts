import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import type { DirectiveBinding } from 'vue';

// Mock the API client the component drives.
const api = vi.hoisted(() => ({
  inspectDeal: vi.fn(),
  getDealMessages: vi.fn(),
  rejectDeal: vi.fn(),
  acceptDeal: vi.fn(),
}));
vi.mock('@/api/client', () => ({ api }));
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: vi.fn() }) }));

import DealScreen from '@/components/deal/DealScreen.vue';
import { deferred } from '../../../helpers/async.js';
import { dealStubs, range } from '../../../../../tests/helpers/ui-deal.js';

/** The editor waits this long after a draft change before it re-inspects the deal. */
const inspectDebounceMs = 250;

const inspectionResult = (items: unknown[] = [], over: Record<string, unknown> = {}) => ({
  items,
  promises: [],
  tradableRange: { '0': range(), '1': range() },
  defaultDuration: 30,
  peaceDuration: 10,
  relationshipDuration: 25,
  promiseTargets: [],
  ...over,
});

/** One inspected Open Borders term from `from` to `to`. */
const openBorders = (from: number, to: number, legal: boolean, give = 1, receive = 1) => ({
  fromPlayerID: from,
  toPlayerID: to,
  itemType: 'OPEN_BORDERS',
  legality: legal,
  reasons: legal ? [] : ['Borders already open'],
  valueIfIGive: give,
  valueIfIReceive: receive,
});

/** Records each tooltip's text on its element so tests can read the reason a row explains. */
const recordTooltip = (el: HTMLElement, binding: DirectiveBinding<string>) => {
  el.dataset.tooltip = binding.value ?? '';
};

const stubs = {
  ...dealStubs,
  Select: { props: ['options', 'modelValue'], emits: ['update:modelValue'], template: '<span class="select-stub"></span>' },
  Message: { props: ['severity'], template: '<div class="message"><slot /></div>' },
};

function mountScreen(props: Record<string, unknown> = {}) {
  return mount(DealScreen, {
    props: {
      chatId: 'dipl:g:0:1',
      leftID: 0,
      rightID: 1,
      leftLabel: 'You, Rome',
      rightLabel: 'Germany',
      ...props,
    },
    global: { stubs, directives: { tooltip: { mounted: recordTooltip, updated: recordTooltip } } },
  });
}

type Screen = ReturnType<typeof mountScreen>;

/** Find an inventory row button (by visible label) inside a given panel. */
const rowInPanel = (wrapper: Screen, panel: string, label: string) =>
  wrapper.find(panel).findAll('button.deal-row').find((b) => b.text().includes(label));

/** Find a footer or offer button by its visible label. */
const button = (wrapper: Screen, label: string) => wrapper.findAll('button').find((b) => b.text() === label);

/** Visible button labels. */
const labels = (wrapper: Screen) => wrapper.findAll('button').map((b) => b.text());

/** The deal carried by the most recent `send` (propose/counter) emit. */
const lastSent = (wrapper: Screen) => {
  const calls = wrapper.emitted('send')!;
  return calls[calls.length - 1]![0] as { deal: any; expectedProposalID?: number };
};

const incomingProposal = (over: Record<string, unknown> = {}) => ({
  ID: 9,
  Player1ID: 0,
  Player2ID: 1,
  Player1Role: 'the leader',
  Player2Role: 'diplomat',
  SpeakerID: 1,
  MessageType: 'deal-proposal',
  Content: '',
  Payload: { Deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 0, itemType: 'OPEN_BORDERS' }], promises: [] } },
  Turn: 1,
  CreatedAt: 1,
  ...over,
});

/** Let the debounced re-inspection run and settle. */
async function runScheduledInspection() {
  await vi.advanceTimersByTimeAsync(inspectDebounceMs);
  await flushPromises();
}

describe('DealScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getDealMessages.mockResolvedValue({ messages: [] });
    api.inspectDeal.mockResolvedValue(inspectionResult());
  });

  it('proposes a term picked from your labeled panel as given by you to the counterpart', async () => {
    const wrapper = mountScreen();
    await flushPromises();

    expect(wrapper.find('.deal-panel-left .deal-panel-title').text()).toContain('You, Rome');
    expect(wrapper.find('.deal-panel-right .deal-panel-title').text()).toContain('Germany');

    await rowInPanel(wrapper, '.deal-panel-left', 'Open Borders')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.deal-panel-center').text()).toContain('Open Borders');

    await button(wrapper, 'Propose')!.trigger('click');
    await flushPromises();

    expect(wrapper.emitted('send')).toHaveLength(1);
    expect(lastSent(wrapper).expectedProposalID).toBeUndefined();
    expect(lastSent(wrapper).deal.items).toEqual([expect.objectContaining({ fromPlayerID: 0, toPlayerID: 1, itemType: 'OPEN_BORDERS' })]);
  });

  it('offers Accept only on an incoming proposal and Retract only on your own', async () => {
    const cases = [
      { speaker: 1, present: ['Accept', 'Refuse', 'Counter'], absent: ['Retract'] },
      { speaker: 0, present: ['Retract', 'Counter'], absent: ['Accept', 'Refuse'] },
    ];
    for (const { speaker, present, absent } of cases) {
      api.getDealMessages.mockResolvedValue({ messages: [incomingProposal({ SpeakerID: speaker })] });
      const wrapper = mountScreen();
      await flushPromises();

      for (const label of present) expect(labels(wrapper), `speaker ${speaker}`).toContain(label);
      for (const label of absent) expect(labels(wrapper), `speaker ${speaker}`).not.toContain(label);
      wrapper.unmount();
    }
  });

  it('keeps a no-longer-possible incoming term visible with its reason and blocks Accept and Counter', async () => {
    api.getDealMessages.mockResolvedValue({ messages: [incomingProposal()] });
    api.inspectDeal.mockResolvedValue(inspectionResult([openBorders(1, 0, false)]));
    const wrapper = mountScreen();
    await flushPromises();

    const row = wrapper.find('.deal-panel-center [data-tooltip="Borders already open"]');
    expect(row.text()).toContain('Open Borders');
    expect(button(wrapper, 'Accept')!.attributes('disabled')).toBeDefined();
    expect(button(wrapper, 'Counter')!.attributes('disabled')).toBeDefined();
    expect(button(wrapper, 'Refuse')!.attributes('disabled')).toBeUndefined();
  });

  it('blocks Propose once a re-inspection finds the drafted term impossible', async () => {
    const wrapper = mountScreen();
    await flushPromises();

    await rowInPanel(wrapper, '.deal-panel-left', 'Open Borders')!.trigger('click');
    api.inspectDeal.mockResolvedValue(inspectionResult([openBorders(0, 1, false)]));
    await runScheduledInspection();

    expect(wrapper.find('.deal-panel-center [data-tooltip="Borders already open"]').exists()).toBe(true);
    const propose = button(wrapper, 'Propose')!;
    expect(propose.attributes('disabled')).toBeDefined();

    await propose.trigger('click');
    await flushPromises();
    expect(wrapper.emitted('send')).toBeFalsy();
  });

  it('does not counter when the active proposal changed identity before submit', async () => {
    api.getDealMessages
      .mockResolvedValueOnce({ messages: [incomingProposal({ ID: 9 })] })
      .mockResolvedValueOnce({ messages: [incomingProposal({ ID: 9 }), incomingProposal({ ID: 10 })] });
    const wrapper = mountScreen();
    await flushPromises();

    await button(wrapper, 'Counter')!.trigger('click');
    await flushPromises();

    expect(wrapper.emitted('send')).toBeFalsy();
  });

  it('keeps the newest inspection result when an older request finishes later', async () => {
    const wrapper = mountScreen();
    await flushPromises();

    await rowInPanel(wrapper, '.deal-panel-left', 'Open Borders')!.trigger('click');
    await runScheduledInspection();

    const slow = deferred<ReturnType<typeof inspectionResult>>();
    api.inspectDeal.mockImplementationOnce(() => slow.promise);
    api.inspectDeal.mockResolvedValueOnce(inspectionResult([openBorders(0, 1, true, 99, 88)]));

    await wrapper.find('.deal-refresh').trigger('click');
    await flushPromises();
    await wrapper.find('.deal-refresh').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('+88');

    slow.resolve(inspectionResult([openBorders(0, 1, true, 1, 2)]));
    await flushPromises();

    expect(wrapper.text()).toContain('+88');
    expect(wrapper.text()).not.toContain('+2');
  });

  it('does not accept when the pre-submit check finds the term illegal or cannot run', async () => {
    const preflights = [
      { name: 'illegal', settle: () => api.inspectDeal.mockResolvedValue(inspectionResult([openBorders(1, 0, false)])) },
      { name: 'failed', settle: () => api.inspectDeal.mockRejectedValue(new Error('inspect unavailable')) },
    ];
    api.getDealMessages.mockResolvedValue({ messages: [incomingProposal()] });

    for (const { name, settle } of preflights) {
      api.inspectDeal.mockReset();
      api.inspectDeal.mockResolvedValueOnce(inspectionResult([openBorders(1, 0, true)]));
      const wrapper = mountScreen();
      await flushPromises();

      const accept = button(wrapper, 'Accept')!;
      expect(accept.attributes('disabled'), name).toBeUndefined();
      settle();
      await accept.trigger('click');
      await flushPromises();

      expect(api.acceptDeal, name).not.toHaveBeenCalled();
      wrapper.unmount();
    }
  });

  it('accepts the shown proposal by its ID and hands the updated thread to the host', async () => {
    api.getDealMessages.mockResolvedValue({ messages: [incomingProposal()] });
    api.inspectDeal.mockResolvedValue(inspectionResult([openBorders(1, 0, true)]));
    const updatedThread = { id: 'dipl:g:0:1', messages: [] } as any;
    api.acceptDeal.mockResolvedValue(updatedThread);

    const wrapper = mountScreen();
    await flushPromises();

    await button(wrapper, 'Accept')!.trigger('click');
    await flushPromises();

    expect(api.acceptDeal).toHaveBeenCalledWith('dipl:g:0:1', { proposalMessageID: 9 });
    expect(wrapper.emitted('changed')).toEqual([[updatedThread]]);
  });

  it('treats term and message edits as a counter, restores the original on Reset, and sends a cleared message as none', async () => {
    api.getDealMessages.mockResolvedValue({
      messages: [incomingProposal({
        Payload: { Deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 0, itemType: 'OPEN_BORDERS' }], promises: [], message: 'Original note.' } },
      })],
    });
    api.inspectDeal.mockResolvedValue(inspectionResult([openBorders(1, 0, true)]));
    const wrapper = mountScreen();
    await flushPromises();

    const messageInput = () => wrapper.find('.deal-message .text-stub');
    const typeMessage = async (text: string) => {
      (messageInput().element as HTMLInputElement).value = text;
      await messageInput().trigger('input');
      await flushPromises();
    };
    const reset = async () => {
      await button(wrapper, 'Reset')!.trigger('click');
      await flushPromises();
    };
    const expectEdited = (edited: boolean) => {
      expect(labels(wrapper).includes('Accept')).toBe(!edited);
      expect(labels(wrapper).includes('Reset')).toBe(edited);
      expect(labels(wrapper)).toContain('Counter');
    };

    expectEdited(false);
    expect((messageInput().element as HTMLInputElement).value).toBe('Original note.');

    await rowInPanel(wrapper, '.deal-panel-left', 'Open Borders')!.trigger('click');
    await flushPromises();
    expectEdited(true);
    await reset();
    expectEdited(false);

    await typeMessage('On second thought, here is my note.');
    expectEdited(true);
    await reset();
    expectEdited(false);
    expect((messageInput().element as HTMLInputElement).value).toBe('Original note.');

    await typeMessage('');
    await button(wrapper, 'Counter')!.trigger('click');
    await flushPromises();

    expect(wrapper.emitted('send')).toHaveLength(1);
    expect(lastSent(wrapper).expectedProposalID).toBe(9);
    expect(lastSent(wrapper).deal.message).toBeUndefined();
    expect(lastSent(wrapper).deal.items).toEqual([expect.objectContaining({ fromPlayerID: 1, toPlayerID: 0, itemType: 'OPEN_BORDERS' })]);
  });
});
