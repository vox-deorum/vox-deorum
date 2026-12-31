import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';

// The transcript list's virtual scroller renders every row it is given, so the list's own row
// filtering decides what reaches the reader.
vi.mock('virtua/vue', () => ({
  VList: {
    name: 'VList',
    props: ['data', 'overscan'],
    data: () => ({ scrollSize: 0, scrollOffset: 0, viewportSize: 0 }),
    methods: { scrollTo() {}, scrollToIndex() {} },
    template: '<div><div v-for="(item, index) in data" :key="index"><slot :item="item" :index="index" /></div></div>',
  },
}));

import DealMessageCard from '@/components/deal/DealMessageCard.vue';
import ChatMessages from '@/components/chat/ChatMessages.vue';
import type { DealTranscriptMessage, ProposalOutcome } from '@/utils/types';
import { ButtonStub } from '../../../helpers/stubs.js';

/** A proposal between you (0) and Germany (1): you give 100 Gold, they give Maps. */
function row(over: Partial<DealTranscriptMessage> = {}): DealTranscriptMessage {
  return {
    ID: 5, Player1ID: 0, Player2ID: 1, Player1Role: 'the leader', Player2Role: 'diplomat',
    SpeakerID: 0, MessageType: 'deal-proposal', Content: '', Turn: 7, CreatedAt: 1,
    Payload: {
      Deal: {
        version: 1,
        items: [
          { fromPlayerID: 0, toPlayerID: 1, itemType: 'GOLD', amount: 100 },
          { fromPlayerID: 1, toPlayerID: 0, itemType: 'MAPS' },
        ],
        promises: [],
      },
      Value1: { '0': 100, '1': 20 },
      Value2: { '0': 90, '1': 18 },
    },
    ...over,
  };
}

/** A response row from Germany, absorbed into the proposal card. */
const response = (ID: number, MessageType: DealTranscriptMessage['MessageType'], Content: string) =>
  row({ ID, MessageType, Content, SpeakerID: 1, Payload: {} });

function mountCard(deal = row(), outcome: Partial<ProposalOutcome> = {}) {
  return mount(DealMessageCard, {
    props: {
      deal, youID: 0, themID: 1,
      outcome: { status: 'open', responses: [], superseded: false, ...outcome },
    },
    global: { stubs: { Button: ButtonStub }, directives: { tooltip: {} } },
  });
}

const actions = (wrapper: ReturnType<typeof mountCard>) => wrapper.findAll('button').map((b) => b.text());

describe('DealMessageCard', () => {
  it('shows what each side gives', () => {
    const columns = mountCard().findAll('.deal-card-col').map((column) => column.text());
    expect(columns).toHaveLength(2);
    expect(columns.find((text) => text.includes('They give'))).toContain('Maps');
    expect(columns.find((text) => text.includes('You give'))).toContain('Gold: 100');
  });

  it('offers Review only while the proposal can be answered', async () => {
    const open = mountCard(row({ SpeakerID: 1 }));
    expect(actions(open)).toEqual(['Review']);
    await open.get('button').trigger('click');
    expect(open.emitted('review')).toHaveLength(1);

    await open.setProps({ locked: true });
    expect(actions(open)).toEqual([]);
  });

  it('shows the outcome without actions for superseded and rejected proposals', () => {
    const superseded = mountCard(row(), { superseded: true });
    expect(superseded.text()).toContain('Expired');
    expect(actions(superseded)).toEqual([]);

    // The rejection line reads inside this proposal's card, not as a card of its own.
    const rejected = mountCard(row({ SpeakerID: 1 }), {
      status: 'rejected',
      responses: [response(90, 'deal-reject', 'We must decline this.')],
    });
    expect(rejected.findAll('.deal-card')).toHaveLength(1);
    expect(rejected.text()).toContain('We must decline this.');
    expect(rejected.text()).toContain('Rejected');
    expect(actions(rejected)).toEqual([]);

    // In the transcript, the stored rejection row reads only inside its proposal's card.
    const proposal = row({ SpeakerID: 1 });
    const rejection = response(90, 'deal-reject', 'We must decline this.');
    const transcript = mount(ChatMessages, {
      props: {
        messages: [proposal, rejection].map((deal) => ({
          message: { role: 'assistant', content: '' }, metadata: { datetime: new Date(), turn: 7 }, deal,
        })),
        userLabel: 'You', agentLabel: 'Germany', youID: 0, themID: 1,
        dealOutcomes: new Map([[proposal.ID, { status: 'rejected', responses: [rejection], superseded: false }]]),
      } as never,
      global: { stubs: { Button: ButtonStub }, directives: { tooltip: {} } },
    });
    const cards = transcript.findAll('.deal-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text()).toContain('We must decline this.');
    expect(transcript.text().split('We must decline this.')).toHaveLength(2);
  });

  it('keeps its outcome after a newer proposal supersedes it', () => {
    // Regression: this card used to fall back to its superseded state, so the acceptance survived only in
    // the standalone outcome rows the card now absorbs.
    const wrapper = mountCard(row({ SpeakerID: 1 }), {
      status: 'enacted',
      superseded: true,
      responses: [
        response(91, 'deal-accept', 'We accept your terms.'),
        response(92, 'deal-enacted', 'The deal was enacted.'),
      ],
    });
    expect(wrapper.text()).toContain('Enacted');
    expect(wrapper.text()).not.toContain('Expired');
    // The accept line is the agent's own words; the enacted line is boilerplate the label covers.
    expect(wrapper.text()).toContain('We accept your terms.');
    expect(wrapper.text()).not.toContain('The deal was enacted.');
  });
});
