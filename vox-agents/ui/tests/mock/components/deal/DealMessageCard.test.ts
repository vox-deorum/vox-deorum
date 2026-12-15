import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';

// The transcript list's virtual scroller renders every row it is given, so the list's own row
// filtering decides what reaches the reader.
vi.mock('virtua/vue', () => ({
  VList: {
    name: 'VList',
    props: ['data', 'overscan'],
    data: () => ({ scrollSize: 0, scrollOffset: 0, viewportSize: 0 }),
    methods: { scrollTo() {} },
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
      deal, youID: 0, themID: 1, youLabel: 'You', themLabel: 'Germany',
      outcome: { status: 'open', responses: [], superseded: false, ...outcome },
    },
    global: { stubs: { Button: ButtonStub }, directives: { tooltip: {} } },
  });
}

const actions = (wrapper: ReturnType<typeof mountCard>) => wrapper.findAll('button').map((b) => b.text());

describe('DealMessageCard', () => {
  it('renders an outgoing proposal with you/them terms and value to you', () => {
    const wrapper = mountCard();
    expect(wrapper.text()).toContain('You proposed a deal');
    expect(wrapper.text()).toContain('Gold: 100'); // you give
    expect(wrapper.text()).toContain('Maps'); // they give
    // value to you from stored Value1 (you == player1): receive 20 (maps), give 100 (gold) → −80
    expect(wrapper.text()).toContain('value to You: -80');
  });

  it('offers each side its own actions on an open proposal and forwards Accept with its ID', async () => {
    expect(actions(mountCard()).sort()).toEqual(['Counter', 'Retract']);

    const incoming = mountCard(row({ ID: 8, SpeakerID: 1 }));
    expect(actions(incoming).sort()).toEqual(['Accept', 'Counter', 'Reject']);
    await incoming.findAll('button').find((b) => b.text() === 'Accept')!.trigger('click');
    expect(incoming.emitted('accept')).toEqual([[8]]);
  });

  it('shows the outcome without actions for superseded and rejected proposals', () => {
    const superseded = mountCard(row(), { superseded: true });
    expect(superseded.text()).toContain('superseded');
    expect(actions(superseded)).toEqual([]);

    // The rejection line reads inside this proposal's card, not as a card of its own.
    const rejected = mountCard(row({ SpeakerID: 1 }), {
      status: 'rejected',
      responses: [response(90, 'deal-reject', 'We must decline this.')],
    });
    expect(rejected.findAll('.deal-card')).toHaveLength(1);
    expect(rejected.text()).toContain('Germany proposed a deal');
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
    // Regression: this card used to fall back to "superseded", so the acceptance survived only in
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
    expect(wrapper.text()).not.toContain('superseded');
    // The accept line is the agent's own words; the enacted line is boilerplate the label covers.
    expect(wrapper.text()).toContain('We accept your terms.');
    expect(wrapper.text()).not.toContain('The deal was enacted.');
  });
});
